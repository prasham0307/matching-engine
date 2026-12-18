#include "lob/nse_fao.hpp"
#include "lob/nse_events.hpp"

#include <gtest/gtest.h>

#include <string>

// Hand-made records in the NSE F&O FULL format, with fake symbols. One string literal per field,
// in spec order, so each position can be checked by eye. No NSE data is used.

namespace {

using lob::Side;
using namespace lob::nse;

// A stock future entry: buy 150 shares at 123.45 rupees, all flags N, normal order.
const std::string kFutureEntry = std::string("RM") + "FAOb" + "2400000000000017" + "91567403859968" + "B" + "1" +
                                 "bbbFAKESYM" + "FUTSTK" + "25Apr2024" + "00000000" + "FF" + "00000000" +
                                 "00000150" + "00012345" + "00000000" + "N" + "N" + "N" + "*" + "0" + "2" + "Y";

// An index option modify on a pre-open record, every flag set: sell, CE strike 1500.50,
// disclosed 50 of 300, price 2.75, trigger 2.80, spread type S, algo 1, client 3, indicator N.
const std::string kOptionModify = std::string("PO") + "FAOb" + "2400000000000018" + "00000000065536" + "S" + "4" +
                                  "bbbFAKEIDX" + "OPTIDX" + "27Jun2024" + "00150050" + "CE" + "00000050" +
                                  "00000300" + "00000275" + "00000280" + "N" + "Y" + "Y" + "S" + "1" + "3" + "N";

// A stock option cancel of a market order, symbol with no padding at all.
const std::string kOptionCancel = std::string("RM") + "FAOb" + "2400000000000019" + "00000000000000" + "B" + "3" +
                                  "FAKESYMBOL" + "OPTSTK" + "30May2024" + "00009500" + "PE" + "00000000" +
                                  "00001000" + "00000000" + "00000000" + "Y" + "N" + "N" + "2" + "0" + "1" + "Y";

const std::string kTrade = std::string("RM") + "FAOb" + "20240410906000001" + "91567403859968" + "bbbFAKESYM" +
                           "FUTSTK" + "25Apr2024" + "00000000" + "FF" + "00012340" + "00000150" + "2400000000000017" +
                           "1" + "2" + "2400000000000020" + "0" + "3";

OrderRecord order(const std::string& line) {
  OrderRecord r;
  std::string error;
  EXPECT_TRUE(parse_order(line, 1, r, error)) << error;
  return r;
}

// The error for an order line, or "" if it parsed.
std::string order_error(const std::string& line, uint64_t line_number = 7) {
  OrderRecord r;
  std::string error;
  return parse_order(line, line_number, r, error) ? "" : error;
}

std::string trade_error(const std::string& line, uint64_t line_number = 7) {
  TradeRecord r;
  std::string error;
  return parse_trade(line, line_number, r, error) ? "" : error;
}

std::string with(std::string line, std::size_t position, std::string_view text) {
  return line.replace(position - 1, text.size(), text);
}

TEST(NseFao, FixturesHaveSpecLengths) {
  EXPECT_EQ(kFutureEntry.size(), kOrderRecordLength);
  EXPECT_EQ(kOptionModify.size(), kOrderRecordLength);
  EXPECT_EQ(kOptionCancel.size(), kOrderRecordLength);
  EXPECT_EQ(kTrade.size(), kTradeRecordLength);
}

TEST(NseFao, FutureEntryEveryField) {
  const OrderRecord r = order(kFutureEntry);
  EXPECT_EQ(r.record_indicator, "RM");
  EXPECT_EQ(r.segment, "FAO");
  EXPECT_EQ(r.order_number, 2400000000000017ULL);
  EXPECT_EQ(r.time, 91567403859968ULL);
  EXPECT_EQ(r.side, Side::Buy);
  EXPECT_EQ(r.activity, Activity::Entry);
  EXPECT_EQ(r.contract.symbol, "FAKESYM");
  EXPECT_EQ(r.contract.instrument, Instrument::FutStk);
  EXPECT_EQ(r.contract.expiry, "25Apr2024");
  EXPECT_EQ(r.contract.strike, 0);
  EXPECT_EQ(r.contract.option_type, "FF");
  EXPECT_EQ(r.volume_disclosed, 0u);
  EXPECT_EQ(r.volume_original, 150u);
  EXPECT_EQ(r.limit_price, 12345);
  EXPECT_EQ(r.trigger_price, 0);
  EXPECT_FALSE(r.market);
  EXPECT_FALSE(r.stop_loss);
  EXPECT_FALSE(r.ioc);
  EXPECT_EQ(r.spread_type, '*');
  EXPECT_EQ(r.algo, '0');
  EXPECT_EQ(r.client, '2');
  EXPECT_EQ(r.limit_price_indicator, 'Y');
}

TEST(NseFao, OptionModifyEveryField) {
  const OrderRecord r = order(kOptionModify);
  EXPECT_EQ(r.record_indicator, "PO");
  EXPECT_EQ(r.order_number, 2400000000000018ULL);
  EXPECT_EQ(r.time, 65536u);
  EXPECT_EQ(r.side, Side::Sell);
  EXPECT_EQ(r.activity, Activity::Modify);
  EXPECT_EQ(r.contract.symbol, "FAKEIDX");
  EXPECT_EQ(r.contract.instrument, Instrument::OptIdx);
  EXPECT_EQ(r.contract.expiry, "27Jun2024");
  EXPECT_EQ(r.contract.strike, 150050);
  EXPECT_EQ(r.contract.option_type, "CE");
  EXPECT_EQ(r.volume_disclosed, 50u);
  EXPECT_EQ(r.volume_original, 300u);
  EXPECT_EQ(r.limit_price, 275);
  EXPECT_EQ(r.trigger_price, 280);
  EXPECT_FALSE(r.market);
  EXPECT_TRUE(r.stop_loss);
  EXPECT_TRUE(r.ioc);
  EXPECT_EQ(r.spread_type, 'S');
  EXPECT_EQ(r.algo, '1');
  EXPECT_EQ(r.client, '3');
  EXPECT_EQ(r.limit_price_indicator, 'N');
}

TEST(NseFao, OptionCancelOfMarketOrder) {
  const OrderRecord r = order(kOptionCancel);
  EXPECT_EQ(r.activity, Activity::Cancel);
  EXPECT_EQ(r.contract.symbol, "FAKESYMBOL");  // no padding
  EXPECT_EQ(r.contract.instrument, Instrument::OptStk);
  EXPECT_EQ(r.contract.strike, 9500);
  EXPECT_EQ(r.contract.option_type, "PE");
  EXPECT_TRUE(r.market);
  EXPECT_EQ(r.spread_type, '2');
}

TEST(NseFao, IndexFutureAndThreeLegType) {
  const OrderRecord r = order(with(with(kFutureEntry, 49, "FUTIDX"), 109, "3"));
  EXPECT_EQ(r.contract.instrument, Instrument::FutIdx);
  EXPECT_EQ(r.spread_type, '3');
}

TEST(NseFao, SymbolPaddingAndPunctuation) {
  EXPECT_EQ(order(with(kFutureEntry, 39, "bbbbbbbM&M")).contract.symbol, "M&M");
  EXPECT_EQ(order(with(kFutureEntry, 39, "BAJAJ-AUTO")).contract.symbol, "BAJAJ-AUTO");
  EXPECT_NE(order_error(with(kFutureEntry, 39, "bbbbbbbbbb")), "");  // all padding
  EXPECT_NE(order_error(with(kFutureEntry, 39, "bbbFAKE SY")), "");  // a space
}

TEST(NseFao, TrailingCarriageReturnIsIgnored) {
  EXPECT_EQ(order(kFutureEntry + "\r").volume_original, 150u);
  TradeRecord t;
  std::string error;
  EXPECT_TRUE(parse_trade(kTrade + "\r", 1, t, error)) << error;
}

TEST(NseFao, BadLengthReportsLineNumber) {
  EXPECT_EQ(order_error(kFutureEntry.substr(1), 42), "line 42: order record must be 112 bytes, got 111");
  EXPECT_EQ(order_error(kFutureEntry + "Y", 43), "line 43: order record must be 112 bytes, got 113");
  EXPECT_EQ(order_error("", 44), "line 44: order record must be 112 bytes, got 0");
  EXPECT_EQ(trade_error(kTrade.substr(0, 123), 45), "line 45: trade record must be 124 bytes, got 123");
  EXPECT_EQ(trade_error(kFutureEntry, 46), "line 46: trade record must be 124 bytes, got 112");
}

TEST(NseFao, BadDigitReportsFieldAndLineNumber) {
  EXPECT_EQ(order_error(with(kFutureEntry, 85, "x"), 9), "line 9: volume original is not all digits: '000x0150'");
  EXPECT_EQ(order_error(with(kFutureEntry, 90, " "), 9), "line 9: limit price is not all digits: ' 0012345'");
  EXPECT_EQ(order_error(with(kFutureEntry, 7, "-")), "line 7: order number is not all digits: '-400000000000017'");
  EXPECT_EQ(order_error(with(kFutureEntry, 64, "0000000A")),
            "line 7: strike price is not all digits: '0000000A'");
  EXPECT_EQ(trade_error(with(kTrade, 81, "0000015O")), "line 7: trade quantity is not all digits: '0000015O'");
  EXPECT_EQ(trade_error(with(kTrade, 107, "X")), "line 7: sell order number is not all digits: 'X400000000000020'");
}

TEST(NseFao, BadEnumsAreErrors) {
  EXPECT_NE(order_error(with(kFutureEntry, 1, "XX")), "");      // record indicator
  EXPECT_NE(order_error(with(kFutureEntry, 3, "NSEb")), "");    // segment
  EXPECT_NE(order_error(with(kFutureEntry, 37, "X")), "");      // buy/sell
  EXPECT_NE(order_error(with(kFutureEntry, 38, "2")), "");      // activity
  EXPECT_NE(order_error(with(kFutureEntry, 49, "FUTCUR")), "");  // instrument
  EXPECT_NE(order_error(with(kFutureEntry, 55, "25Abc2024")), "");  // expiry month
  EXPECT_NE(order_error(with(kFutureEntry, 72, "XX")), "");      // option type
  EXPECT_NE(order_error(with(kFutureEntry, 72, "CE")), "");      // option type on a future
  EXPECT_NE(order_error(with(kOptionModify, 72, "FF")), "");     // future type on an option
  EXPECT_NE(order_error(with(kFutureEntry, 106, "y")), "");      // market flag
  EXPECT_NE(order_error(with(kFutureEntry, 107, "1")), "");      // stop-loss flag
  EXPECT_NE(order_error(with(kFutureEntry, 108, " ")), "");      // IOC flag
  EXPECT_NE(order_error(with(kFutureEntry, 109, "4")), "");      // spread type
  EXPECT_EQ(order_error(with(kFutureEntry, 38, "2")), "line 7: activity must be 1, 3 or 4, got '2'");
}

TEST(NseFao, TradeEveryField) {
  TradeRecord t;
  std::string error;
  ASSERT_TRUE(parse_trade(kTrade, 1, t, error)) << error;
  EXPECT_EQ(t.record_indicator, "RM");
  EXPECT_EQ(t.segment, "FAO");
  EXPECT_EQ(t.trade_number, 20240410906000001ULL);
  EXPECT_EQ(t.time, 91567403859968ULL);
  EXPECT_EQ(t.contract.symbol, "FAKESYM");
  EXPECT_EQ(t.contract.instrument, Instrument::FutStk);
  EXPECT_EQ(t.contract.expiry, "25Apr2024");
  EXPECT_EQ(t.contract.strike, 0);
  EXPECT_EQ(t.contract.option_type, "FF");
  EXPECT_EQ(t.price, 12340);
  EXPECT_EQ(t.quantity, 150u);
  EXPECT_EQ(t.buy_order_number, 2400000000000017ULL);
  EXPECT_EQ(t.buy_algo, '1');
  EXPECT_EQ(t.buy_client, '2');
  EXPECT_EQ(t.sell_order_number, 2400000000000020ULL);
  EXPECT_EQ(t.sell_algo, '0');
  EXPECT_EQ(t.sell_client, '3');
  EXPECT_EQ(t.contract, order(kFutureEntry).contract);
}

TEST(NseFao, ContractTableGivesEachContractItsOwnId) {
  ContractTable table;
  const Contract future = order(kFutureEntry).contract;
  const Contract option = order(kOptionModify).contract;
  EXPECT_EQ(table.id_of(future), 1u);
  EXPECT_EQ(table.id_of(option), 2u);
  EXPECT_EQ(table.id_of(future), 1u);

  Contract other_strike = option;
  other_strike.strike += 5000;
  Contract put = option;
  put.option_type = "PE";
  Contract later = future;
  later.expiry = "30May2024";
  EXPECT_EQ(table.id_of(other_strike), 3u);
  EXPECT_EQ(table.id_of(put), 4u);
  EXPECT_EQ(table.id_of(later), 5u);
  EXPECT_EQ(table.size(), 5u);
  EXPECT_EQ(table.contract(2), option);
}

TEST(NseFao, ContractNames) {
  EXPECT_EQ(contract_name(order(kFutureEntry).contract), "FAKESYM FUTSTK 25Apr2024");
  EXPECT_EQ(contract_name(order(kOptionModify).contract), "FAKEIDX OPTIDX 27Jun2024 1500.50 CE");
  EXPECT_EQ(contract_name(order(kOptionCancel).contract), "FAKESYMBOL OPTSTK 30May2024 95.00 PE");
}

TEST(NseFao, TimeIsJiffiesSince1980InIst) {
  EXPECT_EQ(format_time(0), "1980-01-01 00:00:00.000000");
  EXPECT_EQ(format_time(65536), "1980-01-01 00:00:01.000000");
  // 16,171 days after 1980-01-01 is 2024-04-10; 09:15:00 plus half a second.
  EXPECT_EQ(format_time(91567403859968ULL), "2024-04-10 09:15:00.500000");
}

// Events carry 5-paise ticks: 123.40 rupees is tick 2468. A price that is not a multiple of 5 paise
// (123.43) is skipped and counted.
TEST(NseEvents, PricesBecomeFivePaiseTicks) {
  EventConverter converter;
  const auto entry = converter.convert(order(with(kFutureEntry, 90, "00012340")));
  ASSERT_EQ(entry.events.size(), 1u);
  EXPECT_EQ(entry.events[0].kind, lob::replay::EventKind::Limit);
  EXPECT_EQ(entry.events[0].price, 2468);
  EXPECT_FALSE(entry.skipped);

  const auto modify = converter.convert(order(with(with(kFutureEntry, 38, "4"), 90, "00012350")));
  ASSERT_EQ(modify.events.size(), 1u);
  EXPECT_EQ(modify.events[0].kind, lob::replay::EventKind::Modify);
  EXPECT_EQ(modify.events[0].price, 2470);
}

TEST(NseEvents, PriceOffTheFivePaiseTickIsSkipped) {
  EventConverter converter;
  const auto entry = converter.convert(order(with(kFutureEntry, 90, "00012343")));
  EXPECT_TRUE(entry.events.empty());
  EXPECT_EQ(entry.skipped, SkipReason::OffTick);

  // A resting order modified to an off-tick price is cancelled, so the book keeps no stale order.
  const std::string other = with(kFutureEntry, 7, "2400000000000099");
  ASSERT_EQ(converter.convert(order(with(other, 90, "00012340"))).events.size(), 1u);
  const auto modify = converter.convert(order(with(with(other, 38, "4"), 90, "00012341")));
  ASSERT_EQ(modify.events.size(), 1u);
  EXPECT_EQ(modify.events[0].kind, lob::replay::EventKind::Cancel);
  EXPECT_EQ(modify.skipped, SkipReason::OffTick);
}

}  // namespace
