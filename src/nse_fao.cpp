#include "lob/nse_fao.hpp"

#include <chrono>
#include <cstdio>
#include <string>
#include <utility>

namespace lob::nse {

namespace {

// A field by its 1-based inclusive positions, as the spec numbers them.
std::string_view field(std::string_view line, std::size_t first, std::size_t last) {
  return line.substr(first - 1, last - first + 1);
}

std::string fail(uint64_t line_number, const std::string& what) {
  return "line " + std::to_string(line_number) + ": " + what;
}

std::string quoted(std::string_view s) { return "'" + std::string(s) + "'"; }

// All characters must be digits; the fields are at most 17 digits, so uint64 cannot overflow.
template <typename T>
bool digits(std::string_view s, T& out) {
  uint64_t value = 0;
  for (const char c : s) {
    if (c < '0' || c > '9') return false;
    value = value * 10 + static_cast<uint64_t>(c - '0');
  }
  out = static_cast<T>(value);
  return true;
}

// Removes the left padding: leading 'b' characters. Real symbols are upper case.
std::string_view unpad(std::string_view s) {
  const std::size_t first = s.find_first_not_of('b');
  return first == std::string_view::npos ? std::string_view{} : s.substr(first);
}

bool yes_no(char c, bool& out) {
  if (c != 'Y' && c != 'N') return false;
  out = c == 'Y';
  return true;
}

bool valid_expiry(std::string_view s) {
  static constexpr std::string_view kMonths[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                                 "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
  uint32_t day = 0;
  uint32_t year = 0;
  if (s.size() != 9 || !digits(s.substr(0, 2), day) || !digits(s.substr(5, 4), year)) return false;
  if (day < 1 || day > 31) return false;
  for (const auto month : kMonths) {
    if (s.substr(2, 3) == month) return true;
  }
  return false;
}

bool valid_symbol(std::string_view s) {
  if (s.empty()) return false;
  for (const char c : s) {
    const bool ok = (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '&' || c == '-' || c == '_';
    if (!ok) return false;
  }
  return true;
}

// The common prefix and the contract fields. `at` is the position of the symbol field; the
// record indicator and segment are at 1-6 in both record types.
bool parse_common(std::string_view line, uint64_t n, std::string& record_indicator, std::string& segment,
                  std::size_t at, Contract& c, std::string& error) {
  const std::string_view rec = field(line, 1, 2);
  if (rec != "RM" && rec != "PO") {
    error = fail(n, "record indicator must be RM or PO, got " + quoted(rec));
    return false;
  }
  record_indicator = std::string(rec);
  const std::string_view seg = field(line, 3, 6);
  if (seg != "FAOb") {
    error = fail(n, "segment must be FAOb, got " + quoted(seg));
    return false;
  }
  segment = "FAO";

  const std::string_view symbol = unpad(field(line, at, at + 9));
  if (!valid_symbol(symbol)) {
    error = fail(n, "bad symbol " + quoted(field(line, at, at + 9)));
    return false;
  }
  c.symbol = std::string(symbol);

  const std::string_view inst = field(line, at + 10, at + 15);
  if (inst == "FUTIDX") c.instrument = Instrument::FutIdx;
  else if (inst == "OPTIDX") c.instrument = Instrument::OptIdx;
  else if (inst == "FUTSTK") c.instrument = Instrument::FutStk;
  else if (inst == "OPTSTK") c.instrument = Instrument::OptStk;
  else {
    error = fail(n, "instrument must be FUTIDX, OPTIDX, FUTSTK or OPTSTK, got " + quoted(inst));
    return false;
  }

  const std::string_view expiry = field(line, at + 16, at + 24);
  if (!valid_expiry(expiry)) {
    error = fail(n, "expiry must look like 25Apr2024, got " + quoted(expiry));
    return false;
  }
  c.expiry = std::string(expiry);

  if (!digits(field(line, at + 25, at + 32), c.strike)) {
    error = fail(n, "strike price is not all digits: " + quoted(field(line, at + 25, at + 32)));
    return false;
  }
  const std::string_view opt = field(line, at + 33, at + 34);
  if (opt != "CE" && opt != "PE" && opt != "CA" && opt != "PA" && opt != "FF") {
    error = fail(n, "option type must be CE, PE, CA, PA or FF, got " + quoted(opt));
    return false;
  }
  c.option_type = std::string(opt);
  const bool future = c.instrument == Instrument::FutIdx || c.instrument == Instrument::FutStk;
  if (future != (opt == "FF")) {
    error = fail(n, "option type " + quoted(opt) + " does not match instrument " + quoted(inst));
    return false;
  }
  return true;
}

std::string_view without_cr(std::string_view line) {
  if (!line.empty() && line.back() == '\r') line.remove_suffix(1);
  return line;
}

}  // namespace

bool parse_order(std::string_view line, uint64_t n, OrderRecord& out, std::string& error) {
  line = without_cr(line);
  if (line.size() != kOrderRecordLength) {
    error = fail(n, "order record must be " + std::to_string(kOrderRecordLength) + " bytes, got " +
                        std::to_string(line.size()));
    return false;
  }
  OrderRecord r;
  if (!parse_common(line, n, r.record_indicator, r.segment, 39, r.contract, error)) return false;

  struct Number {
    const char* name;
    std::size_t first, last;
  };
  const auto number = [&](const Number& f, auto& value) {
    if (digits(field(line, f.first, f.last), value)) return true;
    error = fail(n, std::string(f.name) + " is not all digits: " + quoted(field(line, f.first, f.last)));
    return false;
  };
  if (!number({"order number", 7, 22}, r.order_number) || !number({"time", 23, 36}, r.time) ||
      !number({"volume disclosed", 74, 81}, r.volume_disclosed) ||
      !number({"volume original", 82, 89}, r.volume_original) ||
      !number({"limit price", 90, 97}, r.limit_price) || !number({"trigger price", 98, 105}, r.trigger_price)) {
    return false;
  }

  const char side = line[36];
  if (side != 'B' && side != 'S') {
    error = fail(n, "buy/sell must be B or S, got " + quoted(field(line, 37, 37)));
    return false;
  }
  r.side = side == 'B' ? Side::Buy : Side::Sell;

  switch (line[37]) {
    case '1': r.activity = Activity::Entry; break;
    case '3': r.activity = Activity::Cancel; break;
    case '4': r.activity = Activity::Modify; break;
    default:
      error = fail(n, "activity must be 1, 3 or 4, got " + quoted(field(line, 38, 38)));
      return false;
  }

  if (!yes_no(line[105], r.market) || !yes_no(line[106], r.stop_loss) || !yes_no(line[107], r.ioc)) {
    error = fail(n, "market, stop-loss and IOC flags must be Y or N, got " + quoted(field(line, 106, 108)));
    return false;
  }
  const char spread = line[108];
  if (spread != '*' && spread != 'S' && spread != '2' && spread != '3') {
    error = fail(n, "spread/combination type must be *, S, 2 or 3, got " + quoted(field(line, 109, 109)));
    return false;
  }
  r.spread_type = spread;
  r.algo = line[109];
  r.client = line[110];
  r.limit_price_indicator = line[111];
  out = std::move(r);
  return true;
}

bool parse_trade(std::string_view line, uint64_t n, TradeRecord& out, std::string& error) {
  line = without_cr(line);
  if (line.size() != kTradeRecordLength) {
    error = fail(n, "trade record must be " + std::to_string(kTradeRecordLength) + " bytes, got " +
                        std::to_string(line.size()));
    return false;
  }
  TradeRecord r;
  if (!parse_common(line, n, r.record_indicator, r.segment, 38, r.contract, error)) return false;

  struct Number {
    const char* name;
    std::size_t first, last;
  };
  const auto number = [&](const Number& f, auto& value) {
    if (digits(field(line, f.first, f.last), value)) return true;
    error = fail(n, std::string(f.name) + " is not all digits: " + quoted(field(line, f.first, f.last)));
    return false;
  };
  if (!number({"trade number", 7, 23}, r.trade_number) || !number({"time", 24, 37}, r.time) ||
      !number({"trade price", 73, 80}, r.price) || !number({"trade quantity", 81, 88}, r.quantity) ||
      !number({"buy order number", 89, 104}, r.buy_order_number) ||
      !number({"sell order number", 107, 122}, r.sell_order_number)) {
    return false;
  }
  r.buy_algo = line[104];
  r.buy_client = line[105];
  r.sell_algo = line[122];
  r.sell_client = line[123];
  out = std::move(r);
  return true;
}

const char* instrument_name(Instrument instrument) {
  switch (instrument) {
    case Instrument::FutIdx: return "FUTIDX";
    case Instrument::OptIdx: return "OPTIDX";
    case Instrument::FutStk: return "FUTSTK";
    case Instrument::OptStk: return "OPTSTK";
  }
  return "?";
}

std::string contract_name(const Contract& c) {
  std::string name = c.symbol + " " + instrument_name(c.instrument) + " " + c.expiry;
  if (c.option_type != "FF") {
    char strike[32];
    std::snprintf(strike, sizeof strike, " %lld.%02lld ", static_cast<long long>(c.strike / 100),
                  static_cast<long long>(c.strike % 100));
    name += strike + c.option_type;
  }
  return name;
}

std::string format_time(uint64_t jiffies) {
  using namespace std::chrono;
  const uint64_t seconds = jiffies / kJiffiesPerSecond;
  const uint64_t micros = (jiffies % kJiffiesPerSecond) * 1000000 / kJiffiesPerSecond;
  const sys_days day = sys_days{year{1980} / January / 1} + days{static_cast<int64_t>(seconds / 86400)};
  const year_month_day ymd{day};
  const uint64_t s = seconds % 86400;
  char buf[64];
  std::snprintf(buf, sizeof buf, "%04d-%02u-%02u %02llu:%02llu:%02llu.%06llu", static_cast<int>(ymd.year()),
                static_cast<unsigned>(ymd.month()), static_cast<unsigned>(ymd.day()),
                static_cast<unsigned long long>(s / 3600), static_cast<unsigned long long>(s / 60 % 60),
                static_cast<unsigned long long>(s % 60), static_cast<unsigned long long>(micros));
  return buf;
}

uint32_t ContractTable::id_of(const Contract& contract) {
  const auto [it, inserted] = ids_.try_emplace(contract, static_cast<uint32_t>(contracts_.size() + 1));
  if (inserted) contracts_.push_back(contract);
  return it->second;
}

}  // namespace lob::nse
