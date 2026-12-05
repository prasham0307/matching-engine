# matching-engine

A limit order book matching engine in C++20 (one order book per symbol, routed by a small `MatchingEngine`), built to learn production-style C++, performance measurement and market microstructure. Prices are integer ticks. The engine matches limit, market, cancel and modify orders with price-time priority, and it is checked against a deliberately simple reference matcher with differential fuzzing. It was then optimized in measured steps. On the benchmark workload it went from 6.07M to 10.51M orders per second (interleaved measurements on one machine under WSL2, see Results for the caveats).

## Features

- Limit orders. A limit order matches while it crosses the best opposite price, and the rest of its quantity rests in the book.
- Market orders. They match at any price, and any unfilled quantity is dropped.
- Cancel, by order id.
- Modify, as a cancel plus a resubmit with the same id. The order loses its place in the queue. A new quantity of 0 cancels it.
- Price-time priority. The best price matches first, and orders at the same price match in arrival order. A trade happens at the resting order's price.
- Rejections: a quantity of 0, or an id that is already resting.
- `depth()`, `best_bid()`, `best_ask()` and `total_qty_at()` for reading the book.
- Multi-symbol routing with `MatchingEngine`: one book per symbol, order ids unique across symbols, cancel and modify by id alone.
- A bounded single-producer single-consumer queue (`SpscQueue`) and a two-thread pipeline benchmark (`lob_pipeline`).
- A reference matcher (`NaiveMatcher`), an interactive demo, a replay tool (`lob_replay`), a latency benchmark, and Valgrind profiling tools.

## Layout

    include/lob/
      types.hpp            Order, Trade, Side
      naive_matcher.hpp    the simple reference matcher used as the oracle
      order_book.hpp       one order book (one symbol)
      matching_engine.hpp  routes orders to one book per symbol
      flat_map.hpp         flat hash table used by the router
      order_pool.hpp       slab allocator for Orders
      id_index.hpp         flat open-addressed hash table, order id to Order*
      price_levels.hpp     flat level array with a bitmap and a std::map fallback
      price_level.hpp      one price level, an intrusive FIFO
      order_generator.hpp  seeded random operation stream
      replay.hpp           replay file parser, trade log hash, verify oracle
      spsc_queue.hpp       bounded single-producer single-consumer queue
    src/                   naive_matcher.cpp, order_book.cpp, matching_engine.cpp, replay.cpp
    tests/                 unit tests, window tests, the differential fuzz test, replay tests and tests/data
    bench/                 latency_bench.cpp (lob_latency), pipeline_bench.cpp (lob_pipeline),
                           bench_common.hpp, smoke_bench.cpp (lob_bench)
    tools/                 demo.cpp (lob_demo), replay.cpp (lob_replay), callgrind_breakdown.py,
                           pipeline_compare.py
    docs/                  DESIGN.md, LEARNING.md, RESULTS.md, profiles/

## Requirements

- Linux (tested on Ubuntu 24.04 under WSL2)
- g++ 13 or another C++20 compiler
- CMake 3.20 or newer
- Internet access on the first configure (GoogleTest and Google Benchmark are fetched)
- Valgrind, only if you want to reproduce the profiles

## Build and test

Debug build, with AddressSanitizer and UndefinedBehaviorSanitizer:

    cmake -S . -B build-debug -DCMAKE_BUILD_TYPE=Debug
    cmake --build build-debug -j
    ctest --test-dir build-debug --output-on-failure

Release build (`-O3`, also the default build type):

    cmake -S . -B build-release -DCMAKE_BUILD_TYPE=Release
    cmake --build build-release -j
    ctest --test-dir build-release --output-on-failure

There are 187 tests. The fuzz test runs 6 seeds. The default is 40,000 operations per seed in Debug and 250,000 in Release for the main scenario, and `FUZZ_OPS` overrides it.

## Run the demo

    ./build-release/tools/lob_demo            # runs on OrderBook
    ./build-release/tools/lob_demo --naive    # same commands on NaiveMatcher

Type `help` for the commands. A good first session:

    scenario quiz
    limit buy 102 8

You can also pipe commands in: `./build-release/tools/lob_demo < commands.txt`.

## Run the latency benchmark

    ./build-release/bench/lob_latency --ops 5000000 --warmup 200000 --seed 1 --pin-core 2

It prints percentiles, throughput, a checksum, and the machine details. With the command above (5,000,000 operations, seed 1) the checksum must be `002f8ec71a31eeb9`. It refuses to run in a Debug build. Other options include `--base` and `--window` for the price-level window, and `--price-min` and `--price-max` for the generated price band. `bench/lob_bench` is only a smoke benchmark that checks Google Benchmark works.

## Reproduce the numbers

The first latency command and the profile commands below are copied from docs/RESULTS.md. The two extra `lob_latency` lines combine the options that docs/RESULTS.md describes (`--base 90 --window 21` for a window that just fits, and `--price-min 1 --price-max 2000` for the wider band).

Latency and throughput:

    cmake -S . -B build-release -DCMAKE_BUILD_TYPE=Release
    cmake --build build-release -j
    ./build-release/bench/lob_latency --ops 5000000 --warmup 200000 --seed 1 --pin-core 2

A window that just fits the default generator, and a wider price band:

    ./build-release/bench/lob_latency --ops 5000000 --warmup 200000 --seed 1 --pin-core 2 --base 90 --window 21
    ./build-release/bench/lob_latency --ops 5000000 --warmup 200000 --seed 1 --pin-core 2 --price-min 1 --price-max 2000

Engine-only profile with Valgrind (perf is not available on this machine):

    cmake -S . -B build-profile -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_CXX_FLAGS="-g -fno-omit-frame-pointer -DLOB_CALLGRIND"
    cmake --build build-profile --target lob_latency
    valgrind --tool=callgrind --collect-atstart=no --cache-sim=yes --branch-sim=yes \
        --callgrind-out-file=callgrind.out \
        ./build-profile/bench/lob_latency --ops 5000000 --warmup 200000 --seed 1
    python3 tools/callgrind_breakdown.py callgrind.out 5000000

To compare two versions, I build the older commit in a separate directory and run the two binaries alternately, alternating which one goes first. docs/RESULTS.md explains why (see Results below).

## Replay

`lob_replay` runs a text file of order events through the `MatchingEngine` and writes a trade log, a summary, and a hash of the trade log. The same file always gives the same hash.

Input is CSV, one event per line:

    LIMIT,<id>,<symbol>,<BUY|SELL>,<price_ticks>,<qty>
    MARKET,<id>,<symbol>,<BUY|SELL>,<qty>
    CANCEL,<id>
    MODIFY,<id>,<new_price_ticks>,<new_qty>

Symbols are numbers. Lines starting with `#` and blank lines are ignored. Keywords are uppercase. Order ids are global across symbols, which is why `CANCEL` and `MODIFY` need no symbol. A malformed line stops the run with its line number and a message, and the exit code is 2. A well-formed event that the engine rejects (quantity 0, an id that is already resting, a cancel or modify of an id that is not resting) is counted in the summary and is not an error.

The trade log has one line per trade, `maker_id,taker_id,symbol,price,qty`. The hash is FNV-1a 64 over the exact text of those lines, so it is also the hash of the trade log file.

Commands:

    # a small hand-checked example (tests/data/golden_events.csv, expected output in golden_trades.csv)
    ./build-release/tools/lob_replay tests/data/golden_events.csv --verify --trades golden.trades

    # generate 1,000,000 events over 3 symbols with seed 1, then replay them
    ./build-release/tools/lob_replay --generate million.events --events 1000000 --symbols 3 --seed 1
    ./build-release/tools/lob_replay million.events --trades million.trades
    ./build-release/tools/lob_replay million.events --verify

`--verify` also runs every event through one `NaiveMatcher` per symbol and stops at the first difference, printing the line number. It is slow, because `NaiveMatcher` scans its whole book. `--trades -` writes the trade log to stdout and moves the summary to stderr. Generated files (`*.events`, `*.trades`) are ignored by git. Exit codes: 0 success, 1 `--verify` found a difference, 2 bad usage or a malformed line, 3 a file could not be opened or written.

For `--generate ... --events 1000000 --symbols 3 --seed 1` the replay gives 550,871 trades and the hash `0xde0a019985dd119f`. The events per second it prints includes file parsing and trade log output, so it is not comparable to `lob_latency`. Measurements are in [docs/RESULTS.md](docs/RESULTS.md).

## Pipeline

`SpscQueue` (`include/lob/spsc_queue.hpp`) is a bounded queue for exactly one producer thread and one consumer thread. It uses release and acquire atomics on two 64-bit counters, with no locks and no allocation after construction. `lob_pipeline` runs a producer thread that pushes the benchmark's operations through the queue to one matcher thread that applies them to an `OrderBook`. Matching stays on that one thread.

    ./build-release/bench/lob_pipeline --ops 5000000 --warmup 200000 --seed 1 --matcher-core 2 --producer-core 4
    python3 tools/pipeline_compare.py --rounds 7      # all queue variants plus lob_latency, interleaved

Both threads are pinned to different cores, and the program refuses to run in a Debug build or on fewer than two cores. For the same operations and seed it prints the same checksum as `lob_latency` (`002f8ec71a31eeb9`), which is the check that the second thread changes no result. It reports matcher-side throughput only, not queue latency. In my runs the default queue was within about 10% of the single-thread number, and a batch pop of 32 roughly doubled it. The queue is almost always full in this setup, so the matcher is the bottleneck and the comparison is about how the matcher copes with a spinning producer. The details and caveats are in [docs/RESULTS.md](docs/RESULTS.md).

The queue is tested with single-thread tests, a two-thread stress test (50,000,000 items in a Release build) and ThreadSanitizer, which is a separate non-default build:

    cmake -S . -B build-tsan -DCMAKE_BUILD_TYPE=Debug -DLOB_TSAN=ON
    cmake --build build-tsan -j --target lob_tests
    ./build-tsan/tests/lob_tests --gtest_filter='Spsc*'

x86 is strongly ordered, so a missing acquire or release can still pass the normal stress test on this machine. ThreadSanitizer is what checks the orderings. See [docs/DESIGN.md](docs/DESIGN.md), entry 15.

## Results

All four versions below were measured together, interleaved, in 5 rounds, with the median of each metric. Workload: 5,000,000 operations, seed 1, one pinned core, prices 90 to 110.

| Version | p50 | p99 | p99.9 | Orders/sec | Step |
|---|---|---|---|---|---|
| Baseline (`std::map`, `unordered_map`, heap Orders) | 91 ns | 561 ns | 1,041 ns | 6.07M | |
| Pooled Orders, reused trade buffer | 82 ns | 385 ns | 684 ns | 7.20M | +18.6% |
| Flat id index | 57 ns | 257 ns | 454 ns | 9.71M | +34.8% |
| Flat price levels | 48 ns | 220 ns | 414 ns | 10.51M | +8.2% |

That is about 1.7x overall. Each step was a separate commit, and the checksum was identical for every one.

Caveats:

- These were measured on one machine, an Intel Core Ultra 9 185H under WSL2. WSL2 timings are noisy, and treat differences of a few percent as noise.
- The machine switches between a slow state and a fast state. Two separate sets of runs can differ by 2x for reasons unrelated to the code, which is why I compare interleaved.
- The last step is uncertain. It reads +8.2% in this table and +15.5% in a separate run of 12 alternating pairs (all 12 faster, paired ratio from 1.05 to 1.34).
- The workload is synthetic, with prices drawn from 21 adjacent ticks. That is a good case for a flat array. See Limitations.

The full tables, the method, the profiles, and the experiments that did not pan out are in [docs/RESULTS.md](docs/RESULTS.md).

## How correctness is checked

- `NaiveMatcher` keeps one vector of resting orders and scans all of it on every fill. It is short enough to read and trust, and it is the oracle.
- The differential fuzz test feeds the same seeded random operations to `NaiveMatcher` and `OrderBook`. After every operation it compares the trades (including their order), the cancel result, and the best bid and ask. Every 1000 operations it compares the quantity at each probed price, checks that `depth()` is well formed, and runs `check_invariants()`.
- Five scenarios: the default in-window case, a window edge crossing, everything through the fallback, a wide price range (1..5000), and far-outside prices. Guards fail the test if cancel or modify rarely hit a resting order (below 8%), or if a fallback scenario does not really use the fallback.
- Bugs injected by hand into the matching code and the level array were all caught by the fuzz or unit tests, then reverted.
- The Debug build runs everything under AddressSanitizer and UndefinedBehaviorSanitizer. The order pool poisons freed slots under ASan, so a read of a released order is reported.

More detail on each choice is in [docs/DESIGN.md](docs/DESIGN.md), and my mistakes and what I changed because of them are in [docs/LEARNING.md](docs/LEARNING.md).

## Limitations

- **Fixed price window.** Price levels live in a flat array over a window of ticks (default base 0, 4096 ticks). Prices outside it still work, through a `std::map`, but that is a slow path that allocates. On a price band of 1..2000, a window that missed the traffic was about 26% slower in throughput and 38% to 48% worse in p99. Nothing recenters the window. I did not measure windows far larger than 4096 ticks.
- **Matching is single-threaded.** Each order book matches one symbol, and the `MatchingEngine` router runs all symbols on one thread. The `SpscQueue` and `lob_pipeline` show one producer thread feeding that matcher thread, but the queue is only used by that benchmark, not by `lob_replay` or the demo. There is one producer, no multi-threaded matching, and no network input. Order ids must be unique across symbols. I have not benchmarked the router, only a single `OrderBook`.
- **No real market data.** `lob_replay` reads a simple CSV format that the repo defines. The benchmarks and the replay tool both use generated random orders. Reading a real exchange feed format (LOBSTER, for example) is not built.
- **Simulated cache and branch numbers.** Without `perf`, the profile uses Valgrind. Its cache sizes are a model (no L2) and its branch predictor is crude. The time shares come from a cost model I did not check against hardware counters.
- **WSL2 noise.** All timings are from WSL2. Native Linux would be better for final numbers.
- **Synthetic workload.** The default workload draws prices from 90 to 110 and may flatter the flat price-level array.
