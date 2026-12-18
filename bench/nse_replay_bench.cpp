// nse_replay_bench: engine-only speed of replaying a real NSE F&O order file.
//
//   nse_replay_bench ORDERS_TXT [--runs N] [--pin-core C] [--fallback]
//
// Every order record is parsed and converted (lob/nse_events, the same rules as nse_convert and
// nse_compare) into an in-memory vector of events BEFORE any timing. Each run then builds a fresh
// MatchingEngine and times only the engine calls over all events, with one steady_clock reading
// before and one after: no parsing, no I/O and no per-event timer in the timed region. It reports
// events per second per run, and their median and range. One untimed warm-up run comes first
// (printed, not counted): the very first run is several times slower while it first touches the
// memory of 2,000-odd books.
//
// Each contract's book gets its price window centred on its first limit price (centre_new_window,
// as in nse_compare), inside the timed loop. Prices are 5-paise ticks (lob/nse_events.hpp).
//
// Every run must give the same trade count and checksum (over maker, taker and quantity of each
// trade, in order), or the program fails. --fallback adds one untimed pass that reports how many
// orders came to rest outside their book's price window (OrderBook::out_of_window_orders(), the
// slower std::map path), overall and for the five contracts with the most events.
//
// Exit status: 0 success, 1 runs disagree, 2 bad usage or a malformed line, 3 a file could not be
// opened.
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "bench_common.hpp"
#include "lob/matching_engine.hpp"
#include "lob/nse_events.hpp"
#include "lob/nse_fao.hpp"

namespace {

using lob::replay::Event;
using lob::replay::EventKind;

struct RunResult {
  double seconds = 0;
  uint64_t trades = 0;
  uint64_t checksum = 0;
};

lob::EngineConfig engine_config(std::size_t contracts) {
  lob::EngineConfig config;
  config.expected_symbols = contracts + 1;
  config.expected_resting_orders = 1 << 17;
  return config;
}

// Applies one event. Inline here so the timed loop and the untimed fallback pass do the same work.
inline void apply(lob::MatchingEngine& engine, const Event& e, std::vector<lob::Trade>& out) {
  lob::replay::centre_new_window(engine, e, lob::OrderBook::kDefaultWindowTicks);  // first limit: centre
  switch (e.kind) {
    case EventKind::Limit:
      engine.submit_limit(e.symbol, e.id, e.side, e.price, e.qty, out);
      break;
    case EventKind::Market:
      engine.submit_market(e.symbol, e.id, e.side, e.qty, out);
      break;
    case EventKind::Modify:
      engine.modify(e.id, e.price, e.qty, out);
      break;
    case EventKind::Cancel:
      out.clear();
      engine.cancel(e.id);
      break;
  }
}

RunResult run_once(const std::vector<Event>& events, std::size_t contracts) {
  lob::MatchingEngine engine(engine_config(contracts));
  std::vector<lob::Trade> out;
  out.reserve(256);
  RunResult r;
  const auto start = std::chrono::steady_clock::now();
  for (const Event& e : events) {
    apply(engine, e, out);
    for (const lob::Trade& t : out) {
      r.checksum = (r.checksum * 0x100000001b3ULL) ^ t.makerId ^ (t.takerId << 20) ^ (uint64_t{t.qty} << 40);
      ++r.trades;
    }
  }
  const auto stop = std::chrono::steady_clock::now();
  r.seconds = std::chrono::duration<double>(stop - start).count();
  return r;
}

}  // namespace

int main(int argc, char** argv) {
  std::string orders_path;
  uint64_t runs = 5;
  int pin_core = -1;
  bool fallback = false;
  for (int i = 1; i < argc; ++i) {
    const std::string_view arg = argv[i];
    if (arg == "--runs" && i + 1 < argc) {
      const auto v = lob::bench::parse_u64(argv[++i]);
      if (!v || *v == 0) {
        std::fprintf(stderr, "error: --runs needs a positive number\n");
        return 2;
      }
      runs = *v;
    } else if (arg == "--pin-core" && i + 1 < argc) {
      const auto v = lob::bench::parse_u64(argv[++i]);
      if (!v) {
        std::fprintf(stderr, "error: --pin-core needs a core number\n");
        return 2;
      }
      pin_core = static_cast<int>(*v);
    } else if (arg == "--fallback") {
      fallback = true;
    } else if (arg.starts_with("-") || !orders_path.empty()) {
      std::fprintf(stderr, "usage: %s ORDERS_TXT [--runs N] [--pin-core C] [--fallback]\n", argv[0]);
      return arg == "--help" || arg == "-h" ? 0 : 2;
    } else {
      orders_path = arg;
    }
  }
  if (orders_path.empty()) {
    std::fprintf(stderr, "usage: %s ORDERS_TXT [--runs N] [--pin-core C] [--fallback]\n", argv[0]);
    return 2;
  }
  if (pin_core >= 0 && !lob::bench::pin_to_core(pin_core)) {
    std::fprintf(stderr, "error: cannot pin to core %d\n", pin_core);
    return 2;
  }

  // ---- Load and convert everything before timing. ----
  std::ifstream in(orders_path, std::ios::binary);
  if (!in) {
    std::fprintf(stderr, "error: cannot open %s\n", orders_path.c_str());
    return 3;
  }
  lob::nse::EventConverter converter;
  std::vector<Event> events;
  std::string line, error;
  lob::nse::OrderRecord r;
  uint64_t n = 0;
  while (std::getline(in, line)) {
    if (!lob::nse::parse_order(line, ++n, r, error)) {
      std::fprintf(stderr, "error: %s: %s\n", orders_path.c_str(), error.c_str());
      return 2;
    }
    for (const Event& e : converter.convert(r).events) events.push_back(e);
  }
  const lob::nse::ContractTable& contracts = converter.contracts();
  std::printf("records %llu, events %zu, contracts %zu, pinned core %d\n", static_cast<unsigned long long>(n),
              events.size(), contracts.size(), pin_core);

  // ---- One warm-up run, then the timed runs. ----
  const RunResult warm = run_once(events, contracts.size());
  std::printf("warm-up: %.4f s, %.0f events/s (not counted)\n", warm.seconds,
              static_cast<double>(events.size()) / warm.seconds);
  std::vector<double> rates;
  const RunResult& first = warm;
  for (uint64_t k = 0; k < runs; ++k) {
    const RunResult res = run_once(events, contracts.size());
    if (res.trades != first.trades || res.checksum != first.checksum) {
      std::fprintf(stderr, "error: run %llu gave %llu trades, checksum %016llx; the warm-up gave %llu, %016llx\n",
                   static_cast<unsigned long long>(k + 1), static_cast<unsigned long long>(res.trades),
                   static_cast<unsigned long long>(res.checksum), static_cast<unsigned long long>(first.trades),
                   static_cast<unsigned long long>(first.checksum));
      return 1;
    }
    const double rate = static_cast<double>(events.size()) / res.seconds;
    rates.push_back(rate);
    std::printf("run %llu: %.4f s, %.0f events/s\n", static_cast<unsigned long long>(k + 1), res.seconds, rate);
  }
  std::vector<double> sorted = rates;
  std::sort(sorted.begin(), sorted.end());
  const double median = sorted.size() % 2 ? sorted[sorted.size() / 2]
                                          : (sorted[sorted.size() / 2 - 1] + sorted[sorted.size() / 2]) / 2;
  std::printf("trades %llu, checksum %016llx (same in every run)\n", static_cast<unsigned long long>(first.trades),
              static_cast<unsigned long long>(first.checksum));
  std::printf("RESULT events_per_sec_median=%.0f min=%.0f max=%.0f runs=%zu\n", median, sorted.front(), sorted.back(),
              sorted.size());

  // ---- Untimed: how many resting orders took the out-of-window path. ----
  if (fallback) {
    lob::MatchingEngine engine(engine_config(contracts.size()));
    std::vector<lob::Trade> out;
    std::unordered_map<uint32_t, uint64_t> rests, events_per;  // per symbol
    for (const Event& e : events) {
      const uint32_t symbol = e.kind == EventKind::Limit || e.kind == EventKind::Market
                                  ? e.symbol
                                  : engine.symbol_of(e.id).value_or(0);
      if (symbol != 0) ++events_per[symbol];
      apply(engine, e, out);
      // A limit or a modify that leaves the order resting is one order coming to rest.
      if ((e.kind == EventKind::Limit || e.kind == EventKind::Modify) && engine.symbol_of(e.id)) ++rests[symbol];
    }
    uint64_t all_rests = 0, all_out = 0;
    for (const uint32_t s : engine.symbols()) {
      all_rests += rests[s];
      all_out += engine.book(s)->out_of_window_orders();
    }
    std::printf("orders that came to rest: %llu, outside their window (std::map path): %llu (%.1f%%)\n",
                static_cast<unsigned long long>(all_rests), static_cast<unsigned long long>(all_out),
                all_rests ? 100.0 * static_cast<double>(all_out) / static_cast<double>(all_rests) : 0.0);
    std::vector<std::pair<uint64_t, uint32_t>> top;
    for (const auto& [s, count] : events_per) top.emplace_back(count, s);
    std::sort(top.begin(), top.end(), [](const auto& a, const auto& b) {
      return a.first != b.first ? a.first > b.first : a.second < b.second;
    });
    std::printf("top contracts by events: rests, outside window, window base and ticks\n");
    for (std::size_t i = 0; i < top.size() && i < 5; ++i) {
      const uint32_t s = top[i].second;
      const lob::OrderBook* book = engine.book(s);
      std::printf("  %-38s events %6llu  rests %6llu  outside %6zu (%.1f%%)  window [%lld, +%zu)\n",
                  lob::nse::contract_name(contracts.contract(s)).c_str(), static_cast<unsigned long long>(top[i].first),
                  static_cast<unsigned long long>(rests[s]), book->out_of_window_orders(),
                  rests[s] ? 100.0 * static_cast<double>(book->out_of_window_orders()) / static_cast<double>(rests[s]) : 0.0,
                  static_cast<long long>(book->window_base()), book->window_ticks());
    }
    std::vector<std::pair<std::size_t, uint32_t>> by_out;
    for (const uint32_t s : engine.symbols()) by_out.emplace_back(engine.book(s)->out_of_window_orders(), s);
    std::sort(by_out.begin(), by_out.end(), [](const auto& a, const auto& b) {
      return a.first != b.first ? a.first > b.first : a.second < b.second;
    });
    std::printf("top contracts by orders outside their window (events, rests, outside, window)\n");
    for (std::size_t i = 0; i < by_out.size() && i < 5; ++i) {
      const uint32_t s = by_out[i].second;
      const lob::OrderBook* book = engine.book(s);
      std::printf("  %-38s events %6llu  rests %6llu  outside %6zu (%.1f%%)  window [%lld, +%zu)\n",
                  lob::nse::contract_name(contracts.contract(s)).c_str(), static_cast<unsigned long long>(events_per[s]),
                  static_cast<unsigned long long>(rests[s]), book->out_of_window_orders(),
                  rests[s] ? 100.0 * static_cast<double>(book->out_of_window_orders()) / static_cast<double>(rests[s]) : 0.0,
                  static_cast<long long>(book->window_base()), book->window_ticks());
    }
  }
  return 0;
}
