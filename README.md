# matching-engine

A limit order book matching engine in C++20. It matches limit, market, cancel and modify orders with price-time priority, one order book per symbol, with integer tick prices. Correctness is checked by differential fuzzing against a simple reference matcher, and throughput went from 6.07M to 10.51M orders per second in measured optimization steps.

![lob_demo: help, the example book, a crossing limit order, a cancel, and the book](docs/demo.gif)

## Features

- Limit, market, cancel and modify (cancel plus resubmit, so it loses queue position), price-time priority
- One book per symbol behind a `MatchingEngine` router; order ids are unique across symbols
- No allocation per operation: order pool, flat id index and flat price-level array
- Single-producer single-consumer queue, interactive demo, CSV replay tool, latency benchmark and fuzz test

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

## Results

| Version | p50 | p99 | p99.9 | Orders/sec |
|---|---|---|---|---|
| Baseline (`std::map`, `unordered_map`, heap orders) | 91 ns | 561 ns | 1,041 ns | 6.07M |
| Pooled orders, reused trade buffer | 82 ns | 385 ns | 684 ns | 7.20M |
| Flat id index | 57 ns | 257 ns | 454 ns | 9.71M |
| Flat price levels | 48 ns | 220 ns | 414 ns | 10.51M |

Mean latency, 2026-12-18: 131.0 ns (p50 90 ns in the same run; single run, not interleaved).

5,000,000 operations, seed 1, one pinned core, four versions measured interleaved (median of 5 rounds) on an Intel Core Ultra 9 185H under WSL2. WSL2 timings are noisy and the machine switches between a slow and a fast state, so treat differences of a few percent as noise. Details: [docs/RESULTS.md](docs/RESULTS.md).

## Limitations

- A fixed price window (default 4096 ticks); prices outside it use a slower `std::map` path that allocates
- Single-threaded matching, no network input and no real market data format
- A synthetic benchmark workload, with prices drawn from 21 adjacent ticks
