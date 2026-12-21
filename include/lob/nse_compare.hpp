#pragma once

// Compares the engine's trades with NSE's real trades over the time window of an NSE F&O order
// file. Shared by the nse_compare tool, which prints the report, and the WebAssembly bindings,
// which hand the same results to the demo site. Measures only; it changes nothing.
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
// Use: read_orders, then replay, then read_trades, then analyse, in that order.

#include <array>
#include <cstdint>
#include <cstdio>
#include <istream>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <tuple>
#include <unordered_map>
#include <utility>
#include <vector>

#include "lob/matching_engine.hpp"
#include "lob/nse_events.hpp"
#include "lob/nse_fao.hpp"

namespace lob::nse {

class Comparison {
 public:
  using OrderKey = std::pair<uint64_t, uint32_t>;            // order number, contract id
  using PairKey = std::tuple<uint32_t, uint64_t, uint64_t>;  // contract id, buy order, sell order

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
    std::vector<replay::EventKind> events;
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
    int64_t price = 0;  // paise
    uint32_t qty = 0;
  };

  struct ContractStats {
    uint64_t nse = 0, exact = 0, different = 0, missed = 0, engine_only = 0;
  };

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
  static const char* missed_text(int cause);

  enum OnlyCause : int {
    kOnlyOtherTime,
    kOnlyMakerTakenBySkipped,
    kOnlyUsedUp,
    kOnlyTakerTradedElsewhere,
    kOnlyLaterChange,
    kOnlyUnexplained,
    kOnlyCount
  };
  static const char* only_text(int cause);

  enum class Status { Ok, BadLine, NoRealOrders };

  // Step 1: every order record. BadLine sets `error` to "line N: <what is wrong>".
  Status read_orders(std::istream& in, std::string& error);
  const ContractTable& contracts() const { return converter_.contracts(); }
  // Step 2: the window's events through the engine.
  void replay();
  // Step 3: NSE's trades. BadLine sets `error` as read_orders does.
  Status read_trades(std::istream& in, std::string& error);
  // Step 4: match, then causes.
  void analyse();
  // The text report nse_compare prints, with up to `examples` worked examples per cause.
  void print_report(std::FILE* out, std::size_t examples) const;

  // Results, valid after analyse().
  uint64_t window_lo() const { return *window_lo_; }
  uint64_t window_hi() const { return *window_hi_; }
  std::size_t events_applied() const { return pending_.size(); }
  const std::vector<NseTrade>& nse_trades() const { return all_nse_; }        // all of them
  const std::vector<std::size_t>& window_nse() const { return window_nse_; }  // into nse_trades()
  const std::vector<EngineTrade>& engine_trades() const { return engine_trades_; }
  // Pairs are (index into nse_trades(), index into engine_trades()).
  const std::vector<std::pair<std::size_t, std::size_t>>& exact() const { return exact_; }
  const std::vector<std::pair<std::size_t, std::size_t>>& different() const { return different_; }
  const std::vector<std::size_t>& missed() const { return missed_; }            // into nse_trades()
  const std::vector<std::size_t>& engine_only() const { return engine_only_; }  // into engine_trades()
  const std::map<uint32_t, ContractStats>& by_contract() const { return by_contract_; }
  const std::array<std::vector<std::size_t>, kMissCount>& missed_by() const { return missed_by_; }
  const std::array<uint64_t, kMissCount>& missed_any() const { return missed_any_; }
  const std::array<std::vector<std::size_t>, kOnlyCount>& only_by() const { return only_by_; }
  const std::array<uint64_t, kOnlyCount>& only_any() const { return only_any_; }
  const std::array<uint64_t, kSkipReasonCount + 1>& maker_hit_by() const { return maker_hit_by_; }
  // The engine as the window left it (prices in 5-paise ticks).
  const MatchingEngine& engine() const { return *engine_; }

 private:
  struct Pending {
    replay::Event event;
    OrderKey key;
    std::size_t index;  // into history_[key]
  };

  const std::vector<Rec>* hist(uint64_t order, uint32_t symbol) const;
  std::optional<SkipReason> entry_skip(uint64_t order, uint32_t symbol) const;
  uint64_t nse_filled(uint64_t order, uint32_t symbol, uint64_t time, std::optional<uint64_t> before) const;
  bool modified_by(uint64_t order, uint32_t symbol, uint64_t time) const;
  bool nse_used_up(uint64_t order, uint32_t symbol, uint64_t time) const;

  EventConverter converter_;
  std::map<OrderKey, std::vector<Rec>> history_;
  std::vector<Pending> pending_;
  std::optional<uint64_t> window_lo_, window_hi_;

  std::unique_ptr<MatchingEngine> engine_;
  std::vector<EngineTrade> engine_trades_;

  std::vector<NseTrade> all_nse_;
  std::vector<std::size_t> window_nse_;
  std::map<OrderKey, std::vector<std::size_t>> nse_fills_;  // order -> its NSE trades, in file order
  std::map<PairKey, std::vector<std::size_t>> nse_pairs_all_;

  std::vector<std::size_t> missed_, engine_only_;
  std::vector<std::pair<std::size_t, std::size_t>> exact_, different_;
  std::map<uint32_t, ContractStats> by_contract_;
  std::unordered_map<uint64_t, std::vector<std::size_t>> engine_of_;  // order -> engine trades
  std::array<std::vector<std::size_t>, kMissCount> missed_by_;
  std::array<uint64_t, kMissCount> missed_any_{};
  std::array<std::vector<std::size_t>, kOnlyCount> only_by_;
  std::array<uint64_t, kOnlyCount> only_any_{};
  std::array<uint64_t, kSkipReasonCount + 1> maker_hit_by_{};  // by the skipped order's reason
};

}  // namespace lob::nse
