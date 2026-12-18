// nse_compare: compare the engine's trades with NSE's real trades over the time window of an NSE
// F&O order file. Measures only; it changes nothing.
//
//   nse_compare ORDERS_TXT TRADES_TXT CONTRACTS [--examples N]
//
// CONTRACTS is the side file nse_convert wrote for the same order file; it is checked against the
// contract ids rebuilt here, so the ids in this report are the ids in the converted event file.
//
// 1. Every order record goes through the same EventConverter as nse_convert. The events whose
//    record time is inside the window are applied to a MatchingEngine in process, in file order.
//    The window runs from the first to the last order record on a real contract; contracts whose
//    symbol contains NSETEST are exchange test records and are left out everywhere. Each
//    contract's book has its price window centred on its first limit price, and engine prices
//    (5-paise ticks) are turned back into paise before they are compared or shown.
// 2. NSE trades inside the window (by the trade record's time) are selected.
// 3. Engine and NSE trades are matched by (contract, buy order number, sell order number): first
//    same price and quantity (exact), then any other trade of the same pair (different price or
//    quantity). What is left is NSE-only (the engine missed it) or engine-only.
// 4. Each unmatched trade gets a likely cause from the record history of its two orders, the
//    first cause in the list that applies; a second table counts every cause that applies.
//
// Exit status: 0 success, 2 bad usage, a malformed line or a contracts file that does not match,
// 3 a file could not be opened.
#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <tuple>
#include <unordered_map>
#include <utility>
#include <vector>

#include "lob/matching_engine.hpp"
#include "lob/nse_events.hpp"
#include "lob/nse_fao.hpp"

namespace {

using lob::Side;
using lob::nse::Activity;
using lob::nse::SkipReason;
using lob::replay::EventKind;

using OrderKey = std::pair<uint64_t, uint32_t>;             // order number, contract id
using PairKey = std::tuple<uint32_t, uint64_t, uint64_t>;   // contract id, buy order, sell order

// One order record as the history printout and the cause rules need it.
struct Rec {
  uint64_t line = 0;
  uint64_t time = 0;
  Activity activity = Activity::Entry;
  Side side = Side::Buy;
  int64_t price = 0;
  uint32_t volume = 0;
  bool market = false, stop_loss = false, ioc = false, pre_open = false;
  char spread = '*';
  std::vector<EventKind> events;
  std::optional<SkipReason> skipped;
  bool applied = false;  // its event went to the engine (inside the window)
};

struct NseTrade {
  uint64_t number = 0, time = 0;
  uint32_t symbol = 0;
  uint64_t buy = 0, sell = 0;
  int64_t price = 0;
  uint32_t qty = 0;
};

struct EngineTrade {
  uint64_t time = 0, line = 0;  // of the order record whose event caused the trade
  uint32_t symbol = 0;
  uint64_t buy = 0, sell = 0, maker = 0, taker = 0;
  int64_t price = 0;
  uint32_t qty = 0;
};

bool is_test(const lob::nse::Contract& c) { return c.symbol.find("NSETEST") != std::string::npos; }

std::string clock(uint64_t jiffies) { return lob::nse::format_time(jiffies).substr(11); }

const char* side_text(Side s) { return s == Side::Buy ? "B" : "S"; }

const char* activity_text(Activity a) {
  switch (a) {
    case Activity::Entry: return "entry ";
    case Activity::Modify: return "modify";
    case Activity::Cancel: return "cancel";
  }
  return "?";
}

const char* event_text(EventKind k) {
  switch (k) {
    case EventKind::Limit: return "LIMIT";
    case EventKind::Market: return "MARKET";
    case EventKind::Modify: return "MODIFY";
    case EventKind::Cancel: return "CANCEL";
  }
  return "?";
}

std::string pct(uint64_t n, uint64_t of) {
  char buf[32];
  std::snprintf(buf, sizeof buf, "%5.1f%%", of == 0 ? 0.0 : 100.0 * static_cast<double>(n) / static_cast<double>(of));
  return buf;
}

std::string rupees(int64_t paise) {
  char buf[32];
  std::snprintf(buf, sizeof buf, "%lld.%02lld", static_cast<long long>(paise / 100), static_cast<long long>(paise % 100));
  return buf;
}

// Causes, in the order they are tried. Missed = NSE trade the engine never produced.
enum MissedCause : int {
  kMissSpread,
  kMissStopLoss,
  kMissOtherSkip,
  kMissPartlyFilled,
  kMissModified,
  kMissEngineOther,
  kMissUnexplained,
  kMissCount
};
const char* missed_text(int c) {
  switch (c) {
    case kMissSpread: return "one side is a spread or combination leg (skipped)";
    case kMissStopLoss: return "one side is a stop-loss order (skipped)";
    case kMissOtherSkip: return "one side was skipped for another reason";
    case kMissPartlyFilled: return "one side was partly filled in NSE before";
    case kMissModified: return "one side was modified before the trade";
    case kMissEngineOther: return "one side traded with another order in the engine";
    case kMissUnexplained: return "unexplained";
  }
  return "?";
}

enum OnlyCause : int {
  kOnlyOtherTime,
  kOnlyMakerTakenBySkipped,
  kOnlyUsedUp,
  kOnlyTakerTradedElsewhere,
  kOnlyLaterChange,
  kOnlyUnexplained,
  kOnlyCount
};
const char* only_text(int c) {
  switch (c) {
    case kOnlyOtherTime: return "the pair traded in NSE, but outside the window";
    case kOnlyMakerTakenBySkipped: return "in NSE the resting side was hit by a skipped order first";
    case kOnlyUsedUp: return "one side was already used up by other NSE trades";
    case kOnlyTakerTradedElsewhere: return "in NSE the incoming side traded with other orders";
    case kOnlyLaterChange: return "one side was modified or cancelled in NSE later, untraded";
    case kOnlyUnexplained: return "unexplained";
  }
  return "?";
}

struct ContractStats {
  uint64_t nse = 0, exact = 0, different = 0, missed = 0, engine_only = 0;
};

}  // namespace

int main(int argc, char** argv) {
  std::string orders_path, trades_path, contracts_path;
  std::size_t examples = 3;
  for (int i = 1; i < argc; ++i) {
    const std::string_view arg = argv[i];
    if (arg == "--examples" && i + 1 < argc) {
      examples = std::stoul(argv[++i]);
    } else if (arg.starts_with("-")) {
      std::fprintf(stderr, "usage: %s ORDERS_TXT TRADES_TXT CONTRACTS [--examples N]\n", argv[0]);
      return arg == "--help" || arg == "-h" ? 0 : 2;
    } else if (orders_path.empty()) {
      orders_path = arg;
    } else if (trades_path.empty()) {
      trades_path = arg;
    } else if (contracts_path.empty()) {
      contracts_path = arg;
    } else {
      std::fprintf(stderr, "error: unexpected argument '%s'\n", argv[i]);
      return 2;
    }
  }
  if (contracts_path.empty()) {
    std::fprintf(stderr, "usage: %s ORDERS_TXT TRADES_TXT CONTRACTS [--examples N]\n", argv[0]);
    return 2;
  }

  // ---- Orders: convert every record, keep its history, find the window. ----
  std::ifstream orders_in(orders_path, std::ios::binary);
  if (!orders_in) {
    std::fprintf(stderr, "error: cannot open %s\n", orders_path.c_str());
    return 3;
  }
  lob::nse::EventConverter converter;
  std::map<OrderKey, std::vector<Rec>> history;
  struct Pending {
    lob::replay::Event event;
    OrderKey key;
    std::size_t index;  // into history[key]
  };
  std::vector<Pending> pending;
  std::optional<uint64_t> window_lo, window_hi;
  std::string line, error;
  lob::nse::OrderRecord r;
  uint64_t n = 0;
  while (std::getline(orders_in, line)) {
    if (!lob::nse::parse_order(line, ++n, r, error)) {
      std::fprintf(stderr, "error: %s: %s\n", orders_path.c_str(), error.c_str());
      return 2;
    }
    const auto result = converter.convert(r);
    Rec rec;
    rec.line = n;
    rec.time = r.time;
    rec.activity = r.activity;
    rec.side = r.side;
    rec.price = r.limit_price;
    rec.volume = r.volume_original;
    rec.market = r.market;
    rec.stop_loss = r.stop_loss;
    rec.ioc = r.ioc;
    rec.pre_open = r.record_indicator == "PO";
    rec.spread = r.spread_type;
    rec.skipped = result.skipped;
    for (const auto& e : result.events) rec.events.push_back(e.kind);
    const OrderKey key{r.order_number, result.symbol};
    auto& h = history[key];
    h.push_back(rec);
    if (is_test(r.contract)) continue;
    window_lo = window_lo ? std::min(*window_lo, r.time) : r.time;
    window_hi = window_hi ? std::max(*window_hi, r.time) : r.time;
    for (const auto& e : result.events) pending.push_back({e, key, h.size() - 1});
  }
  if (!window_lo) {
    std::fprintf(stderr, "error: no order records on a real contract\n");
    return 2;
  }
  const lob::nse::ContractTable& contracts = converter.contracts();

  // ---- The contracts side file must describe the same ids. ----
  {
    std::ifstream in(contracts_path, std::ios::binary);
    if (!in) {
      std::fprintf(stderr, "error: cannot open %s\n", contracts_path.c_str());
      return 3;
    }
    std::size_t rows = 0;
    while (std::getline(in, line)) {
      if (!line.empty() && line.back() == '\r') line.pop_back();
      if (line.empty() || line[0] == '#') continue;
      const std::size_t comma = line.find(',');
      const unsigned long id = comma == std::string::npos ? 0 : std::stoul(line.substr(0, comma));
      if (id == 0 || id > contracts.size() || lob::nse::contract_name(contracts.contract(id)) != line.substr(comma + 1)) {
        std::fprintf(stderr, "error: %s does not match this order file at '%s'\n", contracts_path.c_str(), line.c_str());
        return 2;
      }
      ++rows;
    }
    if (rows != contracts.size()) {
      std::fprintf(stderr, "error: %s has %zu contracts, the order file has %zu\n", contracts_path.c_str(), rows,
                   contracts.size());
      return 2;
    }
  }

  // ---- Replay the window through the engine. ----
  lob::EngineConfig config;
  config.expected_symbols = contracts.size() + 1;
  config.expected_resting_orders = 1 << 17;
  lob::MatchingEngine engine(config);
  std::unordered_map<uint64_t, Side> side_of;  // engine id -> side
  std::vector<EngineTrade> engine_trades;
  std::vector<lob::Trade> out;
  for (const Pending& p : pending) {
    const lob::replay::Event& e = p.event;
    Rec& rec = history[p.key][p.index];
    rec.applied = true;
    out.clear();
    lob::replay::centre_new_window(engine, e, config.window_ticks);  // each contract near its prices
    switch (e.kind) {
      case EventKind::Limit:
        side_of[e.id] = e.side;
        engine.submit_limit(e.symbol, e.id, e.side, e.price, e.qty, out);
        break;
      case EventKind::Market:
        side_of[e.id] = e.side;
        engine.submit_market(e.symbol, e.id, e.side, e.qty, out);
        break;
      case EventKind::Modify:
        engine.modify(e.id, e.price, e.qty, out);
        break;
      case EventKind::Cancel:
        engine.cancel(e.id);
        break;
    }
    for (const lob::Trade& t : out) {
      EngineTrade et;
      et.time = rec.time;
      et.line = rec.line;
      et.symbol = p.key.second;
      et.maker = t.makerId;
      et.taker = t.takerId;
      const bool taker_buys = side_of.at(t.takerId) == Side::Buy;
      et.buy = taker_buys ? t.takerId : t.makerId;
      et.sell = taker_buys ? t.makerId : t.takerId;
      et.price = t.price * lob::nse::kTickPaise;  // engine ticks back to paise, as NSE's trades
      et.qty = t.qty;
      engine_trades.push_back(et);
    }
  }

  // ---- NSE trades: all of them for the cause rules, the window for the comparison. ----
  std::ifstream trades_in(trades_path, std::ios::binary);
  if (!trades_in) {
    std::fprintf(stderr, "error: cannot open %s\n", trades_path.c_str());
    return 3;
  }
  std::vector<NseTrade> all_nse;
  std::vector<std::size_t> window_nse;
  std::map<OrderKey, std::vector<std::size_t>> nse_fills;  // order -> its NSE trades, in file order
  std::map<PairKey, std::vector<std::size_t>> nse_pairs_all;
  lob::nse::TradeRecord tr;
  n = 0;
  while (std::getline(trades_in, line)) {
    if (!lob::nse::parse_trade(line, ++n, tr, error)) {
      std::fprintf(stderr, "error: %s: %s\n", trades_path.c_str(), error.c_str());
      return 2;
    }
    if (is_test(tr.contract)) continue;
    const std::optional<uint32_t> symbol = contracts.find(tr.contract);
    if (!symbol) continue;  // a contract with no order in the order file cannot be in the window
    NseTrade t{tr.trade_number, tr.time, *symbol, tr.buy_order_number, tr.sell_order_number, tr.price, tr.quantity};
    const std::size_t i = all_nse.size();
    all_nse.push_back(t);
    nse_fills[{t.buy, t.symbol}].push_back(i);
    nse_fills[{t.sell, t.symbol}].push_back(i);
    nse_pairs_all[{t.symbol, t.buy, t.sell}].push_back(i);
    if (t.time >= *window_lo && t.time <= *window_hi) window_nse.push_back(i);
  }

  // ---- Match. ----
  std::map<PairKey, std::vector<std::size_t>> nse_by_pair, engine_by_pair;
  for (const std::size_t i : window_nse) nse_by_pair[{all_nse[i].symbol, all_nse[i].buy, all_nse[i].sell}].push_back(i);
  for (std::size_t i = 0; i < engine_trades.size(); ++i) {
    const EngineTrade& e = engine_trades[i];
    engine_by_pair[{e.symbol, e.buy, e.sell}].push_back(i);
  }
  std::vector<std::size_t> missed, engine_only;
  std::vector<std::pair<std::size_t, std::size_t>> exact, different;
  std::map<uint32_t, ContractStats> by_contract;
  for (const std::size_t i : window_nse) ++by_contract[all_nse[i].symbol].nse;
  std::vector<bool> engine_used(engine_trades.size(), false);
  for (const auto& [key, nse_list] : nse_by_pair) {
    std::vector<std::size_t> eng;
    if (const auto it = engine_by_pair.find(key); it != engine_by_pair.end()) eng = it->second;
    std::vector<bool> nse_done(nse_list.size(), false);
    for (std::size_t a = 0; a < nse_list.size(); ++a) {
      const NseTrade& t = all_nse[nse_list[a]];
      for (const std::size_t e : eng) {
        if (!engine_used[e] && engine_trades[e].price == t.price && engine_trades[e].qty == t.qty) {
          engine_used[e] = true;
          nse_done[a] = true;
          exact.emplace_back(nse_list[a], e);
          ++by_contract[t.symbol].exact;
          break;
        }
      }
    }
    for (std::size_t a = 0; a < nse_list.size(); ++a) {
      if (nse_done[a]) continue;
      for (const std::size_t e : eng) {
        if (!engine_used[e]) {
          engine_used[e] = true;
          nse_done[a] = true;
          different.emplace_back(nse_list[a], e);
          ++by_contract[all_nse[nse_list[a]].symbol].different;
          break;
        }
      }
      if (!nse_done[a]) {
        missed.push_back(nse_list[a]);
        ++by_contract[all_nse[nse_list[a]].symbol].missed;
      }
    }
  }
  for (std::size_t e = 0; e < engine_trades.size(); ++e) {
    if (!engine_used[e]) {
      engine_only.push_back(e);
      ++by_contract[engine_trades[e].symbol].engine_only;
    }
  }

  // ---- Cause helpers. ----
  const auto hist = [&](uint64_t order, uint32_t symbol) -> const std::vector<Rec>* {
    const auto it = history.find({order, symbol});
    return it == history.end() ? nullptr : &it->second;
  };
  const auto entry_skip = [&](uint64_t order, uint32_t symbol) -> std::optional<SkipReason> {
    const auto* h = hist(order, symbol);
    if (h == nullptr || h->empty()) return SkipReason::UnknownOrder;
    for (const Rec& rec : *h) {
      // Follow-up records of a skipped or IOC order are not a reason of their own.
      if (rec.skipped && rec.skipped != SkipReason::OfSkippedOrder && rec.skipped != SkipReason::OfIocOrder) {
        return rec.skipped;
      }
    }
    return std::nullopt;
  };
  // NSE quantity of `order` traded strictly before trade `before` (by time, then trade number), or
  // at or before `time` when `before` is not given.
  const auto nse_filled = [&](uint64_t order, uint32_t symbol, uint64_t time, std::optional<uint64_t> before) {
    uint64_t q = 0;
    if (const auto it = nse_fills.find({order, symbol}); it != nse_fills.end()) {
      for (const std::size_t i : it->second) {
        const NseTrade& t = all_nse[i];
        const bool earlier = before ? (t.time < time || (t.time == time && t.number < *before)) : t.time <= time;
        if (earlier) q += t.qty;
      }
    }
    return q;
  };
  const auto modified_by = [&](uint64_t order, uint32_t symbol, uint64_t time) {
    const auto* h = hist(order, symbol);
    if (h == nullptr) return false;
    return std::any_of(h->begin(), h->end(), [&](const Rec& rec) {
      return rec.activity == Activity::Modify && rec.time <= time;
    });
  };
  // Whether the order had nothing left open in NSE at `time`: walk its records and its NSE fills up
  // to `time` in time order (a fill at the same time as a record counts after it). An entry or a
  // modify sets the open quantity (a modify sets the new open quantity, see nse_fao.hpp (b)), a
  // cancel clears it, and each fill takes its quantity off.
  const auto nse_used_up = [&](uint64_t order, uint32_t symbol, uint64_t time) {
    const auto* h = hist(order, symbol);
    if (h == nullptr || h->empty() || h->front().time > time) return false;
    std::vector<std::pair<uint64_t, int64_t>> steps;  // (time, kind): kind < 0 is record -kind-1, else fill
    for (std::size_t k = 0; k < h->size(); ++k) {
      if ((*h)[k].time <= time) steps.emplace_back((*h)[k].time, -static_cast<int64_t>(k) - 1);
    }
    if (const auto it = nse_fills.find({order, symbol}); it != nse_fills.end()) {
      for (const std::size_t i : it->second) {
        if (all_nse[i].time <= time) steps.emplace_back(all_nse[i].time, static_cast<int64_t>(i));
      }
    }
    // Records sort before fills at the same time (negative kinds first); records keep file order.
    std::stable_sort(steps.begin(), steps.end(), [](const auto& a, const auto& b) {
      if (a.first != b.first) return a.first < b.first;
      return (a.second < 0) && (b.second >= 0);
    });
    int64_t open = 0;
    bool filled_since_record = false;  // used up by fills, not by its own cancel
    for (const auto& [t, kind] : steps) {
      if (kind < 0) {
        const Rec& rec = (*h)[static_cast<std::size_t>(-kind - 1)];
        open = rec.activity == Activity::Cancel ? 0 : static_cast<int64_t>(rec.volume);
        filled_since_record = false;
      } else {
        open -= all_nse[static_cast<std::size_t>(kind)].qty;
        filled_since_record = true;
      }
    }
    return open <= 0 && filled_since_record;
  };
  std::unordered_map<uint64_t, std::vector<std::size_t>> engine_of;  // order -> engine trades
  for (std::size_t i = 0; i < engine_trades.size(); ++i) {
    engine_of[engine_trades[i].buy].push_back(i);
    engine_of[engine_trades[i].sell].push_back(i);
  }

  // ---- Causes for missed NSE trades. ----
  std::array<std::vector<std::size_t>, kMissCount> missed_by;
  std::array<uint64_t, kMissCount> missed_any{};
  for (const std::size_t i : missed) {
    const NseTrade& t = all_nse[i];
    std::array<bool, kMissCount> has{};
    for (const uint64_t o : {t.buy, t.sell}) {
      if (const auto s = entry_skip(o, t.symbol)) {
        if (*s == SkipReason::Spread) has[kMissSpread] = true;
        else if (*s == SkipReason::StopLoss) has[kMissStopLoss] = true;
        else has[kMissOtherSkip] = true;
      }
      if (nse_filled(o, t.symbol, t.time, t.number) > 0) has[kMissPartlyFilled] = true;
      if (modified_by(o, t.symbol, t.time)) has[kMissModified] = true;
      if (const auto it = engine_of.find(o); it != engine_of.end()) {
        for (const std::size_t e : it->second) {
          const EngineTrade& et = engine_trades[e];
          if (et.buy != t.buy || et.sell != t.sell) has[kMissEngineOther] = true;
        }
      }
    }
    int first = kMissUnexplained;
    for (int c = 0; c < kMissUnexplained; ++c) {
      if (has[c]) {
        ++missed_any[c];
        if (first == kMissUnexplained) first = c;
      }
    }
    if (first == kMissUnexplained) ++missed_any[kMissUnexplained];
    missed_by[first].push_back(i);
  }

  // ---- Causes for engine-only trades. ----
  std::array<std::vector<std::size_t>, kOnlyCount> only_by;
  std::array<uint64_t, kOnlyCount> only_any{};
  std::array<uint64_t, lob::nse::kSkipReasonCount + 1> maker_hit_by{};  // by the skipped order's reason
  for (const std::size_t i : engine_only) {
    const EngineTrade& e = engine_trades[i];
    std::array<bool, kOnlyCount> has{};
    if (const auto it = nse_pairs_all.find({e.symbol, e.buy, e.sell}); it != nse_pairs_all.end()) {
      for (const std::size_t k : it->second) {
        if (all_nse[k].time < *window_lo || all_nse[k].time > *window_hi) has[kOnlyOtherTime] = true;
      }
    }
    if (const auto it = nse_fills.find({e.maker, e.symbol}); it != nse_fills.end()) {
      for (const std::size_t k : it->second) {
        const NseTrade& t = all_nse[k];
        const uint64_t other = t.buy == e.maker ? t.sell : t.buy;
        if (t.time > e.time || other == e.taker) continue;
        if (const auto s = entry_skip(other, e.symbol); s && !has[kOnlyMakerTakenBySkipped]) {
          has[kOnlyMakerTakenBySkipped] = true;
          ++maker_hit_by[static_cast<int>(*s)];
        }
      }
    }
    for (const uint64_t o : {e.buy, e.sell}) {
      if (nse_used_up(o, e.symbol, e.time)) has[kOnlyUsedUp] = true;
      const auto* h = hist(o, e.symbol);
      if (h != nullptr) {
        for (const Rec& rec : *h) {
          if (rec.time > e.time && rec.activity != Activity::Entry) has[kOnlyLaterChange] = true;
        }
      }
    }
    if (const auto it = nse_fills.find({e.taker, e.symbol}); it != nse_fills.end()) {
      for (const std::size_t k : it->second) {
        const NseTrade& t = all_nse[k];
        const uint64_t other = t.buy == e.taker ? t.sell : t.buy;
        if (other != e.maker && t.time >= *window_lo && t.time <= *window_hi) has[kOnlyTakerTradedElsewhere] = true;
      }
    }
    int first = kOnlyUnexplained;
    for (int c = 0; c < kOnlyUnexplained; ++c) {
      if (has[c]) {
        ++only_any[c];
        if (first == kOnlyUnexplained) first = c;
      }
    }
    if (first == kOnlyUnexplained) ++only_any[kOnlyUnexplained];
    only_by[first].push_back(i);
  }

  // ---- Report. ----
  const uint64_t total = window_nse.size();
  std::printf("window (IST)            %s to %s\n", lob::nse::format_time(*window_lo).c_str(),
              lob::nse::format_time(*window_hi).c_str());
  std::printf("events applied          %zu\n", pending.size());
  std::printf("NSE trades in window    %llu\n", static_cast<unsigned long long>(total));
  std::printf("engine trades           %zu\n\n", engine_trades.size());
  std::printf("match (percent of the %llu NSE trades)\n", static_cast<unsigned long long>(total));
  std::printf("  exact: same pair, price and quantity       %6zu  %s\n", exact.size(), pct(exact.size(), total).c_str());
  std::printf("  same pair, different price or quantity     %6zu  %s\n", different.size(),
              pct(different.size(), total).c_str());
  std::printf("  NSE trades the engine never produced       %6zu  %s\n", missed.size(), pct(missed.size(), total).c_str());
  std::printf("  engine trades NSE never produced           %6zu  %s\n", engine_only.size(),
              pct(engine_only.size(), total).c_str());
  if (!different.empty()) {
    uint64_t price_diff = 0, qty_diff = 0;
    for (const auto& [a, e] : different) {
      price_diff += all_nse[a].price != engine_trades[e].price;
      qty_diff += all_nse[a].qty != engine_trades[e].qty;
    }
    std::printf("    of the different ones: price differs %llu, quantity differs %llu\n",
                static_cast<unsigned long long>(price_diff), static_cast<unsigned long long>(qty_diff));
  }

  std::vector<std::pair<uint32_t, ContractStats>> worst(by_contract.begin(), by_contract.end());
  const auto badness = [](const ContractStats& s) { return s.nse - s.exact + s.engine_only; };
  std::stable_sort(worst.begin(), worst.end(),
                   [&](const auto& a, const auto& b) { return badness(a.second) > badness(b.second); });
  std::printf("\nworst contracts (NSE trades not matched exactly, plus engine-only trades)\n");
  std::printf("  %5s  %-38s %5s %6s %6s %6s %6s\n", "id", "contract", "NSE", "exact", "diff", "missed", "e-only");
  for (std::size_t i = 0; i < worst.size() && i < 10; ++i) {
    const auto& [id, s] = worst[i];
    std::printf("  %5u  %-38s %5llu %6llu %6llu %6llu %6llu\n", id, lob::nse::contract_name(contracts.contract(id)).c_str(),
                static_cast<unsigned long long>(s.nse), static_cast<unsigned long long>(s.exact),
                static_cast<unsigned long long>(s.different), static_cast<unsigned long long>(s.missed),
                static_cast<unsigned long long>(s.engine_only));
  }

  std::printf("\nlikely cause of NSE trades the engine missed (first that applies / any that applies)\n");
  for (int c = 0; c < kMissCount; ++c) {
    std::printf("  %-52s %6zu %s  %6llu\n", missed_text(c), missed_by[c].size(), pct(missed_by[c].size(), total).c_str(),
                static_cast<unsigned long long>(missed_any[c]));
  }
  std::printf("\nlikely cause of engine trades NSE never produced (first that applies / any that applies)\n");
  for (int c = 0; c < kOnlyCount; ++c) {
    std::printf("  %-58s %6zu  %6llu\n", only_text(c), only_by[c].size(), static_cast<unsigned long long>(only_any[c]));
  }
  std::printf("  the skipped order that hit the resting side first was:\n");
  for (int s = 0; s < lob::nse::kSkipReasonCount; ++s) {
    if (maker_hit_by[s] == 0) continue;
    std::printf("    %-56s %6llu\n", lob::nse::skip_reason_text(static_cast<SkipReason>(s)),
                static_cast<unsigned long long>(maker_hit_by[s]));
  }

  // ---- Worked examples. ----
  const auto print_order = [&](const char* role, uint64_t order, uint32_t symbol) {
    std::printf("    %s order %llu\n", role, static_cast<unsigned long long>(order));
    if (const auto* h = hist(order, symbol)) {
      for (const Rec& rec : *h) {
        std::string flags;
        if (rec.market) flags += " market";
        if (rec.stop_loss) flags += " stop-loss";
        if (rec.ioc) flags += " IOC";
        if (rec.pre_open) flags += " pre-open";
        if (rec.spread != '*') flags += std::string(" spread=") + rec.spread;
        std::string outcome;
        for (std::size_t k = 0; k < rec.events.size(); ++k) outcome += (k == 0 ? "-> " : "+") + std::string(event_text(rec.events[k]));
        if (!rec.events.empty() && !rec.applied) outcome += " (outside window)";
        if (rec.skipped) outcome += std::string(outcome.empty() ? "" : ", ") + "skipped: " + lob::nse::skip_reason_text(*rec.skipped);
        std::printf("      line %-7llu %s %s %s %9s x %-7u%s  %s\n", static_cast<unsigned long long>(rec.line),
                    clock(rec.time).c_str(), activity_text(rec.activity), side_text(rec.side), rupees(rec.price).c_str(),
                    rec.volume, flags.c_str(), outcome.c_str());
      }
    } else {
      std::printf("      not in the order file\n");
    }
    if (const auto it = nse_fills.find({order, symbol}); it != nse_fills.end()) {
      for (const std::size_t k : it->second) {
        const NseTrade& t = all_nse[k];
        if (t.time > *window_hi) continue;
        std::printf("      NSE trade    %s %s x %u with %llu\n", clock(t.time).c_str(), rupees(t.price).c_str(), t.qty,
                    static_cast<unsigned long long>(t.buy == order ? t.sell : t.buy));
      }
    }
    if (const auto it = engine_of.find(order); it != engine_of.end()) {
      for (const std::size_t k : it->second) {
        const EngineTrade& t = engine_trades[k];
        std::printf("      engine trade %s %s x %u with %llu (line %llu)\n", clock(t.time).c_str(), rupees(t.price).c_str(),
                    t.qty, static_cast<unsigned long long>(t.buy == order ? t.sell : t.buy),
                    static_cast<unsigned long long>(t.line));
      }
    }
  };
  std::printf("\nworked examples, NSE trades the engine missed\n");
  for (int c = 0; c < kMissCount; ++c) {
    for (std::size_t k = 0; k < missed_by[c].size() && k < examples; ++k) {
      const NseTrade& t = all_nse[missed_by[c][k]];
      std::printf("\n  [%s] NSE trade %llu at %s, %s: %s x %u\n", missed_text(c), static_cast<unsigned long long>(t.number),
                  clock(t.time).c_str(), lob::nse::contract_name(contracts.contract(t.symbol)).c_str(),
                  rupees(t.price).c_str(), t.qty);
      print_order("buy ", t.buy, t.symbol);
      print_order("sell", t.sell, t.symbol);
    }
  }
  std::printf("\nworked examples, engine trades NSE never produced\n");
  for (int c = 0; c < kOnlyCount; ++c) {
    for (std::size_t k = 0; k < only_by[c].size() && k < examples; ++k) {
      const EngineTrade& e = engine_trades[only_by[c][k]];
      std::printf("\n  [%s] engine trade at %s (line %llu), %s: %s x %u, maker %llu, taker %llu\n", only_text(c),
                  clock(e.time).c_str(), static_cast<unsigned long long>(e.line),
                  lob::nse::contract_name(contracts.contract(e.symbol)).c_str(), rupees(e.price).c_str(), e.qty,
                  static_cast<unsigned long long>(e.maker), static_cast<unsigned long long>(e.taker));
      print_order("buy ", e.buy, e.symbol);
      print_order("sell", e.sell, e.symbol);
    }
  }
  return 0;
}
