// nse_compare: compare the engine's trades with NSE's real trades over the time window of an NSE
// F&O order file. Measures only; it changes nothing.
//
//   nse_compare ORDERS_TXT TRADES_TXT CONTRACTS [--examples N]
//
// CONTRACTS is the side file nse_convert wrote for the same order file; it is checked against the
// contract ids rebuilt here, so the ids in this report are the ids in the converted event file.
//
// The comparison itself (window, replay, matching, causes and the report) is lob::nse::Comparison
// in lob/nse_compare.hpp, shared with the WebAssembly bindings.
//
// Exit status: 0 success, 2 bad usage, a malformed line or a contracts file that does not match,
// 3 a file could not be opened.
#include <cstdio>
#include <fstream>
#include <string>
#include <string_view>

#include "lob/nse_compare.hpp"
#include "lob/nse_fao.hpp"

int main(int argc, char** argv) {
  std::string orders_path, trades_path, contracts_path;
  std::size_t examples = 3;
  for (int i = 1; i < argc; ++i) {
    const std::string_view arg = argv[i];
    if (arg == "--examples" && i + 1 < argc) {
      examples = std::stoul(argv[++i]);
    } else if (arg.starts_with("-")) {
      std::fprintf(stderr, "usage: %s ORDERS_TXT TRADES_TXT CONTRACTS [--examples N]\n", argv[0]);
      return arg == "--help" || arg == "-h" ? 0 : 2;
    } else if (orders_path.empty()) {
      orders_path = arg;
    } else if (trades_path.empty()) {
      trades_path = arg;
    } else if (contracts_path.empty()) {
      contracts_path = arg;
    } else {
      std::fprintf(stderr, "error: unexpected argument '%s'\n", argv[i]);
      return 2;
    }
  }
  if (contracts_path.empty()) {
    std::fprintf(stderr, "usage: %s ORDERS_TXT TRADES_TXT CONTRACTS [--examples N]\n", argv[0]);
    return 2;
  }

  // ---- Orders. ----
  std::ifstream orders_in(orders_path, std::ios::binary);
  if (!orders_in) {
    std::fprintf(stderr, "error: cannot open %s\n", orders_path.c_str());
    return 3;
  }
  lob::nse::Comparison cmp;
  std::string line, error;
  switch (cmp.read_orders(orders_in, error)) {
    case lob::nse::Comparison::Status::BadLine:
      std::fprintf(stderr, "error: %s: %s\n", orders_path.c_str(), error.c_str());
      return 2;
    case lob::nse::Comparison::Status::NoRealOrders:
      std::fprintf(stderr, "error: no order records on a real contract\n");
      return 2;
    case lob::nse::Comparison::Status::Ok:
      break;
  }
  const lob::nse::ContractTable& contracts = cmp.contracts();

  // ---- The contracts side file must describe the same ids. ----
  {
    std::ifstream in(contracts_path, std::ios::binary);
    if (!in) {
      std::fprintf(stderr, "error: cannot open %s\n", contracts_path.c_str());
      return 3;
    }
    std::size_t rows = 0;
    while (std::getline(in, line)) {
      if (!line.empty() && line.back() == '\r') line.pop_back();
      if (line.empty() || line[0] == '#') continue;
      const std::size_t comma = line.find(',');
      const unsigned long id = comma == std::string::npos ? 0 : std::stoul(line.substr(0, comma));
      if (id == 0 || id > contracts.size() || lob::nse::contract_name(contracts.contract(id)) != line.substr(comma + 1)) {
        std::fprintf(stderr, "error: %s does not match this order file at '%s'\n", contracts_path.c_str(), line.c_str());
        return 2;
      }
      ++rows;
    }
    if (rows != contracts.size()) {
      std::fprintf(stderr, "error: %s has %zu contracts, the order file has %zu\n", contracts_path.c_str(), rows,
                   contracts.size());
      return 2;
    }
  }

  // ---- Replay the window through the engine. ----
  cmp.replay();

  // ---- NSE trades. ----
  std::ifstream trades_in(trades_path, std::ios::binary);
  if (!trades_in) {
    std::fprintf(stderr, "error: cannot open %s\n", trades_path.c_str());
    return 3;
  }
  if (cmp.read_trades(trades_in, error) != lob::nse::Comparison::Status::Ok) {
    std::fprintf(stderr, "error: %s: %s\n", trades_path.c_str(), error.c_str());
    return 2;
  }

  cmp.analyse();
  cmp.print_report(stdout, examples);
  return 0;
}
