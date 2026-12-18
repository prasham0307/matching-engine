#pragma once

// Turns NSE F&O order records (lob/nse_fao.hpp) into replay events, one record at a time. Shared
// by nse_convert, which writes the events as text, and nse_compare, which feeds them straight to
// a MatchingEngine.
//
// Entry -> Limit (Market if the market flag is Y), modify -> Modify, cancel -> Cancel. The event
// id is the NSE order number and the symbol is the contract's id from ContractTable.
//
// IOC orders become a Limit at their price followed at once by a Cancel of the same id (a market
// IOC is just a Market, which never rests anyway). That is exactly IOC here: matching is
// single-threaded and deterministic and the two events are applied back to back, so no other
// event can arrive between them. Whatever the Limit does not fill at once is removed by the
// Cancel. When the Limit fills completely, the Cancel finds nothing to cancel, which is harmless.
// A modify that sets the IOC flag on a resting order likewise becomes Modify plus Cancel.
// Later modifies or cancels of an IOC order target an order that no longer exists; they are
// skipped and counted. In NSE's sample every one of them (5,873) is a cancel with the IOC's own
// volume, at the IOC's own time or within 1 ms, one per IOC order: NSE's record of the unfilled
// rest being removed. The 734 IOC orders with no such cancel all traded. (Seen in the data, not
// stated in the spec.)
//
// Records the engine cannot represent are skipped with a reason: pre-open records, spread and
// combination orders, stop-loss orders, and every later record of an order that was skipped. A
// modify or cancel with no entry before it, an entry whose order number another contract already
// uses, and a record after the order's cancel are skipped too. A modify that turns a plain order
// into one the engine cannot represent gives a Cancel event AND a skip reason, so the book never
// keeps a stale order.
//
// Modify quantities: NSE's modify sets the order's new open (remaining) quantity (inference (b) in
// nse_fao.hpp, decided by orders ...24812 and ...19185 in NSE's sample), which is what a Modify
// event takes, so the NSE quantity is passed on as is. No correction for fills is needed.
//
// Prices: events carry prices in ticks of 5 paise (kTickPaise), the NSE price divided by 5. Every
// order and trade price in NSE's sample is a multiple of 5 paise (299,942 non-zero limit prices,
// 300,000 trade prices, no exception), and ticks put a book's prices 5 times closer together, so
// more of them fit its price window. A record whose price is not a multiple of 5 paise is skipped
// and counted. Multiply by kTickPaise to get paise back wherever prices are shown or compared with
// NSE's.

#include <cstdint>
#include <map>
#include <optional>
#include <unordered_map>
#include <utility>
#include <vector>

#include "lob/nse_fao.hpp"
#include "lob/replay.hpp"

namespace lob::nse {

// Why a record was skipped. The order of this list is the order of the summaries.
enum class SkipReason : uint8_t {
  PreOpen,
  Spread,
  StopLoss,
  OfSkippedOrder,
  OfIocOrder,
  UnknownOrder,
  OrderNumberInUse,
  AfterCancel,
  OffTick,
};
inline constexpr int kSkipReasonCount = 9;

// Paise per price tick in events (see Prices above).
inline constexpr int64_t kTickPaise = 5;

const char* skip_reason_text(SkipReason reason);

// The first reason the engine cannot represent this record on its own, or nothing.
std::optional<SkipReason> unsupported(const OrderRecord& record);

class EventConverter {
 public:
  struct Result {
    uint32_t symbol = 0;                  // the record's contract id
    std::vector<replay::Event> events;    // to apply in this order (empty, one, or IOC's two)
    std::optional<SkipReason> skipped;    // why the record was (also) skipped, if it was
  };

  Result convert(const OrderRecord& record);

  const ContractTable& contracts() const { return contracts_; }

 private:
  struct OrderState {
    bool skipped = false;
    bool cancelled = false;
    bool ioc = false;  // already removed by its immediate cancel
  };

  ContractTable contracts_;
  // State per (order number, contract): combination orders reuse one order number across legs.
  std::map<std::pair<uint64_t, uint32_t>, OrderState> orders_;
  std::unordered_map<uint64_t, uint32_t> number_owner_;  // order number -> contract of its event
};

}  // namespace lob::nse
