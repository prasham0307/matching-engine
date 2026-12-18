// nse_convert: convert an NSE F&O order file (FULL format, see lob/nse_fao.hpp) into the lob_replay
// event format.
//
//   nse_convert ORDERS_TXT OUTPUT [--contracts PATH]
//
// Entry -> LIMIT (MARKET if the market flag is Y), modify -> MODIFY, cancel -> CANCEL. The event
// id is the NSE order number and the symbol is the contract's id from ContractTable. A side file
// (OUTPUT.contracts unless --contracts is given) maps each id to its contract name.
//
// Records the engine cannot represent are skipped and counted by reason, never dropped silently.
// The rules are in lob/nse_events.hpp.
//
// MODIFY quantities are written as NSE gives them: an NSE modify sets the order's new open
// (remaining) quantity, which is what lob_replay's MODIFY takes (inference (b) in nse_fao.hpp,
// decided by orders ...24812 and ...19185 in NSE's sample).
//
// Prices are written in ticks of 5 paise (multiply by 5 for paise; see lob/nse_events.hpp), and so
// are the prices in lob_replay's trade log for this file. Replay it with --centre-windows: NSE
// prices are far from tick 0, where the default window starts.
//
// Exit status: 0 success, 2 bad usage or a malformed input line, 3 a file could not be opened or
// written.
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "lob/nse_events.hpp"
#include "lob/nse_fao.hpp"

namespace {

using lob::replay::EventKind;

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
  out << "# converted by nse_convert from an NSE F&O order file; prices in 5-paise ticks, symbols in "
      << contracts_path << "\n";

  lob::nse::EventConverter converter;
  std::unordered_map<uint32_t, uint64_t> events_per_contract;
  uint64_t skipped[lob::nse::kSkipReasonCount] = {};
  uint64_t records = 0, limits = 0, markets = 0, modifies = 0, cancels = 0;
  uint64_t first_time = 0, last_time = 0;

  std::string line, error;
  lob::nse::OrderRecord r;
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

    const lob::nse::EventConverter::Result result = converter.convert(r);
    if (result.skipped) ++skipped[static_cast<int>(*result.skipped)];
    for (const lob::replay::Event& e : result.events) {
    const auto id = static_cast<unsigned long long>(e.id);
    int len = 0;
    switch (e.kind) {
      case EventKind::Limit:
        len = std::snprintf(buf, sizeof buf, "LIMIT,%llu,%u,%s,%lld,%u\n", id, e.symbol, side_text(e.side),
                            static_cast<long long>(e.price), e.qty);
        ++limits;
        break;
      case EventKind::Market:
        len = std::snprintf(buf, sizeof buf, "MARKET,%llu,%u,%s,%u\n", id, e.symbol, side_text(e.side), e.qty);
        ++markets;
        break;
      case EventKind::Modify:
        len = std::snprintf(buf, sizeof buf, "MODIFY,%llu,%lld,%u\n", id, static_cast<long long>(e.price), e.qty);
        ++modifies;
        break;
      case EventKind::Cancel:
        len = std::snprintf(buf, sizeof buf, "CANCEL,%llu\n", id);
        ++cancels;
        break;
    }
    out.write(buf, len);
    ++events_per_contract[result.symbol];
    }
  }
  if (in.bad()) {
    std::fprintf(stderr, "error: reading %s failed\n", input.c_str());
    return 3;
  }

  const lob::nse::ContractTable& contracts = converter.contracts();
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
  for (int i = 0; i < lob::nse::kSkipReasonCount; ++i) {
    std::printf("  %-56s %llu\n", lob::nse::skip_reason_text(static_cast<lob::nse::SkipReason>(i)),
                static_cast<unsigned long long>(skipped[i]));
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
