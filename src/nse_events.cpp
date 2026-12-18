#include "lob/nse_events.hpp"

namespace lob::nse {

const char* skip_reason_text(SkipReason reason) {
  switch (reason) {
    case SkipReason::PreOpen: return "pre-open record";
    case SkipReason::Spread: return "spread or combination order";
    case SkipReason::StopLoss: return "stop-loss order";
    case SkipReason::Ioc: return "IOC order";
    case SkipReason::OfSkippedOrder: return "modify or cancel of a skipped order";
    case SkipReason::UnknownOrder: return "modify or cancel of an order with no entry in the file";
    case SkipReason::OrderNumberInUse: return "entry whose order number another contract already uses";
    case SkipReason::AfterCancel: return "record after the order's cancel";
  }
  return "?";
}

std::optional<SkipReason> unsupported(const OrderRecord& r) {
  if (r.record_indicator == "PO") return SkipReason::PreOpen;
  if (r.spread_type != '*') return SkipReason::Spread;
  if (r.stop_loss) return SkipReason::StopLoss;
  if (r.ioc) return SkipReason::Ioc;
  return std::nullopt;
}

EventConverter::Result EventConverter::convert(const OrderRecord& r) {
  Result result;
  result.symbol = contracts_.id_of(r.contract);
  const auto key = std::make_pair(r.order_number, result.symbol);
  const auto it = orders_.find(key);
  const std::optional<SkipReason> why = unsupported(r);

  replay::Event e;
  e.id = r.order_number;
  e.symbol = result.symbol;
  e.side = r.side;

  if (r.activity == Activity::Entry) {
    if (it != orders_.end()) {
      // A second entry for the same order: count it with the order's state.
      result.skipped = it->second.skipped ? SkipReason::OfSkippedOrder : SkipReason::OrderNumberInUse;
      return result;
    }
    OrderState& state = orders_[key];
    if (why) {
      state.skipped = true;
      result.skipped = why;
      return result;
    }
    const auto [owner, fresh] = number_owner_.try_emplace(r.order_number, result.symbol);
    if (!fresh && owner->second != result.symbol) {
      state.skipped = true;
      result.skipped = SkipReason::OrderNumberInUse;
      return result;
    }
    e.kind = r.market ? replay::EventKind::Market : replay::EventKind::Limit;
    e.price = r.market ? 0 : r.limit_price;
    e.qty = r.volume_original;
    result.event = e;
    return result;
  }

  if (it == orders_.end()) {
    result.skipped = SkipReason::UnknownOrder;
    return result;
  }
  OrderState& state = it->second;
  if (state.skipped) {
    result.skipped = SkipReason::OfSkippedOrder;
    return result;
  }
  if (state.cancelled) {
    result.skipped = SkipReason::AfterCancel;
    return result;
  }
  if (r.activity == Activity::Cancel) {
    state.cancelled = true;
    e.kind = replay::EventKind::Cancel;
  } else if (why) {
    state.skipped = true;
    result.skipped = why;
    e.kind = replay::EventKind::Cancel;
  } else {
    e.kind = replay::EventKind::Modify;
    e.price = r.limit_price;
    e.qty = r.volume_original;
  }
  result.event = e;
  return result;
}

}  // namespace lob::nse
