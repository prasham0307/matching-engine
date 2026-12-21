// JavaScript bindings for the engine, built only with Emscripten (see web/CMakeLists.txt).
//
// embind rather than a plain C API: the site needs classes with state (an engine, a reference
// matcher, a generator), strings, nested arrays (depth with each level's queue) and typed arrays
// (converted NSE events). embind maps all of these directly, and the C++ side stays a thin wrapper
// over the real classes. A plain C API would need hand-written marshalling of every array and
// string through the WASM heap on both sides, which is more code and more places to get wrong.
// The cost is a somewhat larger .wasm and glue file.
//
// Conventions on the JavaScript side:
// - Order ids and prices are JavaScript numbers. They must be integers within
//   Number.MAX_SAFE_INTEGER (2^53 - 1); anything else throws a RangeError. NSE order numbers in
//   the sample (16 digits, about 2.4e15) fit.
// - Sides are the strings "buy" and "sell". Event kinds are "limit", "market", "cancel", "modify".
// - Every call that can trade keeps its trades; lastTrades() returns those of the most recent
//   such call. Calls that cannot trade (cancel) leave an empty list.
#include <emscripten/bind.h>
#include <emscripten/val.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <map>
#include <sstream>
#include <streambuf>
#include <string>
#include <vector>

#include "bench_common.hpp"
#include "lob/matching_engine.hpp"
#include "lob/naive_matcher.hpp"
#include "lob/nse_compare.hpp"
#include "lob/nse_events.hpp"
#include "lob/nse_fao.hpp"
#include "lob/order_book.hpp"
#include "lob/order_generator.hpp"
#include "lob/replay.hpp"

namespace {

using emscripten::val;

constexpr double kMaxSafe = 9007199254740991.0;  // 2^53 - 1

[[noreturn]] void throw_range(const std::string& message) {
  val::global("RangeError").new_(val(message)).throw_();
  __builtin_unreachable();
}

uint64_t to_id(double id) {
  if (!(id >= 0 && id <= kMaxSafe) || std::floor(id) != id) throw_range("order id must be an integer in [0, 2^53)");
  return static_cast<uint64_t>(id);
}

int64_t to_price(double price) {
  if (!(std::fabs(price) <= kMaxSafe) || std::floor(price) != price) throw_range("price must be an integer tick");
  return static_cast<int64_t>(price);
}

lob::Side to_side(const std::string& side) {
  if (side == "buy") return lob::Side::Buy;
  if (side == "sell") return lob::Side::Sell;
  throw_range("side must be \"buy\" or \"sell\"");
}

const char* side_text(lob::Side side) { return side == lob::Side::Buy ? "buy" : "sell"; }

std::string hex64(uint64_t v) {
  char buf[17];
  std::snprintf(buf, sizeof buf, "%016llx", static_cast<unsigned long long>(v));
  return buf;
}

val optional_price(const std::optional<int64_t>& p) {
  return p ? val(static_cast<double>(*p)) : val::null();
}

val trades_to_js(const std::vector<lob::Trade>& trades) {
  val out = val::array();
  for (const lob::Trade& t : trades) {
    val o = val::object();
    o.set("maker", static_cast<double>(t.makerId));
    o.set("taker", static_cast<double>(t.takerId));
    o.set("price", static_cast<double>(t.price));
    o.set("qty", t.qty);
    out.call<void>("push", o);
  }
  return out;
}

val queue_to_js(const std::vector<lob::LevelQueue>& levels) {
  val out = val::array();
  for (const lob::LevelQueue& level : levels) {
    val l = val::object();
    l.set("price", static_cast<double>(level.price));
    l.set("totalQty", static_cast<double>(level.total_qty));
    val orders = val::array();
    for (const lob::QueuedOrder& o : level.orders) {
      val q = val::object();
      q.set("id", static_cast<double>(o.id));
      q.set("qty", o.qty);
      q.set("remaining", o.remaining);
      q.set("seq", static_cast<double>(o.seq));
      orders.call<void>("push", q);
    }
    l.set("orders", orders);
    out.call<void>("push", l);
  }
  return out;
}

// ---- MatchingEngine: many symbols, global ids. ----
class Engine {
 public:
  Engine() : engine_(lob::EngineConfig{}) {}

  val submitLimit(uint32_t symbol, double id, const std::string& side, double price, uint32_t qty) {
    engine_.submit_limit(symbol, to_id(id), to_side(side), to_price(price), qty, last_);
    return trades_to_js(last_);
  }
  val submitMarket(uint32_t symbol, double id, const std::string& side, uint32_t qty) {
    engine_.submit_market(symbol, to_id(id), to_side(side), qty, last_);
    return trades_to_js(last_);
  }
  bool cancel(double id) {
    last_.clear();
    return engine_.cancel(to_id(id));
  }
  bool modify(double id, double price, uint32_t qty) {
    return engine_.modify(to_id(id), to_price(price), qty, last_);
  }
  // Creates the symbol's book with its price window starting at windowBase. False if it exists.
  bool addSymbol(uint32_t symbol, double window_base) {
    return engine_.add_symbol(symbol, to_price(window_base));
  }

  val lastTrades() const { return trades_to_js(last_); }
  val bestBid(uint32_t symbol) const { return optional_price(engine_.best_bid(symbol)); }
  val bestAsk(uint32_t symbol) const { return optional_price(engine_.best_ask(symbol)); }
  val depth(uint32_t symbol, const std::string& side) const {
    const lob::OrderBook* book = engine_.book(symbol);
    return book == nullptr ? val::array() : queue_to_js(book->queue_depth(to_side(side)));
  }
  // Price and total quantity of the best `max_levels` levels on one side, without the queues.
  // Read-only, and cheap enough to call every frame on a book with many resting orders.
  val levels(uint32_t symbol, const std::string& side, uint32_t max_levels) const {
    val out = val::array();
    const lob::OrderBook* book = engine_.book(symbol);
    if (book == nullptr) return out;
    const std::vector<std::pair<int64_t, uint64_t>> all = book->depth(to_side(side));
    for (std::size_t i = 0; i < all.size() && i < max_levels; ++i) {
      val l = val::object();
      l.set("price", static_cast<double>(all[i].first));
      l.set("totalQty", static_cast<double>(all[i].second));
      out.call<void>("push", l);
    }
    return out;
  }
  val symbols() const {
    val out = val::array();
    for (const uint32_t s : engine_.symbols()) out.call<void>("push", s);
    return out;
  }
  val symbolOf(double id) const {
    const auto s = engine_.symbol_of(to_id(id));
    return s ? val(*s) : val::null();
  }
  double restingOrders() const { return static_cast<double>(engine_.resting_orders()); }

 private:
  lob::MatchingEngine engine_;
  std::vector<lob::Trade> last_;
};

// ---- NaiveMatcher: the reference matcher, one book. ----
class Naive {
 public:
  val submitLimit(double id, const std::string& side, double price, uint32_t qty) {
    last_ = naive_.submit_limit(to_id(id), to_side(side), to_price(price), qty);
    return trades_to_js(last_);
  }
  val submitMarket(double id, const std::string& side, uint32_t qty) {
    last_ = naive_.submit_market(to_id(id), to_side(side), qty);
    return trades_to_js(last_);
  }
  bool cancel(double id) {
    last_.clear();
    return naive_.cancel(to_id(id));
  }
  bool modify(double id, double price, uint32_t qty) {
    const uint64_t key = to_id(id);
    const bool found = naive_.is_resting(key);
    last_ = naive_.modify(key, to_price(price), qty);
    return found;
  }

  val lastTrades() const { return trades_to_js(last_); }
  val bestBid() const { return optional_price(naive_.best_bid()); }
  val bestAsk() const { return optional_price(naive_.best_ask()); }
  // Same shape as Engine.depth: levels best first, each queue in seq order.
  val depth(const std::string& side_name) const {
    const lob::Side side = to_side(side_name);
    std::vector<const lob::Order*> mine;
    for (const lob::Order& o : naive_.orders()) {
      if (o.side == side) mine.push_back(&o);
    }
    std::sort(mine.begin(), mine.end(), [side](const lob::Order* a, const lob::Order* b) {
      if (a->price != b->price) return side == lob::Side::Buy ? a->price > b->price : a->price < b->price;
      return a->seq < b->seq;
    });
    std::vector<lob::LevelQueue> levels;
    for (const lob::Order* o : mine) {
      if (levels.empty() || levels.back().price != o->price) levels.push_back({o->price, 0, {}});
      levels.back().total_qty += o->remaining;
      levels.back().orders.push_back({o->id, o->qty, o->remaining, o->seq});
    }
    return queue_to_js(levels);
  }
  double restingOrders() const { return static_cast<double>(naive_.resting_count()); }

 private:
  lob::NaiveMatcher naive_;
  std::vector<lob::Trade> last_;
};

// ---- OrderGenerator: the synthetic workload of the benchmarks. ----
class Generator {
 public:
  explicit Generator(double seed) : gen_(config(seed)) {}

  val next() {
    const lob::Op op = gen_.next();
    static const char* const kKinds[] = {"limit", "market", "cancel", "modify"};
    val o = val::object();
    o.set("kind", val(kKinds[static_cast<int>(op.kind)]));
    o.set("id", static_cast<double>(op.id));
    o.set("side", val(side_text(op.side)));
    o.set("price", static_cast<double>(op.price));
    o.set("qty", op.qty);
    return o;
  }

 private:
  static lob::GenConfig config(double seed) {
    lob::GenConfig cfg;
    cfg.seed = to_id(seed);
    return cfg;
  }
  lob::OrderGenerator gen_;
};

// The lob_latency workload, without the per-op timers: `warmup` operations, then `ops` measured
// operations, from OrderGenerator with `seed`, on one OrderBook sized and windowed exactly as
// lob_latency's defaults. The checksum folds the measured operations with the same fold() as
// lob_latency, so seed 1, 200,000 + 5,000,000 must give 002f8ec71a31eeb9.
val runWorkload(double ops, double warmup, double seed) {
  const uint64_t n = to_id(ops), w = to_id(warmup);
  lob::GenConfig cfg;
  cfg.seed = to_id(seed);
  lob::OrderGenerator gen(cfg);
  std::vector<lob::Op> all;
  all.reserve(w + n);
  for (uint64_t i = 0; i < w + n; ++i) all.push_back(gen.next());

  lob::OrderBook book(static_cast<std::size_t>(std::max<uint64_t>(1024, (w + n) / 50)), 0,
                      lob::OrderBook::kDefaultWindowTicks);
  lob::bench::Result result;
  result.trades.reserve(64);
  uint64_t sink = 0;
  for (uint64_t i = 0; i < w; ++i) {
    lob::bench::apply(book, all[i], result);
    sink = lob::bench::fold(sink, result);
  }
  uint64_t checksum = 0, trades = 0;
  const auto start = std::chrono::steady_clock::now();
  for (uint64_t i = 0; i < n; ++i) {
    lob::bench::apply(book, all[w + i], result);
    checksum = lob::bench::fold(checksum, result);
    trades += result.trades.size();
  }
  const auto stop = std::chrono::steady_clock::now();
  val out = val::object();
  out.set("checksum", hex64(checksum));
  out.set("trades", static_cast<double>(trades));
  out.set("resting", static_cast<double>(book.resting_orders()));
  out.set("ms", std::chrono::duration<double, std::milli>(stop - start).count());
  return out;
}

// lob_replay's --generate output, as text.
std::string generateEvents(double events, uint32_t symbols, double seed) {
  std::ostringstream out;
  lob::replay::generate_events(out, to_id(events), symbols, to_id(seed));
  return out.str();
}

// lob_replay on an event file's text: the same parser, engine and FNV-1a hash of the trade log.
val replayText(const std::string& text, bool want_log) {
  std::istringstream in(text);
  std::ostringstream log;
  lob::replay::ReplayOptions options;
  options.trade_log = want_log ? &log : nullptr;
  options.engine.expected_resting_orders = 65536;
  options.engine.expected_resting_per_symbol = 65536 / 4 + 1024;
  const lob::replay::ReplayResult r = lob::replay::replay(in, options);
  val out = val::object();
  out.set("ok", r.ok());
  out.set("message", r.message);
  out.set("line", static_cast<double>(r.line));
  out.set("events", static_cast<double>(r.events));
  out.set("trades", static_cast<double>(r.trades));
  out.set("hash", "0x" + hex64(r.trade_hash));
  out.set("log", log.str());
  return out;
}

template <class T>
val typed(const char* type, const std::vector<T>& v) {
  return val::global(type).new_(emscripten::typed_memory_view(v.size(), v.data()));
}

// nse_convert on an NSE F&O order file's bytes: every record parsed and converted with the shared
// rules (lob/nse_events.hpp). Events come back as parallel typed arrays; prices are 5-paise ticks.
val nseConvert(const std::string& bytes) {
  std::istringstream in(bytes);
  lob::nse::EventConverter converter;
  lob::nse::OrderRecord r;
  std::string line, error;
  uint64_t records = 0;
  std::vector<uint64_t> skipped(lob::nse::kSkipReasonCount, 0);
  std::vector<uint8_t> kinds, sides;
  std::vector<uint32_t> symbols, qtys;
  std::vector<double> ids, prices;
  val out = val::object();
  while (std::getline(in, line)) {
    ++records;
    if (!lob::nse::parse_order(line, records, r, error)) {
      out.set("ok", false);
      out.set("error", error);
      return out;
    }
    const lob::nse::EventConverter::Result res = converter.convert(r);
    if (res.skipped) ++skipped[static_cast<std::size_t>(*res.skipped)];
    for (const lob::replay::Event& e : res.events) {
      kinds.push_back(static_cast<uint8_t>(e.kind));
      sides.push_back(static_cast<uint8_t>(e.side));
      symbols.push_back(e.symbol);
      ids.push_back(static_cast<double>(e.id));
      prices.push_back(static_cast<double>(e.price));
      qtys.push_back(e.qty);
    }
  }
  out.set("ok", true);
  out.set("records", static_cast<double>(records));
  val events = val::object();
  events.set("count", static_cast<double>(kinds.size()));
  events.set("kind", typed("Uint8Array", kinds));   // 0 limit, 1 market, 2 cancel, 3 modify
  events.set("side", typed("Uint8Array", sides));   // 0 buy, 1 sell (limit and market only)
  events.set("symbol", typed("Uint32Array", symbols));
  events.set("id", typed("Float64Array", ids));
  events.set("price", typed("Float64Array", prices));
  events.set("qty", typed("Uint32Array", qtys));
  out.set("events", events);
  val skips = val::object();
  for (int i = 0; i < lob::nse::kSkipReasonCount; ++i) {
    skips.set(lob::nse::skip_reason_text(static_cast<lob::nse::SkipReason>(i)), static_cast<double>(skipped[i]));
  }
  out.set("skipped", skips);
  val names = val::array();
  names.call<void>("push", val::null());  // contract ids start at 1
  const lob::nse::ContractTable& table = converter.contracts();
  for (uint32_t id = 1; id <= table.size(); ++id) names.call<void>("push", lob::nse::contract_name(table.contract(id)));
  out.set("contracts", names);
  out.set("tickPaise", static_cast<double>(lob::nse::kTickPaise));
  return out;
}

// Reads a string in 1 MiB slices and reports how far it has got, as a fraction from `from` to
// `from + span` of the whole job, through a JavaScript callback.
class ProgressBuf : public std::streambuf {
 public:
  ProgressBuf(const std::string& s, val callback, double from, double span)
      : s_(s), callback_(std::move(callback)), from_(from), span_(span) {}

 protected:
  int_type underflow() override {
    if (gptr() != nullptr && gptr() < egptr()) return traits_type::to_int_type(*gptr());
    if (pos_ >= s_.size()) return traits_type::eof();
    const std::size_t n = std::min<std::size_t>(kSlice, s_.size() - pos_);
    char* p = const_cast<char*>(s_.data()) + pos_;
    setg(p, p, p + n);
    pos_ += n;
    callback_(from_ + span_ * static_cast<double>(pos_) / static_cast<double>(s_.size()));
    return traits_type::to_int_type(*p);
  }

 private:
  static constexpr std::size_t kSlice = 1 << 20;
  const std::string& s_;
  val callback_;
  double from_, span_;
  std::size_t pos_ = 0;
};

std::string clock_text(uint64_t jiffies) { return lob::nse::format_time(jiffies).substr(11); }

// nse_compare on an NSE F&O order file and trade file, both as bytes: the same lob::nse::Comparison
// the native tool runs, so the counts are the tool's. `progress` is called with a fraction from 0
// to 1. Everything the page shows comes back in one object and the comparison is freed, since a
// full sample holds several hundred MB of books.
//
// The result has the match counts, both cause tables, every contract with a trade in the window
// (its counts, its trades each marked exact, different, missed or extra, and the top levels of its
// final book in the engine, prices in paise).
val nseCompare(const std::string& orders, const std::string& trades, val progress) {
  using lob::nse::Comparison;
  constexpr std::size_t kBookLevels = 10;
  val out = val::object();
  std::string error;
  auto cmp = std::make_unique<Comparison>();
  {
    ProgressBuf buf(orders, progress, 0.0, 0.55);
    std::istream in(&buf);
    const Comparison::Status st = cmp->read_orders(in, error);
    if (st != Comparison::Status::Ok) {
      out.set("ok", false);
      out.set("file", "orders");
      out.set("error", st == Comparison::Status::BadLine ? error : std::string("no order records on a real contract"));
      return out;
    }
  }
  cmp->replay();
  progress(0.75);
  {
    ProgressBuf buf(trades, progress, 0.75, 0.2);
    std::istream in(&buf);
    if (cmp->read_trades(in, error) != Comparison::Status::Ok) {
      out.set("ok", false);
      out.set("file", "trades");
      out.set("error", error);
      return out;
    }
  }
  cmp->analyse();

  const auto& nse = cmp->nse_trades();
  const auto& eng = cmp->engine_trades();
  out.set("ok", true);
  out.set("windowFrom", lob::nse::format_time(cmp->window_lo()));
  out.set("windowTo", lob::nse::format_time(cmp->window_hi()));
  out.set("eventsApplied", static_cast<double>(cmp->events_applied()));
  out.set("nseTrades", static_cast<double>(cmp->window_nse().size()));
  out.set("engineTrades", static_cast<double>(eng.size()));
  val match = val::object();
  match.set("exact", static_cast<double>(cmp->exact().size()));
  match.set("different", static_cast<double>(cmp->different().size()));
  match.set("missed", static_cast<double>(cmp->missed().size()));
  match.set("extra", static_cast<double>(cmp->engine_only().size()));
  out.set("match", match);

  const auto cause = [](const char* text, std::size_t first, uint64_t any) {
    val c = val::object();
    c.set("cause", std::string(text));
    c.set("first", static_cast<double>(first));
    c.set("any", static_cast<double>(any));
    return c;
  };
  val missed_causes = val::array(), extra_causes = val::array(), hit_by = val::array();
  for (int c = 0; c < Comparison::kMissCount; ++c) {
    missed_causes.call<void>("push", cause(Comparison::missed_text(c), cmp->missed_by()[c].size(), cmp->missed_any()[c]));
  }
  for (int c = 0; c < Comparison::kOnlyCount; ++c) {
    extra_causes.call<void>("push", cause(Comparison::only_text(c), cmp->only_by()[c].size(), cmp->only_any()[c]));
  }
  for (int s = 0; s < lob::nse::kSkipReasonCount; ++s) {
    if (cmp->maker_hit_by()[s] == 0) continue;
    val h = val::object();
    h.set("reason", std::string(lob::nse::skip_reason_text(static_cast<lob::nse::SkipReason>(s))));
    h.set("count", static_cast<double>(cmp->maker_hit_by()[s]));
    hit_by.call<void>("push", h);
  }
  out.set("missedCauses", missed_causes);
  out.set("extraCauses", extra_causes);
  out.set("extraHitBy", hit_by);

  // Every trade of the comparison, by contract, marked.
  struct Row {
    uint64_t time;
    const char* mark;
    std::size_t nse;  // index into nse, or SIZE_MAX
    std::size_t eng;  // index into eng, or SIZE_MAX
  };
  constexpr std::size_t kNone = static_cast<std::size_t>(-1);
  std::map<uint32_t, std::vector<Row>> rows;
  for (const auto& [a, e] : cmp->exact()) rows[nse[a].symbol].push_back({nse[a].time, "exact", a, e});
  for (const auto& [a, e] : cmp->different()) rows[nse[a].symbol].push_back({nse[a].time, "different", a, e});
  for (const std::size_t a : cmp->missed()) rows[nse[a].symbol].push_back({nse[a].time, "missed", a, kNone});
  for (const std::size_t e : cmp->engine_only()) rows[eng[e].symbol].push_back({eng[e].time, "extra", kNone, e});

  val contracts = val::array();
  for (const auto& [id, st] : cmp->by_contract()) {
    val c = val::object();
    c.set("id", id);
    c.set("name", lob::nse::contract_name(cmp->contracts().contract(id)));
    c.set("nse", static_cast<double>(st.nse));
    c.set("exact", static_cast<double>(st.exact));
    c.set("different", static_cast<double>(st.different));
    c.set("missed", static_cast<double>(st.missed));
    c.set("extra", static_cast<double>(st.engine_only));
    std::vector<Row>& list = rows[id];
    std::stable_sort(list.begin(), list.end(), [](const Row& a, const Row& b) { return a.time < b.time; });
    val tl = val::array();
    for (const Row& r : list) {
      val t = val::object();
      t.set("time", clock_text(r.time));
      t.set("mark", std::string(r.mark));
      const bool has_nse = r.nse != kNone;
      const uint64_t buy = has_nse ? nse[r.nse].buy : eng[r.eng].buy;
      const uint64_t sell = has_nse ? nse[r.nse].sell : eng[r.eng].sell;
      t.set("buy", static_cast<double>(buy));
      t.set("sell", static_cast<double>(sell));
      if (has_nse) {
        t.set("nsePrice", static_cast<double>(nse[r.nse].price));
        t.set("nseQty", nse[r.nse].qty);
      }
      if (r.eng != kNone) {
        t.set("enginePrice", static_cast<double>(eng[r.eng].price));
        t.set("engineQty", eng[r.eng].qty);
      }
      tl.call<void>("push", t);
    }
    c.set("trades", tl);
    val book = val::object();
    if (const lob::OrderBook* b = cmp->engine().book(id)) {
      for (const lob::Side side : {lob::Side::Buy, lob::Side::Sell}) {
        val levels = val::array();
        const auto d = b->depth(side);
        for (std::size_t k = 0; k < d.size() && k < kBookLevels; ++k) {
          val l = val::object();
          l.set("price", static_cast<double>(d[k].first * lob::nse::kTickPaise));
          l.set("totalQty", static_cast<double>(d[k].second));
          levels.call<void>("push", l);
        }
        book.set(side == lob::Side::Buy ? "bids" : "asks", levels);
        book.set(side == lob::Side::Buy ? "bidLevels" : "askLevels", static_cast<double>(d.size()));
      }
    }
    c.set("book", book);
    contracts.call<void>("push", c);
  }
  out.set("contracts", contracts);
  progress(1.0);
  return out;
}

}  // namespace

EMSCRIPTEN_BINDINGS(lob) {
  using namespace emscripten;
  class_<Engine>("Engine")
      .constructor<>()
      .function("submitLimit", &Engine::submitLimit)
      .function("submitMarket", &Engine::submitMarket)
      .function("cancel", &Engine::cancel)
      .function("modify", &Engine::modify)
      .function("addSymbol", &Engine::addSymbol)
      .function("lastTrades", &Engine::lastTrades)
      .function("bestBid", &Engine::bestBid)
      .function("bestAsk", &Engine::bestAsk)
      .function("depth", &Engine::depth)
      .function("levels", &Engine::levels)
      .function("symbols", &Engine::symbols)
      .function("symbolOf", &Engine::symbolOf)
      .function("restingOrders", &Engine::restingOrders);
  class_<Naive>("NaiveMatcher")
      .constructor<>()
      .function("submitLimit", &Naive::submitLimit)
      .function("submitMarket", &Naive::submitMarket)
      .function("cancel", &Naive::cancel)
      .function("modify", &Naive::modify)
      .function("lastTrades", &Naive::lastTrades)
      .function("bestBid", &Naive::bestBid)
      .function("bestAsk", &Naive::bestAsk)
      .function("depth", &Naive::depth)
      .function("restingOrders", &Naive::restingOrders);
  class_<Generator>("Generator").constructor<double>().function("next", &Generator::next);
  function("runWorkload", &runWorkload);
  function("generateEvents", &generateEvents);
  function("replayText", &replayText);
  function("nseConvert", &nseConvert);
  function("nseCompare", &nseCompare);
}
