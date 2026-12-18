// nse_convert: convert an NSE F&O order file (FULL format, see lob/nse_fao.hpp) into the lob_replay
// event format.
//
//   nse_convert ORDERS_TXT OUTPUT [--contracts PATH]
//
// Entry -> LIMIT (MARKET if the market flag is Y), modify -> MODIFY, cancel -> CANCEL. The event
// id is the NSE order number and the symbol is the contract's id from ContractTable. A side file
// (OUTPUT.contracts unless --contracts is given) maps each id to its contract name.
//
// Records the engine cannot represent are skipped and counted by reason, never dropped silently:
// pre-open records, spread and combination orders, stop-loss orders, IOC orders, and every later
// record of an order that was skipped. A record that is not an entry for an order the file has
// not entered yet, an entry whose order number is already used by another contract, and a record
// after the order's cancel are also skipped and counted.
//
// Known gap: NSE's modify carries the order's new TOTAL quantity, including what has already
// traded (see the note in nse_fao.hpp), while lob_replay's MODIFY takes the new remaining
// quantity. The converter does not run the matching, so it cannot subtract fills; it writes the
// NSE quantity as is, which overstates the remaining quantity of a partly filled order.
//
// Prices are written in paise, one tick per paisa.
//
// Exit status: 0 success, 2 bad usage or a malformed input line, 3 a file could not be opened or
// written.
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <map>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

#include "lob/nse_fao.hpp"

namespace {

using lob::nse::Activity;
using lob::nse::OrderRecord;

// Why a record was skipped. The order of this list is the order of the summary.
enum Reason : int {
  kPreOpen,
  kSpread,
  kStopLoss,
  kIoc,
  kOfSkippedOrder,
  kUnknownOrder,
  kOrderNumberInUse,
  kAfterCancel,
  kReasonCount
};

const char* reason_text(int reason) {
  switch (reason) {
    case kPreOpen: return "pre-open record";
    case kSpread: return "spread or combination order";
    case kStopLoss: return "stop-loss order";
    case kIoc: return "IOC order";
    case kOfSkippedOrder: return "modify or cancel of a skipped order";
    case kUnknownOrder: return "modify or cancel of an order with no entry in the file";
    case kOrderNumberInUse: return "entry whose order number another contract already uses";
    case kAfterCancel: return "record after the order's cancel";
  }
  return "?";
}

// The first reason the engine cannot represent this record, or kReasonCount if it can.
int unsupported(const OrderRecord& r) {
  if (r.record_indicator == "PO") return kPreOpen;
  if (r.spread_type != '*') return kSpread;
  if (r.stop_loss) return kStopLoss;
  if (r.ioc) return kIoc;
  return kReasonCount;
}

struct OrderState {
  bool skipped = false;
  bool cancelled = false;
};

const char* side_text(lob::Side s) { return s == lob::Side::Buy ? "BUY" : "SELL"; }

}  // namespace

int main(int argc, char** argv) {
  std::string input, output, contracts_path;
  for (int i = 1; i < argc; ++i) {
    const std::string_view arg = argv[i];
    if (arg == "--contracts" && i + 1 < argc) {
      contracts_path = argv[++i];
    } else if (arg == "--help" || arg == "-h" || arg.starts_with("-")) {
      std::fprintf(stderr, "usage: %s ORDERS_TXT OUTPUT [--contracts PATH]\n", argv[0]);
      return arg.starts_with("--h") || arg == "-h" ? 0 : 2;
    } else if (input.empty()) {
      input = arg;
    } else if (output.empty()) {
      output = arg;
    } else {
      std::fprintf(stderr, "error: unexpected argument '%s'\n", argv[i]);
      return 2;
    }
  }
  if (input.empty() || output.empty()) {
    std::fprintf(stderr, "usage: %s ORDERS_TXT OUTPUT [--contracts PATH]\n", argv[0]);
    return 2;
  }
  if (contracts_path.empty()) contracts_path = output + ".contracts";

  std::ifstream in(input, std::ios::binary);
  if (!in) {
    std::fprintf(stderr, "error: cannot open %s\n", input.c_str());
    return 3;
  }
  std::ofstream out(output, std::ios::binary);
  if (!out) {
    std::fprintf(stderr, "error: cannot write %s\n", output.c_str());
    return 3;
  }
  out << "# converted by nse_convert from an NSE F&O order file; prices in paise, symbols in "
      << contracts_path << "\n";

  lob::nse::ContractTable contracts;
  // State per (order number, contract): combination orders reuse one order number across legs.
  std::map<std::pair<uint64_t, uint32_t>, OrderState> orders;
  std::unordered_map<uint64_t, uint32_t> number_owner;  // order number -> contract of its written entry
  std::unordered_map<uint32_t, uint64_t> events_per_contract;
  uint64_t skipped[kReasonCount] = {};
  uint64_t records = 0, limits = 0, markets = 0, modifies = 0, cancels = 0;
  uint64_t first_time = 0, last_time = 0;

  std::string line, error;
  OrderRecord r;
  char buf[160];
  while (std::getline(in, line)) {
    ++records;
    if (!lob::nse::parse_order(line, records, r, error)) {
      std::fprintf(stderr, "error: %s: %s\n", input.c_str(), error.c_str());
      return 2;
    }
    if (records == 1) first_time = r.time;
    first_time = std::min(first_time, r.time);
    last_time = std::max(last_time, r.time);

    const uint32_t symbol = contracts.id_of(r.contract);
    const auto key = std::make_pair(r.order_number, symbol);
    const auto it = orders.find(key);
    const int why = unsupported(r);
    int len = 0;

    if (r.activity == Activity::Entry) {
      if (it != orders.end()) {
        // A second entry for the same order: count it with the order's state.
        ++skipped[it->second.skipped ? kOfSkippedOrder : kOrderNumberInUse];
        continue;
      }
      OrderState& state = orders[key];
      if (why != kReasonCount) {
        state.skipped = true;
        ++skipped[why];
        continue;
      }
      const auto [owner, fresh] = number_owner.try_emplace(r.order_number, symbol);
      if (!fresh && owner->second != symbol) {
        state.skipped = true;
        ++skipped[kOrderNumberInUse];
        continue;
      }
      if (r.market) {
        len = std::snprintf(buf, sizeof buf, "MARKET,%llu,%u,%s,%u\n",
                            static_cast<unsigned long long>(r.order_number), symbol, side_text(r.side),
                            r.volume_original);
        ++markets;
      } else {
        len = std::snprintf(buf, sizeof buf, "LIMIT,%llu,%u,%s,%lld,%u\n",
                            static_cast<unsigned long long>(r.order_number), symbol, side_text(r.side),
                            static_cast<long long>(r.limit_price), r.volume_original);
        ++limits;
      }
    } else {
      if (it == orders.end()) {
        ++skipped[kUnknownOrder];
        continue;
      }
      OrderState& state = it->second;
      if (state.skipped) {
        ++skipped[kOfSkippedOrder];
        continue;
      }
      if (state.cancelled) {
        ++skipped[kAfterCancel];
        continue;
      }
      if (r.activity == Activity::Cancel) {
        state.cancelled = true;
        len = std::snprintf(buf, sizeof buf, "CANCEL,%llu\n", static_cast<unsigned long long>(r.order_number));
        ++cancels;
      } else if (why != kReasonCount) {
        // A modify that turns a plain order into one the engine cannot represent: take the order
        // out of the book and skip the rest of it, so the book never holds a stale order.
        state.skipped = true;
        ++skipped[why];
        len = std::snprintf(buf, sizeof buf, "CANCEL,%llu\n", static_cast<unsigned long long>(r.order_number));
        ++cancels;
      } else {
        len = std::snprintf(buf, sizeof buf, "MODIFY,%llu,%lld,%u\n", static_cast<unsigned long long>(r.order_number),
                            static_cast<long long>(r.limit_price), r.volume_original);
        ++modifies;
      }
    }
    out.write(buf, len);
    ++events_per_contract[symbol];
  }
  if (in.bad()) {
    std::fprintf(stderr, "error: reading %s failed\n", input.c_str());
    return 3;
  }

  std::ofstream side(contracts_path, std::ios::binary);
  side << "# symbol id,contract\n";
  for (uint32_t id = 1; id <= contracts.size(); ++id) {
    side << id << "," << lob::nse::contract_name(contracts.contract(id)) << "\n";
  }
  out.flush();
  side.flush();
  if (!out || !side) {
    std::fprintf(stderr, "error: writing %s or %s failed\n", output.c_str(), contracts_path.c_str());
    return 3;
  }

  const uint64_t events = limits + markets + modifies + cancels;
  uint64_t skipped_total = 0;
  for (const uint64_t n : skipped) skipped_total += n;
  std::printf("records read      %llu\n", static_cast<unsigned long long>(records));
  std::printf("events written    %llu (LIMIT %llu, MARKET %llu, MODIFY %llu, CANCEL %llu)\n",
              static_cast<unsigned long long>(events), static_cast<unsigned long long>(limits),
              static_cast<unsigned long long>(markets), static_cast<unsigned long long>(modifies),
              static_cast<unsigned long long>(cancels));
  std::printf("records skipped   %llu\n", static_cast<unsigned long long>(skipped_total));
  for (int i = 0; i < kReasonCount; ++i) {
    std::printf("  %-56s %llu\n", reason_text(i), static_cast<unsigned long long>(skipped[i]));
  }
  std::printf("contracts         %zu seen, %zu with written events\n", contracts.size(), events_per_contract.size());
  if (records > 0) {
    std::printf("time span (IST)   %s to %s\n", lob::nse::format_time(first_time).c_str(),
                lob::nse::format_time(last_time).c_str());
  }
  std::vector<std::pair<uint64_t, uint32_t>> top;
  for (const auto& [symbol, n] : events_per_contract) top.emplace_back(n, symbol);
  std::sort(top.begin(), top.end(), [](const auto& a, const auto& b) {
    return a.first != b.first ? a.first > b.first : a.second < b.second;
  });
  std::printf("top contracts by events written:\n");
  for (std::size_t i = 0; i < top.size() && i < 10; ++i) {
    std::printf("  %4u  %-40s %llu\n", top[i].second, lob::nse::contract_name(contracts.contract(top[i].second)).c_str(),
                static_cast<unsigned long long>(top[i].first));
  }
  std::printf("wrote %s and %s\n", output.c_str(), contracts_path.c_str());
  return 0;
}
