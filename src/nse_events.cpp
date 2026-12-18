#include "lob/nse_events.hpp"

namespace lob::nse {

const char* skip_reason_text(SkipReason reason) {
  switch (reason) {
    case SkipReason::PreOpen: return "pre-open record";
    case SkipReason::Spread: return "spread or combination order";
    case SkipReason::StopLoss: return "stop-loss order";
    case SkipReason::OfSkippedOrder: return "modify or cancel of a skipped order";
    case SkipReason::OfIocOrder: return "modify or cancel of an IOC order";
    case SkipReason::UnknownOrder: return "modify or cancel of an order with no entry in the file";
    case SkipReason::OrderNumberInUse: return "entry whose order number another contract already uses";
    case SkipReason::AfterCancel: return "record after the order's cancel";
    case SkipReason::OffTick: return "price not a multiple of the 5-paise tick";
  }
  return "?";
}

std::optional<SkipReason> unsupported(const OrderRecord& r) {
  if (r.record_indicator == "PO") return SkipReason::PreOpen;
  if (r.spread_type != '*') return SkipReason::Spread;
  if (r.stop_loss) return SkipReason::StopLoss;
  if (r.limit_price % kTickPaise != 0) return SkipReason::OffTick;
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
  replay::Event cancel = e;
  cancel.kind = replay::EventKind::Cancel;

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
    e.price = r.market ? 0 : r.limit_price / kTickPaise;
    e.qty = r.volume_original;
    result.events.push_back(e);
    if (r.ioc) {
      state.ioc = true;
      if (!r.market) result.events.push_back(cancel);  // see the note on IOC in the header
    }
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
  if (state.ioc) {
    result.skipped = SkipReason::OfIocOrder;
    return result;
  }
  if (state.cancelled) {
    result.skipped = SkipReason::AfterCancel;
    return result;
  }
  if (r.activity == Activity::Cancel) {
    state.cancelled = true;
    result.events.push_back(cancel);
  } else if (why) {
    state.skipped = true;
    result.skipped = why;
    result.events.push_back(cancel);
  } else {
    e.kind = replay::EventKind::Modify;
    e.price = r.limit_price / kTickPaise;
    e.qty = r.volume_original;
    result.events.push_back(e);
    if (r.ioc) {
      state.ioc = true;
      result.events.push_back(cancel);
    }
  }
  return result;
}

}  // namespace lob::nse
