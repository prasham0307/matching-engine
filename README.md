# matching-engine

A limit order book matching engine in C++20. It matches limit, market, cancel and modify orders with price-time priority, one order book per symbol, with integer tick prices. Correctness is checked by differential fuzzing against a simple reference matcher, and throughput went from 6.07M to 10.51M orders per second in measured optimization steps.

Live demo: https://prasham0307.github.io/matching-engine/

![The Trade tab of the live demo: the example book after buy 8 at 102 sweeps 101 and part of 102, with the depth chart and the three trades](docs/demo-trade.png)

## Features

- Limit, market, cancel and modify (cancel plus resubmit, so it loses queue position), price-time priority
- One book per symbol behind a `MatchingEngine` router; order ids are unique across symbols
- No allocation per operation: order pool, flat id index and flat price-level array
- Single-producer single-consumer queue, interactive demo, CSV replay tool, latency benchmark and fuzz test
- Replay of real NSE F&O order data, checked trade by trade against NSE's own trades

## Build, test and run

Requires Linux (tested on Ubuntu 24.04 under WSL2), g++ 13 or another C++20 compiler, CMake 3.20 or newer, and internet access on the first configure (GoogleTest and Google Benchmark are fetched).

    cmake -S . -B build-release -DCMAKE_BUILD_TYPE=Release
    cmake --build build-release -j
    ctest --test-dir build-release --output-on-failure
    ./build-release/tools/lob_demo        # type help, then: scenario quiz
    ./build-release/bench/lob_latency --ops 5000000 --warmup 200000 --seed 1 --pin-core 2
    ./build-release/tools/lob_replay --generate million.events --events 1000000 --symbols 3 --seed 1
    ./build-release/tools/lob_replay million.events --trades million.trades --verify

`lob_latency` must print checksum `002f8ec71a31eeb9`; the replay gives 550,871 trades and hash `0xde0a019985dd119f`. A Debug build (`-DCMAKE_BUILD_TYPE=Debug`) adds AddressSanitizer and UndefinedBehaviorSanitizer.

![lob_demo: help, the example book, a crossing limit order, a cancel, and the book](docs/demo.gif)

To run the site locally, build the engine to WebAssembly with Emscripten (`emcmake cmake -S . -B build-wasm -DCMAKE_BUILD_TYPE=Release && cmake --build build-wasm`), then run `npm ci && npm run dev` in `web/`.

## Results

| Version | p50 | p99 | p99.9 | Orders/sec |
|---|---|---|---|---|
| Baseline (`std::map`, `unordered_map`, heap orders) | 91 ns | 561 ns | 1,041 ns | 6.07M |
| Pooled orders, reused trade buffer | 82 ns | 385 ns | 684 ns | 7.20M |
| Flat id index | 57 ns | 257 ns | 454 ns | 9.71M |
| Flat price levels | 48 ns | 220 ns | 414 ns | 10.51M |

Mean latency, 2026-12-18: 131.0 ns (p50 90 ns in the same run; single run, not interleaved).

5,000,000 operations, seed 1, one pinned core, four versions measured interleaved (median of 5 rounds) on an Intel Core Ultra 9 185H under WSL2. WSL2 timings are noisy and the machine switches between a slow and a fast state, so treat differences of a few percent as noise. Details: [docs/RESULTS.md](docs/RESULTS.md).

## Replaying real NSE data

`nse_convert` turns NSE F&O order records into replay events and `nse_compare` replays them, one book per contract, and checks every trade against NSE's trade file: on NSE's free sample it reproduces 1,213 of 1,384 NSE trades exactly (87.6%). Get the sample from NSE's EOD and historical data subscription page ("Sample Files for F&O Order & Trade Data") and unzip it outside the repo, here in `../nse-data`:

    ./build-release/tools/nse_convert ../nse-data/FAO/FAO_Orders_DDMMYYYY_XX.txt ../nse-data/orders.events
    ./build-release/tools/lob_replay ../nse-data/orders.events --trades ../nse-data/orders.trades
    ./build-release/tools/nse_compare ../nse-data/FAO/FAO_Orders_DDMMYYYY_XX.txt ../nse-data/FAO/FAO_Trades_DDMMYYYY_XX.txt ../nse-data/orders.events.contracts

- Only the first 12 seconds of one trading day (what the sample holds)
- Stock futures and options only
- Spread and stop-loss orders are not modelled; spread orders are the main remaining gap and are future work
- The cash market is not covered

## Limitations

- A fixed-size price window per book (default 4096 ticks), set per contract for NSE replay (centred on its first price); prices more than half a window away use a slower `std::map` path that allocates, and nothing recentres the window
- Single-threaded matching and no network input
- A synthetic benchmark workload, with prices drawn from 21 adjacent ticks
