// nse_replay_bench: engine-only speed of replaying a real NSE F&O order file.
//
//   nse_replay_bench ORDERS_TXT [--runs N] [--pin-core C] [--fallback] [--old-layout]
//
// Every order record is parsed and converted (lob/nse_events, the same rules as nse_convert and
// nse_compare) into an in-memory vector of events BEFORE any timing. Each run then builds a fresh
// MatchingEngine and times two phases separately, with one steady_clock reading before, between
// and after them:
//   creation  every contract's book is created up front with MatchingEngine::add_symbol (the
//             contracts that have a limit order with quantity above 0)
//   matching  every event is applied to the engine, with no parsing, no I/O and no per-event timer
// It reports both per run, and their medians and ranges. One untimed warm-up run comes first
// (printed, not counted): the very first run is several times slower while it first touches the
// memory of 2,000-odd books.
//
// Window placement (default): each contract's window is centred on the price of its first limit
// order with quantity above 0, the same rule centre_new_window applies in nse_compare. Prices are
// 5-paise ticks (lob/nse_events.hpp).
//
// --old-layout replays as commit 6b36be8 did: prices in paise (ticks times 5) and every window at
// the engine default [0, 4096). The matching rules do not depend on the window, so both layouts
// give the same trades and checksum, and with --fallback the old layout must report the same
// out-of-window count as 6b36be8 (131,803 on NSE's sample). It exists so the two layouts can be
// compared on matching time alone, which 6b36be8's own binary cannot report (it creates each book
// inside the matching loop, on the contract's first order).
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
#include <unordered_set>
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
  double creation_seconds = 0;
  double matching_seconds = 0;
  uint64_t trades = 0;
  uint64_t checksum = 0;
};

// A book to create before matching: its symbol and window base.
struct BookPlan {
  uint32_t symbol = 0;
  int64_t window_base = 0;
};

lob::EngineConfig engine_config(std::size_t contracts) {
  lob::EngineConfig config;
  config.expected_symbols = contracts + 1;
  config.expected_resting_orders = 1 << 17;
  return config;
}

// One book per symbol that has a limit order with quantity above 0, in first-seen order: centred
// on that order's price, or at the config's base for the old layout.
std::vector<BookPlan> plan_books(const std::vector<Event>& events, bool old_layout) {
  std::vector<BookPlan> plan;
  std::unordered_set<uint32_t> seen;
  const lob::EngineConfig config = engine_config(0);
  for (const Event& e : events) {
    if (e.kind != EventKind::Limit || e.qty == 0 || !seen.insert(e.symbol).second) continue;
    plan.push_back({e.symbol, old_layout ? config.window_base : lob::centred_window_base(e.price, config.window_ticks)});
  }
  return plan;
}

void create_books(lob::MatchingEngine& engine, const std::vector<BookPlan>& plan) {
  for (const BookPlan& b : plan) engine.add_symbol(b.symbol, b.window_base);
}

// Applies one event. Shared by the timed loop and the untimed fallback pass.
inline void apply(lob::MatchingEngine& engine, const Event& e, std::vector<lob::Trade>& out) {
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

RunResult run_once(const std::vector<Event>& events, const std::vector<BookPlan>& plan, std::size_t contracts) {
  lob::MatchingEngine engine(engine_config(contracts));
  std::vector<lob::Trade> out;
  out.reserve(256);
  RunResult r;
  const auto t0 = std::chrono::steady_clock::now();
  create_books(engine, plan);
  const auto t1 = std::chrono::steady_clock::now();
  for (const Event& e : events) {
    apply(engine, e, out);
    for (const lob::Trade& t : out) {
      r.checksum = (r.checksum * 0x100000001b3ULL) ^ t.makerId ^ (t.takerId << 20) ^ (uint64_t{t.qty} << 40);
      ++r.trades;
    }
  }
  const auto t2 = std::chrono::steady_clock::now();
  r.creation_seconds = std::chrono::duration<double>(t1 - t0).count();
  r.matching_seconds = std::chrono::duration<double>(t2 - t1).count();
  return r;
}

double median_of(std::vector<double> v) {
  std::sort(v.begin(), v.end());
  return v.size() % 2 ? v[v.size() / 2] : (v[v.size() / 2 - 1] + v[v.size() / 2]) / 2;
}

void usage(const char* argv0) {
  std::fprintf(stderr, "usage: %s ORDERS_TXT [--runs N] [--pin-core C] [--fallback] [--old-layout]\n", argv0);
}

}  // namespace

int main(int argc, char** argv) {
  std::string orders_path;
  uint64_t runs = 5;
  int pin_core = -1;
  bool fallback = false;
  bool old_layout = false;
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
    } else if (arg == "--old-layout") {
      old_layout = true;
    } else if (arg.starts_with("-") || !orders_path.empty()) {
      usage(argv[0]);
      return arg == "--help" || arg == "-h" ? 0 : 2;
    } else {
      orders_path = arg;
    }
  }
  if (orders_path.empty()) {
    usage(argv[0]);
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
  if (old_layout) {
    for (Event& e : events) e.price *= lob::nse::kTickPaise;  // back to paise, as 6b36be8 replayed
  }
  const lob::nse::ContractTable& contracts = converter.contracts();
  const std::vector<BookPlan> plan = plan_books(events, old_layout);
  std::printf("records %llu, events %zu, contracts %zu, books created before matching %zu, layout %s, pinned core %d\n",
              static_cast<unsigned long long>(n), events.size(), contracts.size(), plan.size(),
              old_layout ? "old (paise, windows at 0)" : "centred (5-paise ticks)", pin_core);

  // ---- One warm-up run, then the timed runs. ----
  const RunResult warm = run_once(events, plan, contracts.size());
  std::printf("warm-up: creation %.4f s, matching %.4f s (not counted)\n", warm.creation_seconds,
              warm.matching_seconds);
  std::vector<double> creation_ms, rates;
  const RunResult& first = warm;
  for (uint64_t k = 0; k < runs; ++k) {
    const RunResult res = run_once(events, plan, contracts.size());
    if (res.trades != first.trades || res.checksum != first.checksum) {
      std::fprintf(stderr, "error: run %llu gave %llu trades, checksum %016llx; the warm-up gave %llu, %016llx\n",
                   static_cast<unsigned long long>(k + 1), static_cast<unsigned long long>(res.trades),
                   static_cast<unsigned long long>(res.checksum), static_cast<unsigned long long>(first.trades),
                   static_cast<unsigned long long>(first.checksum));
      return 1;
    }
    const double rate = static_cast<double>(events.size()) / res.matching_seconds;
    creation_ms.push_back(res.creation_seconds * 1000);
    rates.push_back(rate);
    std::printf("run %llu: creation %.2f ms, matching %.4f s, %.0f events/s\n", static_cast<unsigned long long>(k + 1),
                res.creation_seconds * 1000, res.matching_seconds, rate);
  }
  std::printf("trades %llu, checksum %016llx (same in every run)\n", static_cast<unsigned long long>(first.trades),
              static_cast<unsigned long long>(first.checksum));
  std::printf("RESULT matching_events_per_sec_median=%.0f min=%.0f max=%.0f creation_ms_median=%.2f min=%.2f max=%.2f runs=%zu\n",
              median_of(rates), *std::min_element(rates.begin(), rates.end()),
              *std::max_element(rates.begin(), rates.end()), median_of(creation_ms),
              *std::min_element(creation_ms.begin(), creation_ms.end()),
              *std::max_element(creation_ms.begin(), creation_ms.end()), rates.size());

  // ---- Untimed: how many resting orders took the out-of-window path. ----
  if (fallback) {
    lob::MatchingEngine engine(engine_config(contracts.size()));
    create_books(engine, plan);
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
    const auto print = [&](const char* title, std::vector<std::pair<uint64_t, uint32_t>> rank) {
      std::sort(rank.begin(), rank.end(), [](const auto& a, const auto& b) {
        return a.first != b.first ? a.first > b.first : a.second < b.second;
      });
      std::printf("%s\n", title);
      for (std::size_t i = 0; i < rank.size() && i < 5; ++i) {
        const uint32_t s = rank[i].second;
        const lob::OrderBook* book = engine.book(s);
        const double share =
            rests[s] ? 100.0 * static_cast<double>(book->out_of_window_orders()) / static_cast<double>(rests[s]) : 0.0;
        std::printf("  %-38s events %6llu  rests %6llu  outside %6zu (%.1f%%)  window [%lld, +%zu)\n",
                    lob::nse::contract_name(contracts.contract(s)).c_str(),
                    static_cast<unsigned long long>(events_per[s]), static_cast<unsigned long long>(rests[s]),
                    book->out_of_window_orders(), share, static_cast<long long>(book->window_base()),
                    book->window_ticks());
      }
    };
    std::vector<std::pair<uint64_t, uint32_t>> by_events, by_out;
    for (const uint32_t s : engine.symbols()) {
      by_events.emplace_back(events_per[s], s);
      by_out.emplace_back(engine.book(s)->out_of_window_orders(), s);
    }
    print("top contracts by events: rests, outside window, window base and ticks", by_events);
    print("top contracts by orders outside their window (events, rests, outside, window)", by_out);
  }
  return 0;
}
