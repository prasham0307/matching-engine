#pragma once

// Parser for NSE F&O historical order and trade files, FULL version of the "Historical Data,
// Order and Trade Specification": fixed-width text, 112 bytes per order record and 124 bytes per
// trade record, no separators. Prices stay in integer paise; nothing here uses floating point.
//
// Field positions (1-based, inclusive):
//   Orders: record indicator 1-2, segment 3-6, order number 7-22, time 23-36, buy/sell 37,
//     activity 38, symbol 39-48, instrument 49-54, expiry 55-63, strike 64-71, option type 72-73,
//     volume disclosed 74-81, volume original 82-89, limit price 90-97, trigger price 98-105,
//     market flag 106, stop-loss flag 107, IOC flag 108, spread/combination type 109,
//     algo indicator 110, client flag 111, limit price indicator 112.
//   Trades: record indicator 1-2, segment 3-6, trade number 7-23, time 24-37, symbol 38-47,
//     instrument 48-53, expiry 54-62, strike 63-70, option type 71-72, trade price 73-80,
//     trade quantity 81-88, buy order number 89-104, buy algo 105, buy client 106,
//     sell order number 107-122, sell algo 123, sell client 124.
// Text fields are left-padded with the letter 'b' (for example "bbbbbbSBIN", segment "FAOb").
// These positions were checked against NSE's sample file (Sample_FOsegment.zip): all 300,000 order
// lines are 112 bytes and all 300,000 trade lines are 124 bytes, every numeric field is all digits,
// buy/sell is always B or S, and the first record of every (order number, contract) is an entry.
//
// INFERRED FROM THE SAMPLE DATA, NOT STATED IN THE SPEC. The spec leaves these open; the answers
// below come from looking at NSE's sample file and could be wrong for other files.
//
// (a) Quantities are in shares (units), not lots. For each of the 29 underlyings in the sample,
//     every order volume and every trade quantity is a multiple of one number, and that number is
//     the same for orders and trades and matches the exchange lot size of the time (SBIN 1500,
//     HDFCBANK 550, KOTAKBANK 400, SHREECEM 25, ONGC 3850, ...). If the fields were in lots, the
//     greatest common divisor would be 1 for most underlyings.
//
// (b) "Volume original" on a modify sets the order's new OPEN (remaining) quantity. It is not the
//     change, and it is not the new total including what has already been filled:
//     - 139,750 of 141,493 modifies change only the price and repeat the previous volume. If the
//       field were the change, these would carry 0.
//     - Deciding evidence: only two orders in the sample are modified after a partial fill and
//       then filled again, and both trade more after the modify than a total would allow.
//       Order ...24812 was filled 3,000, then modified with volume 7,500, then filled 7,500 more
//       (10,500 in all, above any volume it ever carried; a total would leave 4,500). Order
//       ...19185 was filled 1,500, then modified with volume 1,500, then filled 1,500 more (a
//       total would leave nothing).
//     - An earlier note here read it as the total, because 44 of the 45 records that follow a
//       partial fill repeat the volume from before the fill. That evidence cannot tell the two
//       readings apart: a trader who resends the same size on every modify produces exactly that
//       under either reading. Replaying modifies as totals in nse_compare also matched NSE's
//       trades slightly worse (1,209 exact matches instead of 1,213 of 1,384).
//     Every one of the 59,510 cancels repeats the previous record's volume, so a cancel's volume
//     carries no information.
//     So a modify's volume can be passed to MatchingEngine::modify as the new quantity as is.
//
// Also seen in the sample, for whoever reads the times: the time field counts 1/65536 s from
// 1980-01-01 00:00 in Indian Standard Time, not UTC. Read that way, every order on a real
// contract falls in 09:15:00 to 09:15:12 (the market open) and trades start at 09:15; read as UTC
// they would fall at 14:45 IST. format_time() uses IST.

#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "lob/types.hpp"

namespace lob::nse {

inline constexpr std::size_t kOrderRecordLength = 112;
inline constexpr std::size_t kTradeRecordLength = 124;
inline constexpr uint64_t kJiffiesPerSecond = 65536;

enum class Activity : uint8_t { Entry = 1, Cancel = 3, Modify = 4 };

enum class Instrument : uint8_t { FutIdx, OptIdx, FutStk, OptStk };

// One tradable contract. Two records refer to the same book exactly when their contracts are
// equal. Futures have strike 0 and option type "FF".
struct Contract {
  std::string symbol;       // padding removed, for example "SBIN"
  Instrument instrument = Instrument::FutStk;
  std::string expiry;       // as in the file, DDMmmYYYY, for example "25Apr2024"
  int64_t strike = 0;       // paise
  std::string option_type;  // "CE", "PE", "CA", "PA" or "FF"

  auto operator<=>(const Contract&) const = default;
  bool operator==(const Contract&) const = default;
};

struct OrderRecord {
  std::string record_indicator;  // "RM" (regular market) or "PO" (pre-open)
  std::string segment;           // padding removed: "FAO"
  uint64_t order_number = 0;
  uint64_t time = 0;             // jiffies, see format_time
  Side side = Side::Buy;
  Activity activity = Activity::Entry;
  Contract contract;
  uint32_t volume_disclosed = 0;
  uint32_t volume_original = 0;  // shares; on a modify, the new open quantity (see (b) above)
  int64_t limit_price = 0;       // paise
  int64_t trigger_price = 0;     // paise
  bool market = false;
  bool stop_loss = false;
  bool ioc = false;
  char spread_type = '*';        // '*' normal order, 'S' spread, '2' two-leg, '3' three-leg
  char algo = '0';               // stored as in the file, not checked
  char client = '0';             // stored as in the file, not checked
  char limit_price_indicator = 'Y';  // stored as in the file, not checked
};

struct TradeRecord {
  std::string record_indicator;
  std::string segment;
  uint64_t trade_number = 0;
  uint64_t time = 0;
  Contract contract;
  int64_t price = 0;       // paise
  uint32_t quantity = 0;   // shares
  uint64_t buy_order_number = 0;
  char buy_algo = '0';
  char buy_client = '0';
  uint64_t sell_order_number = 0;
  char sell_algo = '0';
  char sell_client = '0';
};

// Parse one line (a trailing '\r' is ignored). On failure they return false and set `error` to
// "line N: <what is wrong>", with N = line_number.
bool parse_order(std::string_view line, uint64_t line_number, OrderRecord& out, std::string& error);
bool parse_trade(std::string_view line, uint64_t line_number, TradeRecord& out, std::string& error);

const char* instrument_name(Instrument instrument);

// "SBIN FUTSTK 25Apr2024", or for options "HDFCBANK OPTSTK 25Apr2024 1500.00 CE".
std::string contract_name(const Contract& contract);

// "2024-04-10 09:15:00.123456" in IST (see the note at the top of this file).
std::string format_time(uint64_t jiffies);

// Gives each distinct contract a uint32 symbol id for MatchingEngine, starting at 1, in the order
// contracts are first seen.
class ContractTable {
 public:
  uint32_t id_of(const Contract& contract);
  // The id of a contract already in the table, without adding it.
  std::optional<uint32_t> find(const Contract& contract) const {
    const auto it = ids_.find(contract);
    return it == ids_.end() ? std::nullopt : std::optional<uint32_t>(it->second);
  }
  const Contract& contract(uint32_t id) const { return contracts_.at(id - 1); }
  std::size_t size() const { return contracts_.size(); }

 private:
  std::map<Contract, uint32_t> ids_;
  std::vector<Contract> contracts_;
};

}  // namespace lob::nse
