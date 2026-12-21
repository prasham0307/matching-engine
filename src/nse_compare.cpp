#include "lob/nse_compare.hpp"

#include <algorithm>
#include <string>

namespace lob::nse {

namespace {

using replay::EventKind;

bool is_test(const Contract& c) { return c.symbol.find("NSETEST") != std::string::npos; }

std::string clock(uint64_t jiffies) { return format_time(jiffies).substr(11); }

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

}  // namespace

const char* Comparison::missed_text(int c) {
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

const char* Comparison::only_text(int c) {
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

// ---- Orders: convert every record, keep its history, find the window. ----
Comparison::Status Comparison::read_orders(std::istream& in, std::string& error) {
  std::string line;
  OrderRecord r;
  uint64_t n = 0;
  while (std::getline(in, line)) {
    if (!parse_order(line, ++n, r, error)) return Status::BadLine;
    const auto result = converter_.convert(r);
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
    auto& h = history_[key];
    h.push_back(rec);
    if (is_test(r.contract)) continue;
    window_lo_ = window_lo_ ? std::min(*window_lo_, r.time) : r.time;
    window_hi_ = window_hi_ ? std::max(*window_hi_, r.time) : r.time;
    for (const auto& e : result.events) pending_.push_back({e, key, h.size() - 1});
  }
  return window_lo_ ? Status::Ok : Status::NoRealOrders;
}

// ---- Replay the window through the engine. ----
void Comparison::replay() {
  EngineConfig config;
  config.expected_symbols = contracts().size() + 1;
  config.expected_resting_orders = 1 << 17;
  engine_ = std::make_unique<MatchingEngine>(config);
  MatchingEngine& engine = *engine_;
  std::unordered_map<uint64_t, Side> side_of;  // engine id -> side
  std::vector<Trade> out;
  for (const Pending& p : pending_) {
    const replay::Event& e = p.event;
    Rec& rec = history_[p.key][p.index];
    rec.applied = true;
    out.clear();
    replay::centre_new_window(engine, e, config.window_ticks);  // each contract near its prices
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
    for (const Trade& t : out) {
      EngineTrade et;
      et.time = rec.time;
      et.line = rec.line;
      et.symbol = p.key.second;
      et.maker = t.makerId;
      et.taker = t.takerId;
      const bool taker_buys = side_of.at(t.takerId) == Side::Buy;
      et.buy = taker_buys ? t.takerId : t.makerId;
      et.sell = taker_buys ? t.makerId : t.takerId;
      et.price = t.price * kTickPaise;  // engine ticks back to paise, as NSE's trades
      et.qty = t.qty;
      engine_trades_.push_back(et);
    }
  }
}

// ---- NSE trades: all of them for the cause rules, the window for the comparison. ----
Comparison::Status Comparison::read_trades(std::istream& in, std::string& error) {
  std::string line;
  TradeRecord tr;
  uint64_t n = 0;
  while (std::getline(in, line)) {
    if (!parse_trade(line, ++n, tr, error)) return Status::BadLine;
    if (is_test(tr.contract)) continue;
    const std::optional<uint32_t> symbol = contracts().find(tr.contract);
    if (!symbol) continue;  // a contract with no order in the order file cannot be in the window
    NseTrade t{tr.trade_number, tr.time, *symbol, tr.buy_order_number, tr.sell_order_number, tr.price, tr.quantity};
    const std::size_t i = all_nse_.size();
    all_nse_.push_back(t);
    nse_fills_[{t.buy, t.symbol}].push_back(i);
    nse_fills_[{t.sell, t.symbol}].push_back(i);
    nse_pairs_all_[{t.symbol, t.buy, t.sell}].push_back(i);
    if (t.time >= *window_lo_ && t.time <= *window_hi_) window_nse_.push_back(i);
  }
  return Status::Ok;
}

// ---- Cause helpers. ----
const std::vector<Comparison::Rec>* Comparison::hist(uint64_t order, uint32_t symbol) const {
  const auto it = history_.find({order, symbol});
  return it == history_.end() ? nullptr : &it->second;
}

std::optional<SkipReason> Comparison::entry_skip(uint64_t order, uint32_t symbol) const {
  const auto* h = hist(order, symbol);
  if (h == nullptr || h->empty()) return SkipReason::UnknownOrder;
  for (const Rec& rec : *h) {
    // Follow-up records of a skipped or IOC order are not a reason of their own.
    if (rec.skipped && rec.skipped != SkipReason::OfSkippedOrder && rec.skipped != SkipReason::OfIocOrder) {
      return rec.skipped;
    }
  }
  return std::nullopt;
}

// NSE quantity of `order` traded strictly before trade `before` (by time, then trade number), or
// at or before `time` when `before` is not given.
uint64_t Comparison::nse_filled(uint64_t order, uint32_t symbol, uint64_t time, std::optional<uint64_t> before) const {
  uint64_t q = 0;
  if (const auto it = nse_fills_.find({order, symbol}); it != nse_fills_.end()) {
    for (const std::size_t i : it->second) {
      const NseTrade& t = all_nse_[i];
      const bool earlier = before ? (t.time < time || (t.time == time && t.number < *before)) : t.time <= time;
      if (earlier) q += t.qty;
    }
  }
  return q;
}

bool Comparison::modified_by(uint64_t order, uint32_t symbol, uint64_t time) const {
  const auto* h = hist(order, symbol);
  if (h == nullptr) return false;
  return std::any_of(h->begin(), h->end(), [&](const Rec& rec) {
    return rec.activity == Activity::Modify && rec.time <= time;
  });
}

// Whether the order had nothing left open in NSE at `time`: walk its records and its NSE fills up
// to `time` in time order (a fill at the same time as a record counts after it). An entry or a
// modify sets the open quantity (a modify sets the new open quantity, see nse_fao.hpp (b)), a
// cancel clears it, and each fill takes its quantity off.
bool Comparison::nse_used_up(uint64_t order, uint32_t symbol, uint64_t time) const {
  const auto* h = hist(order, symbol);
  if (h == nullptr || h->empty() || h->front().time > time) return false;
  std::vector<std::pair<uint64_t, int64_t>> steps;  // (time, kind): kind < 0 is record -kind-1, else fill
  for (std::size_t k = 0; k < h->size(); ++k) {
    if ((*h)[k].time <= time) steps.emplace_back((*h)[k].time, -static_cast<int64_t>(k) - 1);
  }
  if (const auto it = nse_fills_.find({order, symbol}); it != nse_fills_.end()) {
    for (const std::size_t i : it->second) {
      if (all_nse_[i].time <= time) steps.emplace_back(all_nse_[i].time, static_cast<int64_t>(i));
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
      open -= all_nse_[static_cast<std::size_t>(kind)].qty;
      filled_since_record = true;
    }
  }
  return open <= 0 && filled_since_record;
}

void Comparison::analyse() {
  // ---- Match. ----
  std::map<PairKey, std::vector<std::size_t>> nse_by_pair, engine_by_pair;
  for (const std::size_t i : window_nse_) nse_by_pair[{all_nse_[i].symbol, all_nse_[i].buy, all_nse_[i].sell}].push_back(i);
  for (std::size_t i = 0; i < engine_trades_.size(); ++i) {
    const EngineTrade& e = engine_trades_[i];
    engine_by_pair[{e.symbol, e.buy, e.sell}].push_back(i);
  }
  for (const std::size_t i : window_nse_) ++by_contract_[all_nse_[i].symbol].nse;
  std::vector<bool> engine_used(engine_trades_.size(), false);
  for (const auto& [key, nse_list] : nse_by_pair) {
    std::vector<std::size_t> eng;
    if (const auto it = engine_by_pair.find(key); it != engine_by_pair.end()) eng = it->second;
    std::vector<bool> nse_done(nse_list.size(), false);
    for (std::size_t a = 0; a < nse_list.size(); ++a) {
      const NseTrade& t = all_nse_[nse_list[a]];
      for (const std::size_t e : eng) {
        if (!engine_used[e] && engine_trades_[e].price == t.price && engine_trades_[e].qty == t.qty) {
          engine_used[e] = true;
          nse_done[a] = true;
          exact_.emplace_back(nse_list[a], e);
          ++by_contract_[t.symbol].exact;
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
          different_.emplace_back(nse_list[a], e);
          ++by_contract_[all_nse_[nse_list[a]].symbol].different;
          break;
        }
      }
      if (!nse_done[a]) {
        missed_.push_back(nse_list[a]);
        ++by_contract_[all_nse_[nse_list[a]].symbol].missed;
      }
    }
  }
  for (std::size_t e = 0; e < engine_trades_.size(); ++e) {
    if (!engine_used[e]) {
      engine_only_.push_back(e);
      ++by_contract_[engine_trades_[e].symbol].engine_only;
    }
  }

  for (std::size_t i = 0; i < engine_trades_.size(); ++i) {
    engine_of_[engine_trades_[i].buy].push_back(i);
    engine_of_[engine_trades_[i].sell].push_back(i);
  }

  // ---- Causes for missed NSE trades. ----
  for (const std::size_t i : missed_) {
    const NseTrade& t = all_nse_[i];
    std::array<bool, kMissCount> has{};
    for (const uint64_t o : {t.buy, t.sell}) {
      if (const auto s = entry_skip(o, t.symbol)) {
        if (*s == SkipReason::Spread) has[kMissSpread] = true;
        else if (*s == SkipReason::StopLoss) has[kMissStopLoss] = true;
        else has[kMissOtherSkip] = true;
      }
      if (nse_filled(o, t.symbol, t.time, t.number) > 0) has[kMissPartlyFilled] = true;
      if (modified_by(o, t.symbol, t.time)) has[kMissModified] = true;
      if (const auto it = engine_of_.find(o); it != engine_of_.end()) {
        for (const std::size_t e : it->second) {
          const EngineTrade& et = engine_trades_[e];
          if (et.buy != t.buy || et.sell != t.sell) has[kMissEngineOther] = true;
        }
      }
    }
    int first = kMissUnexplained;
    for (int c = 0; c < kMissUnexplained; ++c) {
      if (has[c]) {
        ++missed_any_[c];
        if (first == kMissUnexplained) first = c;
      }
    }
    if (first == kMissUnexplained) ++missed_any_[kMissUnexplained];
    missed_by_[first].push_back(i);
  }

  // ---- Causes for engine-only trades. ----
  for (const std::size_t i : engine_only_) {
    const EngineTrade& e = engine_trades_[i];
    std::array<bool, kOnlyCount> has{};
    if (const auto it = nse_pairs_all_.find({e.symbol, e.buy, e.sell}); it != nse_pairs_all_.end()) {
      for (const std::size_t k : it->second) {
        if (all_nse_[k].time < *window_lo_ || all_nse_[k].time > *window_hi_) has[kOnlyOtherTime] = true;
      }
    }
    if (const auto it = nse_fills_.find({e.maker, e.symbol}); it != nse_fills_.end()) {
      for (const std::size_t k : it->second) {
        const NseTrade& t = all_nse_[k];
        const uint64_t other = t.buy == e.maker ? t.sell : t.buy;
        if (t.time > e.time || other == e.taker) continue;
        if (const auto s = entry_skip(other, e.symbol); s && !has[kOnlyMakerTakenBySkipped]) {
          has[kOnlyMakerTakenBySkipped] = true;
          ++maker_hit_by_[static_cast<int>(*s)];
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
    if (const auto it = nse_fills_.find({e.taker, e.symbol}); it != nse_fills_.end()) {
      for (const std::size_t k : it->second) {
        const NseTrade& t = all_nse_[k];
        const uint64_t other = t.buy == e.taker ? t.sell : t.buy;
        if (other != e.maker && t.time >= *window_lo_ && t.time <= *window_hi_) has[kOnlyTakerTradedElsewhere] = true;
      }
    }
    int first = kOnlyUnexplained;
    for (int c = 0; c < kOnlyUnexplained; ++c) {
      if (has[c]) {
        ++only_any_[c];
        if (first == kOnlyUnexplained) first = c;
      }
    }
    if (first == kOnlyUnexplained) ++only_any_[kOnlyUnexplained];
    only_by_[first].push_back(i);
  }
}

// ---- Report. ----
void Comparison::print_report(std::FILE* f, std::size_t examples) const {
  const ContractTable& contracts = this->contracts();
  const uint64_t total = window_nse_.size();
  std::fprintf(f, "window (IST)            %s to %s\n", format_time(*window_lo_).c_str(), format_time(*window_hi_).c_str());
  std::fprintf(f, "events applied          %zu\n", pending_.size());
  std::fprintf(f, "NSE trades in window    %llu\n", static_cast<unsigned long long>(total));
  std::fprintf(f, "engine trades           %zu\n\n", engine_trades_.size());
  std::fprintf(f, "match (percent of the %llu NSE trades)\n", static_cast<unsigned long long>(total));
  std::fprintf(f, "  exact: same pair, price and quantity       %6zu  %s\n", exact_.size(), pct(exact_.size(), total).c_str());
  std::fprintf(f, "  same pair, different price or quantity     %6zu  %s\n", different_.size(),
               pct(different_.size(), total).c_str());
  std::fprintf(f, "  NSE trades the engine never produced       %6zu  %s\n", missed_.size(), pct(missed_.size(), total).c_str());
  std::fprintf(f, "  engine trades NSE never produced           %6zu  %s\n", engine_only_.size(),
               pct(engine_only_.size(), total).c_str());
  if (!different_.empty()) {
    uint64_t price_diff = 0, qty_diff = 0;
    for (const auto& [a, e] : different_) {
      price_diff += all_nse_[a].price != engine_trades_[e].price;
      qty_diff += all_nse_[a].qty != engine_trades_[e].qty;
    }
    std::fprintf(f, "    of the different ones: price differs %llu, quantity differs %llu\n",
                 static_cast<unsigned long long>(price_diff), static_cast<unsigned long long>(qty_diff));
  }

  std::vector<std::pair<uint32_t, ContractStats>> worst(by_contract_.begin(), by_contract_.end());
  const auto badness = [](const ContractStats& s) { return s.nse - s.exact + s.engine_only; };
  std::stable_sort(worst.begin(), worst.end(),
                   [&](const auto& a, const auto& b) { return badness(a.second) > badness(b.second); });
  std::fprintf(f, "\nworst contracts (NSE trades not matched exactly, plus engine-only trades)\n");
  std::fprintf(f, "  %5s  %-38s %5s %6s %6s %6s %6s\n", "id", "contract", "NSE", "exact", "diff", "missed", "e-only");
  for (std::size_t i = 0; i < worst.size() && i < 10; ++i) {
    const auto& [id, s] = worst[i];
    std::fprintf(f, "  %5u  %-38s %5llu %6llu %6llu %6llu %6llu\n", id, contract_name(contracts.contract(id)).c_str(),
                 static_cast<unsigned long long>(s.nse), static_cast<unsigned long long>(s.exact),
                 static_cast<unsigned long long>(s.different), static_cast<unsigned long long>(s.missed),
                 static_cast<unsigned long long>(s.engine_only));
  }

  std::fprintf(f, "\nlikely cause of NSE trades the engine missed (first that applies / any that applies)\n");
  for (int c = 0; c < kMissCount; ++c) {
    std::fprintf(f, "  %-52s %6zu %s  %6llu\n", missed_text(c), missed_by_[c].size(), pct(missed_by_[c].size(), total).c_str(),
                 static_cast<unsigned long long>(missed_any_[c]));
  }
  std::fprintf(f, "\nlikely cause of engine trades NSE never produced (first that applies / any that applies)\n");
  for (int c = 0; c < kOnlyCount; ++c) {
    std::fprintf(f, "  %-58s %6zu  %6llu\n", only_text(c), only_by_[c].size(), static_cast<unsigned long long>(only_any_[c]));
  }
  std::fprintf(f, "  the skipped order that hit the resting side first was:\n");
  for (int s = 0; s < kSkipReasonCount; ++s) {
    if (maker_hit_by_[s] == 0) continue;
    std::fprintf(f, "    %-56s %6llu\n", skip_reason_text(static_cast<SkipReason>(s)),
                 static_cast<unsigned long long>(maker_hit_by_[s]));
  }

  // ---- Worked examples. ----
  const auto print_order = [&](const char* role, uint64_t order, uint32_t symbol) {
    std::fprintf(f, "    %s order %llu\n", role, static_cast<unsigned long long>(order));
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
        if (rec.skipped) outcome += std::string(outcome.empty() ? "" : ", ") + "skipped: " + skip_reason_text(*rec.skipped);
        std::fprintf(f, "      line %-7llu %s %s %s %9s x %-7u%s  %s\n", static_cast<unsigned long long>(rec.line),
                     clock(rec.time).c_str(), activity_text(rec.activity), side_text(rec.side), rupees(rec.price).c_str(),
                     rec.volume, flags.c_str(), outcome.c_str());
      }
    } else {
      std::fprintf(f, "      not in the order file\n");
    }
    if (const auto it = nse_fills_.find({order, symbol}); it != nse_fills_.end()) {
      for (const std::size_t k : it->second) {
        const NseTrade& t = all_nse_[k];
        if (t.time > *window_hi_) continue;
        std::fprintf(f, "      NSE trade    %s %s x %u with %llu\n", clock(t.time).c_str(), rupees(t.price).c_str(), t.qty,
                     static_cast<unsigned long long>(t.buy == order ? t.sell : t.buy));
      }
    }
    if (const auto it = engine_of_.find(order); it != engine_of_.end()) {
      for (const std::size_t k : it->second) {
        const EngineTrade& t = engine_trades_[k];
        std::fprintf(f, "      engine trade %s %s x %u with %llu (line %llu)\n", clock(t.time).c_str(), rupees(t.price).c_str(),
                     t.qty, static_cast<unsigned long long>(t.buy == order ? t.sell : t.buy),
                     static_cast<unsigned long long>(t.line));
      }
    }
  };
  std::fprintf(f, "\nworked examples, NSE trades the engine missed\n");
  for (int c = 0; c < kMissCount; ++c) {
    for (std::size_t k = 0; k < missed_by_[c].size() && k < examples; ++k) {
      const NseTrade& t = all_nse_[missed_by_[c][k]];
      std::fprintf(f, "\n  [%s] NSE trade %llu at %s, %s: %s x %u\n", missed_text(c), static_cast<unsigned long long>(t.number),
                   clock(t.time).c_str(), contract_name(contracts.contract(t.symbol)).c_str(), rupees(t.price).c_str(), t.qty);
      print_order("buy ", t.buy, t.symbol);
      print_order("sell", t.sell, t.symbol);
    }
  }
  std::fprintf(f, "\nworked examples, engine trades NSE never produced\n");
  for (int c = 0; c < kOnlyCount; ++c) {
    for (std::size_t k = 0; k < only_by_[c].size() && k < examples; ++k) {
      const EngineTrade& e = engine_trades_[only_by_[c][k]];
      std::fprintf(f, "\n  [%s] engine trade at %s (line %llu), %s: %s x %u, maker %llu, taker %llu\n", only_text(c),
                   clock(e.time).c_str(), static_cast<unsigned long long>(e.line),
                   contract_name(contracts.contract(e.symbol)).c_str(), rupees(e.price).c_str(), e.qty,
                   static_cast<unsigned long long>(e.maker), static_cast<unsigned long long>(e.taker));
      print_order("buy ", e.buy, e.symbol);
      print_order("sell", e.sell, e.symbol);
    }
  }
}

}  // namespace lob::nse
