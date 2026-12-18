# Results

Latency numbers for the order book, one row per change. Every row is measured with the same
harness, seed and operation count, so runs within one session are comparable. Rows from different
sessions are not on one scale, because the machine switches between a slow and a fast state; the
re-measure table in Optimization 3 puts all four versions on one scale.

## Machine

| | |
|---|---|
| CPU | Intel(R) Core(TM) Ultra 9 185H |
| Logical cores | 22 |
| Memory visible to the OS | about 7.9 GB |
| OS | Linux 5.15.167.4-microsoft-standard-WSL2 (**WSL2**) |
| Compiler | g++ 13.3.0 |
| Build | Release, `-O3 -DNDEBUG` |
| Thread | pinned to core 2 with `sched_setaffinity` |

## Method

- Harness: `bench/latency_bench.cpp` (executable `lob_latency`). It refuses to run in a Debug
  build.
- Fixed seed (`--seed 1`) and fixed operation counts: 200,000 warm-up ops (timings discarded)
  then 5,000,000 measured ops. The generator uses its default config (prices 90 to 110, qty 1 to
  20, 55% limit / 10% market / 25% cancel / 10% modify, cancel and modify targets biased to
  recent ids).
- All operations are generated into a vector before any timing starts.
- Each measured operation is timed on its own with `std::chrono::steady_clock` into a
  preallocated vector. Up to and including the baseline row, the trade vector an operation
  returned was built inside the timed region (the engine's allocation counted) and destroyed
  after it. From the pooling row onward the harness reuses one trade buffer for every op, as the
  engine's buffer API is meant to be used. From the flat id index row onward the harness also
  sizes the id index for the expected number of resting orders (`--resting`, default one per 50
  ops) and prints how many times the index resized inside the measured loop (0 in every run).
  From the flat price-level row onward it also takes `--base`, `--window` (the price-level window,
  default base 0 and 4096 ticks, deliberately not fitted to the generator), `--price-min` and
  `--price-max` (the generated price band, default 90..110), and prints how many orders rested
  outside the window (0 in every default run).
- Percentiles, not averages (nearest-rank). Raw values: the median cost of the timer itself
  (two back-to-back `now()` calls, about 26 ns here) is reported but **not subtracted**.
- Throughput is measured operations divided by the wall time of the whole measured loop, so it
  includes the timer calls and the checksum update.
- Checksum: an order-sensitive hash over every returned trade (and cancel result) of the measured
  ops. The same seed and ops must give the same checksum on every run and for every
  implementation. If it changes, behaviour changed and the row is not comparable.
- Each baseline is run 3 times; the table records the median run (by p50).
- Pinned to one core, machine otherwise idle (checked before measuring).
- **Comparisons use interleaved A/B.** This machine switches between a slow and a fast state
  (see Optimization 2 and 3), so two back-to-back sets of 5 runs can differ by 2x for reasons
  unrelated to the code. From the flat price-level row onward the headline numbers come from runs
  of the old and new binaries alternating, with the order alternated too. Sequential sets are still
  reported but flagged.
- **WSL2 caveat:** timings are noisy (hypervisor scheduling, timer virtualization). Max latency
  shows multi-millisecond outliers that say nothing about the code. Treat differences of a few
  percent as noise, and take final numbers from native Linux if possible.

Reproduce:

    cmake -S . -B build-release -DCMAKE_BUILD_TYPE=Release
    cmake --build build-release -j
    ./build-release/bench/lob_latency --ops 5000000 --warmup 200000 --seed 1 --pin-core 2

## Log

| Date | Change | Commit | p50 | p99 | p99.9 | Orders/sec | Notes |
|---|---|---|---|---|---|---|---|
| 2026-11-04 | baseline: std::map + unique_ptr orders | e5f469b | 142 ns | 890 ns | 1,719 ns | 3.89M | Median of 3 runs. 2,811,186 trades, 81,137 resting orders at end, checksum 002f8ec71a31eeb9, timer overhead 26 ns |
| 2026-11-04 | pool Orders + reuse trade buffer | 0b81941 | 135 ns | 583 ns | 1,081 ns | 4.54M | Median of 5 runs per metric, not one run. Same-session before: p50 158, p99 970, p99.9 1,733, 3.59M ops/s. Before and after ranges do not overlap. Checksum unchanged (002f8ec71a31eeb9). See "Optimization 1" below |
| 2026-11-04 | flat open-addressed id index | 131ab28 | 92 ns | 413 ns | 722 ns | 5.97M | Median of 5 runs per metric, same-session before: p50 121, p99 532, p99.9 990, 4.92M ops/s. Interleaved A/B against the previous code (6 pairs, every pair faster): 4.67M to 6.10M ops/s, +30.6%. Index resizes in measured loop: 0. Checksum unchanged (002f8ec71a31eeb9). See "Optimization 2" below |
| 2026-11-04 | flat price-level array (window 4096) | ea4d7be | 47 ns | 195 ns | 384 ns | 11.81M | Median of 12 alternating-order A/B pairs against the previous code (10.22M ops/s, p50 56): +15.5%, all 12 pairs faster, paired ratio 1.05 to 1.34. Other interleaved sets gave +8% and +20%. Zero allocator calls per op. A 21-tick window is the same speed; on a 1..2000 price band a window that misses the traffic is about 26% slower. Earlier rows are from separate sessions and machine states, see the re-measure table in Optimization 3. Checksum unchanged (002f8ec71a31eeb9) |

## Baseline runs (run-to-run variation)

Same binary, same seed, 3 runs back to back on a quiet machine. Checksum, trades and resting
orders were identical in all three; only timing varied.

| Run | p50 | p90 | p99 | p99.9 | max | Orders/sec |
|---|---|---|---|---|---|---|
| 1 | 137 ns | 372 ns | 795 ns | 1,520 ns | 5.17 ms | 4.11M |
| 2 | 157 ns | 455 ns | 1,029 ns | 2,003 ns | 9.21 ms | 3.49M |
| 3 (median, logged above) | 142 ns | 401 ns | 890 ns | 1,719 ns | 2.07 ms | 3.89M |

## Profile of the baseline

Profile of the code measured in the baseline row (commit `e5f469b`: `std::map` price levels,
`unordered_map<id, unique_ptr<Order>>`, `vector<Trade>` returned per operation). Nothing has
been optimized, so there are no speedup claims here, only where the work goes.

### How it was measured

- `perf` is not installed here and WSL2 would not have matching kernel tools, so the profile uses
  Valgrind 3.22 (Callgrind and Cachegrind). **Cache and branch numbers are simulated**, not
  hardware counters. The simulated caches are L1d 48 KB 12-way and LL 24 MB 12-way (no L2
  level). Valgrind's branch predictor is much cruder than a real one, so mispredict counts are an
  upper bound on the trend, not a measurement of this CPU.
- Build: `build-profile`, Release plus `-g -fno-omit-frame-pointer`, still `-O3 -DNDEBUG`.
  `bench/latency_bench.cpp` has `#ifdef LOB_CALLGRIND` collect toggles around each engine call
  (and the freeing of its returned trades), so the profile contains only the order book, not
  the harness setup (op generation, 1M timer samples, sorting). The normal build is unchanged.
- Runs: 200,000 measured ops (as suggested) and the full 5,000,000 ops / 200,000 warm-up / seed 1
  of the baseline. The 5M profile has the same checksum as the baseline run
  (`002f8ec71a31eeb9`), so it is the same workload. Warm-up ops run uncollected.
- Instructions per op are identical at both sizes (596). The 5M run is used below because it has
  the real working set (81,137 resting orders at the end).

Reproduce:

    cmake -S . -B build-profile -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_CXX_FLAGS="-g -fno-omit-frame-pointer -DLOB_CALLGRIND"
    cmake --build build-profile --target lob_latency
    valgrind --tool=callgrind --collect-atstart=no --cache-sim=yes --branch-sim=yes \
        --callgrind-out-file=callgrind.out \
        ./build-profile/bench/lob_latency --ops 5000000 --warmup 200000 --seed 1
    python3 tools/callgrind_breakdown.py callgrind.out 5000000

Raw reports are in `docs/profiles/` (`callgrind_5m*.txt`, `callgrind_200k*.txt`,
`cachegrind_*_summary.txt`, and the raw `callgrind_*.callgrind` profiles the script reads).

### Machine-level picture (5M ops, engine only)

| Measure | Per op | Note |
|---|---|---|
| Instructions | 596 | 165 loads, 111 stores. Same at 200k ops |
| L1 data misses | 2.03 | 0.73% of data refs (0.61% at 200k) |
| Last-level data misses | 0.028 | The simulator reports 0.653/op, but 95.6% of that is the harness streaming its 208 MB op array (see Caveats). The book itself fits the 24 MB LL |
| Simulated branch mispredicts | 6.1 | 8.4% of 73 conditional branches per op. Crude predictor, treat as a trend |

Cachegrind, whole program (so it includes harness setup, not just the engine): 5M run has
5.87 G instructions (about 1,175 per measured op), D1 miss rate 1.3% (1.8% of reads), LL data miss
rate 0.4%. 200k run: 334.7 M instructions (about 1,670 per measured op), D1 miss rate 1.2%. The
per-op figure is inflated by setup, which is why the Callgrind engine-only numbers above are the
ones to use.

### Top hotspots (self cost, MEASURED, 5M ops)

Inlined library code is merged into the function it was inlined into.

| Rank | Function | Ir/op | % of collected | What it is |
|---|---|---|---|---|
| 1 | `_int_free` | 84.8 | 14.2% | glibc free path |
| 2 | `malloc` | 70.0 | 11.7% | glibc allocation |
| 3 | `OrderBook::rest` | 58.0 | 9.7% | inlined hash insert, map insert, unique_ptr, list link |
| 4 | `match_against<map<less>>` | 47.3 | 7.9% | matching loop, ask side (inlined map, vector, hash erase) |
| 5 | `free` | 47.2 | 7.9% | glibc free wrapper |
| 6 | `match_against<map<greater>>` | 46.9 | 7.9% | matching loop, bid side |
| 7 | `apply` (harness) | 43.4 | 7.3% | harness wrapper: Result move, switch, reading the op |
| 8 | `OrderBook::submit_limit` | 40.1 | 6.7% | duplicate-id lookup, dispatch |
| 9 | `operator new` | 24.8 | 4.2% | allocation entry point |
| 10 | `main` (harness) | 17.7 | 3.0% | harness loop and checksum |

By inclusive cost: `apply` 91.8%, `submit_limit` 64.0%, `rest` 27.3%, `operator delete` 24.2%,
the two `match_against` instantiations 21.9% and 21.7%, `operator new` 17.8%,
`unordered_map::_M_erase` 14.9%. (`submit_limit` is large because 55% of ops are limit orders and
it includes both matching and resting.)

Allocator traffic is 3.18 calls per op, about 1.6 `new` and 1.6 `delete`. Frees nearly match
allocations; the small difference is orders still resting at the end.

### Where the time goes, by component

Measured columns come straight from the profile. The estimated columns are labeled; they use a
simple cost model (0.35 cycle per instruction, 14 per L1 miss, 250 per LL miss, 15 per simulated
mispredict) that has **not** been validated against hardware counters. Trust the ranking more
than the exact percentages.

| Component | Ir/op (MEASURED) | % of engine instructions | Est. share of engine time (ESTIMATE) |
|---|---|---|---|
| `unordered_map`: own code + its node allocations | 137.4 | 24.9% | about 29% |
| `vector<Trade>`: own code + buffer allocations | 127.1 | 23.0% | about 19% |
| Matching loop and book logic (`order_book.cpp/hpp`) | 99.0 | 17.9% | about 18% |
| `std::map`: own code + level-node allocations | 89.3 | 16.2% | about 18% |
| `Order` objects (allocations only) | 65.0 | 11.8% | about 9% |
| Glue and other (allocator wrappers, `unique_ptr`, memcpy, min) | 31.7 | 5.7% | about 6% |
| Harness (not the engine) | 44.5 | n/a | excluded |

The same data without handing allocations to their owners, so you can see them as one block:

| Component | % of engine instructions | Est. share of engine time |
|---|---|---|
| Heap allocation (`malloc`, `free`, `operator new/delete`), all owners | 46.5% (256.6 Ir/op) | about 36% |
| Matching loop and book logic | 17.9% | about 18% |
| `unordered_map` own code, excluding allocation | 13.1% (72.4 Ir/op) | about 20% |
| `std::map` own code, excluding allocation | 9.4% (51.9 Ir/op) | about 13% |
| `vector<Trade>` own code, excluding allocation | 6.9% (37.9 Ir/op) | about 6.5% |
| Glue and other | 5.7% | about 6% |

What is measured and what is estimated:

- Measured: every instruction count, call count, per-function and per-source-file cost, and the
  simulated cache misses and mispredicts.
- Measured by call site: allocator work split by caller (1.57 calls per op for resting orders,
  1.14 for `vector<Trade>` buffers, 0.48 for `std::map` level nodes).
- Estimated: the 50/50 split of resting-order allocator work between the `Order` object and the
  `unordered_map` node (two allocations per resting order, similar cost); the split of one mixed
  delete bucket between `vector<Trade>` buffers and map nodes (done by call counts); and all
  time shares.
- `unordered_map` is also the main source of L1 misses: 1.0 of the 2.03 per op (50%), against
  0.625 from the harness reading its op array, 0.28 from memcpy and other, and under 0.07 from
  the allocator and 0.04 from the matching loop.

### What to optimize first (ranked, with evidence)

Overlaps exist (the hash node allocation counts under both 1 and 2), so these shares do not
add up and none of them is a promised gain.

1. **Stop allocating on the hot path.** Evidence: allocator work is 256.6 Ir/op, 43% of
   everything collected and 46.5% of engine-only instructions, at 3.18 allocator calls per op;
   `_int_free`, `malloc` and `free` are the top three functions. Sources, all measured: 1.57
   calls per op for resting orders (the `Order` plus its hash node), 1.14 for `vector<Trade>`
   buffers (growth reallocations plus freeing the result), 0.48 for `std::map` level nodes.
   Direction: an object pool for `Order`, and a caller-supplied output buffer instead of a
   returned `vector<Trade>`. Strongest evidence of the five because it is measured twice (call
   counts and instruction share).
2. **Replace the `unordered_map` id index.** Evidence: 137 Ir/op including its node allocations
   (about 25% of engine instructions, about 29% of estimated time) and half of all L1 data
   misses (1.0 per op). The misses sit in the id lookups at the top of `submit_limit` (39% of all
   L1 read misses), `cancel` (8%), `submit_market` (7%) and `modify` (3%). Direction: a flat open-addressed table or a slot array with pooled orders, which also
   removes the node allocation counted in item 1.
3. **Fix the `vector<Trade>` result path.** Evidence: 127 Ir/op including buffer allocations
   (about 23% of engine instructions). Most of that is allocator work already counted in item 1,
   so doing item 1 captures most of it. Remaining own cost is 37.9 Ir/op of push_back and
   move logic.
4. **Rethink `std::map` price levels.** Evidence: 89 Ir/op including 0.48 node allocations per
   op (levels are created and destroyed constantly, since a level is erased the moment it
   empties), about 16% of engine instructions, and 1.4 simulated mispredicts per op in tree
   descent and rebalancing. Direction: a flat array of levels over the price band plus a
   best-price cursor. Lower priority than 1 and 2 because prices are only ever 90 to 110 in this
   workload; check that this does not just overfit the generator.
5. **Matching loop proper last.** Evidence: 99 Ir/op (about 18%), but it is the actual work and
   it contains the inlined calls to everything above. Revisit after 1 to 4.

### Caveats

- **Simulated, not hardware counters.** No `perf` here. Valgrind models L1 and last-level
  caches but not L2, so real L1 misses probably cost less than modeled (a P-core L2 absorbs many
  of them), and the simulator's branch predictor is weaker than the real one.
- **The harness inflates simulated LL misses.** 95.6% of the 0.653 LL misses per op come from
  `apply` reading the pre-generated op array (40 bytes per op, 208 MB, one new cache line per
  1.6 ops, no prefetching in the simulator). Real hardware prefetches this stream well. The
  engine's own LL misses are about 0.028 per op, so the 81,137-order book still fits the
  simulated 24 MB LL.
- **Harness code is in the collected region** (`apply` wrapper 43.4 Ir/op and `main` 17.7 Ir/op,
  about 10% of collected instructions). It is reported as a separate row, not as engine cost.
  Part of the `apply` cost is the price of returning a `vector<Trade>` by value.
- **Absolute cycles are not trustworthy.** The model gives about 312 cycles per op for the
  engine, but wall-clock measurement and an unknown, WSL2-reported clock make it impossible to
  validate here. Use the shares, not the cycle counts.
- Different book sizes change cache behavior but not instruction counts: 200k and 5M ops both
  give 596 Ir/op. D1 miss rate rose from 0.61% to 0.73% between them.

## Optimization 1: pool Orders, reuse the trade buffer

Change: `Order` objects come from an `OrderPool` (4096-slot chunks, free list threaded through
the unused `Order::next`, stable addresses, no per-order `new`/`delete` once the pool has grown
to the peak number of simultaneously resting orders). `submit_limit`, `submit_market` and
`modify` write into a caller-supplied `std::vector<Trade>` that is cleared and reused; the old
vector-returning functions remain as thin wrappers. The id index (`unordered_map`, now mapping to
`Order*`) and the `std::map` levels are untouched, as is `NaiveMatcher`. Under ASan the pool
poisons released slots, so a read of a released order is still reported (checked with a scratch
program).

Behavior is identical: the checksum is `002f8ec71a31eeb9` in all 10 runs below, the fuzz test
(6 seeds at default sizes, `OrderBook` driven through one long-lived reused buffer) passes in
Debug with ASan/UBSan and in Release, and trade and resting-order counts are unchanged.

### Latency and throughput (Release, pinned core 2, 5M ops, seed 1, 5 runs each, same session)

| Metric | Before: median (min to max) | After: median (min to max) | Change of median |
|---|---|---|---|
| p50 | 158 ns (146 to 166) | 135 ns (129 to 142) | -14.6% |
| p90 | 444 ns (416 to 465) | 292 ns (276 to 324) | -34.2% |
| p99 | 970 ns (910 to 999) | 583 ns (527 to 660) | -39.9% |
| p99.9 | 1,733 ns (1,703 to 6,954) | 1,081 ns (968 to 1,222) | -37.6% |
| Orders/sec | 3.59M (3.44M to 3.73M) | 4.54M (4.27M to 4.83M) | +26.4% |

For every metric the before range and the after range do not overlap, and each change is larger
than the spread within a run set (spread of throughput: about 8% before, 12% after). The one
before-run p99.9 of 6,954 ns is a WSL2 outlier; the median ignores it.

Compare only within a session. The baseline row was measured earlier the same day at 3.89M
ops/s with the same binary behavior; the "before" runs here, on the same code, gave a 3.59M
median, so machine state drifts by roughly 8% between sessions.

### Engine-only profile (Callgrind, same method as the baseline profile)

| | Before | After |
|---|---|---|
| Instructions per op | 596 | 374 (200k ops), 375 (5M ops) |
| Allocator calls per op | 3.35 (200k), 3.18 (5M) | 1.35 (200k), 1.27 (5M) |
| Allocator instructions per op | 257 | 104 |
| Simulated L1 data misses per op | 1.70 (200k), 2.03 (5M) | 1.51 (200k), 2.03 (5M) |

What still allocates (5M, per op): 0.78 calls for the id-index node (about 0.39 new and 0.39
delete, one pair per resting order) and 0.49 for `std::map` level nodes. Those are exactly the
two structures this change left alone. `vector<Trade>` and `Order` allocations are at zero.

Engine instruction share after the change (5M): `unordered_map` with its node allocations 37.7%,
matching loop 27.8%, `std::map` with its node allocations 26.0%, glue and other 6.1%,
`vector<Trade>` 1.8%. By the same cost model as the baseline profile (an estimate, not hardware
validated) the engine goes from about 312 to about 231 cycles per op, a 26% reduction, which
agrees with the measured throughput gain.

### Notes and surprises

- **Allocator calls fell to 1.3 per op, not the roughly 2 expected.** Only about 0.42 orders
  rest per op, so the id-index node costs about 0.39 new plus 0.39 delete per op. The earlier
  estimate counted one node allocation per op instead of per resting order.
- **Instructions fell 37% but throughput rose 26%.** Simulated L1 data misses per op did not
  move at 5M (2.03 before and after), and half of them are `unordered_map` lookups, which this
  change did not touch. Memory behavior of the id index is now a larger share of what is left.
- **The tail improved more than the median** (p99 -40%, p99.9 -38%, p50 -15%). Allocation cost
  is spiky (malloc slow paths, vector growth, free consolidation), so removing it helps the
  slow operations most.
- The pool never shrinks: its footprint stays at the peak number of simultaneously resting
  orders. That is the intended trade for no per-order heap traffic.
- The "before" runs use the baseline harness behavior (vector returned per op, allocated inside
  the timed region) and the "after" runs reuse one buffer, so the measured gain includes both
  halves of the change, as the task intended.
- Raw reports for the after-profile are in `docs/profiles/after_pool_*` (the `.callgrind` files
  are the raw profiles; regenerate the breakdowns with `tools/callgrind_breakdown.py FILE OPS
  --pooled`).

## Optimization 2: flat open-addressed id index

Change: `unordered_map<uint64_t, Order*>` is replaced by `IdIndex` (`include/lob/id_index.hpp`),
a flat open-addressed hash table. One contiguous 64-byte-aligned array of 16-byte
`{key, Order*}` slots, power-of-two capacity, linear probing, load factor strictly under 0.5,
backward-shift deletion (no tombstones). Hash: `((id ^ (id >> 32)) * golden) >> (64 - log2 cap)`,
one multiply, because `std::hash<uint64_t>` is the identity on libstdc++ and a power-of-two mask
would then cluster ids that share low bits (unordered_map hides that with a prime modulus, which
costs a division per lookup). The table is sized from an expected entry count passed to the
`OrderBook` constructor and never allocates while the book stays under that count; growing
(double and rehash) is a documented rare slow path with a `resize_count()` so a benchmark can
prove it did not run. The `std::map` levels and `NaiveMatcher` are untouched.

Rejected alternatives: `unordered_map` with `reserve` and pooled nodes (keeps bucket then node
chasing and the modulo); intrusive chaining through a new `Order` field (bigger `Order`, a miss
walks Orders); a `vector<Order*>` indexed directly by id (fastest here because the generator's ids
are dense, but wrong for sparse or client-chosen ids and would flatter the benchmark); tombstones
(this workload inserts and erases about 0.4 times per op, so chains would fill with dead entries
and force rehash spikes); Robin Hood, quadratic or double hashing, SIMD group probing (more
complexity or worse locality than plain linear probing at load under 0.5).

Behavior is identical: the checksum is `002f8ec71a31eeb9` in every run, the fuzz test passes at
default sizes in Debug with ASan/UBSan and in Release (trade counts unchanged), and 20 new tests
cover the table (collision chains, backward shift for every erase position including a chain that
wraps the end of the array, growth, no growth when presized, steady churn, strided keys, and a
randomized comparison with `std::unordered_map`) plus two `OrderBook` tests.

### Latency and throughput (Release, pinned core 2, 5M ops, seed 1, 5 runs each, same session)

| Metric | Before: median (min to max) | After: median (min to max) | Change of median |
|---|---|---|---|
| p50 | 121 ns (118 to 131) | 92 ns (87 to 100) | -24.0% |
| p90 | 266 ns (263 to 290) | 224 ns (186 to 234) | -15.8% |
| p99 | 532 ns (511 to 553) | 413 ns (368 to 428) | -22.4% |
| p99.9 | 990 ns (907 to 1,066) | 722 ns (640 to 779) | -27.1% |
| Orders/sec | 4.92M (4.77M to 5.21M) | 5.97M (5.75M to 6.35M) | +21.2% |

Ranges do not overlap for any metric, and the throughput spread within a set is about 9% before
and 10% after, so +21% is outside the noise. The id index was sized at 262,144 slots for 104,000
expected resting orders (81,137 actually rest at the end): 0 resizes in total, 0 in the measured
loop, in all 5 runs.

### Cross-check: interleaved A/B

The two sets above were taken minutes apart, and this machine's state moves (see the note below),
so the pre-change code (built from the previous commit with the Release flags and no profiling
hooks) was also run against the new code alternately, 6 pairs:

| Metric | Old: median (min to max) | New: median (min to max) | Change of median |
|---|---|---|---|
| p50 | 134 ns (121 to 138) | 94 ns (90 to 101) | -29.7% |
| p90 | 284 ns (256 to 293) | 206 ns (195 to 216) | -27.4% |
| p99 | 510 ns (469 to 550) | 356 ns (334 to 374) | -30.1% |
| p99.9 | 892 ns (846 to 1,231) | 592 ns (557 to 632) | -33.6% |
| Orders/sec | 4.67M (4.57M to 5.17M) | 6.10M (5.82M to 6.41M) | +30.6% |

The new code was faster in every one of the 6 pairs (throughput ratios 1.24 to 1.32). The
sequential figure (+21%) is the conservative one to quote; the interleaved figure is the more
reliable estimate of the gain.

### Engine-only profile (Callgrind) and whole-program Cachegrind

| | Before (previous commit) | After |
|---|---|---|
| Instructions per op | 374 (200k ops), 375 (5M ops) | 281 (200k), 284 (5M) |
| Allocator calls per op | 1.35 (200k), 1.27 (5M) | 0.52 (200k), 0.49 (5M) |
| Allocator instructions per op | 104 | 39 |
| Simulated L1 data misses per op | 1.51 (200k), 2.03 (5M) | 1.58 (200k), 1.65 (5M) |
| Id index own code, instructions per op (5M) | 66, plus about 65 for its node allocations | 31, no allocation |
| Id index L1 data misses per op (5M) | 0.98 | 0.91 |
| Simulated mispredicts per op (5M) | 5.30 | 4.49 |

Cachegrind, whole program (so it includes harness setup, which is why instructions per op are
higher than the engine-only figures): 5M run 920 to 819 instructions per measured op, D1 miss
rate 1.7% to 1.8%, last-level data miss rate 0.6% to 0.7%; 200k run 1,385 to 1,289 instructions
per op, D1 1.3% to 1.5%, LL 0.3% to 0.3%. The miss rates rise slightly because the denominator
(data references) fell more than the number of misses; misses per measured op fell from 6.15 to
5.43 at 5M and rose from 7.42 to 8.21 at 200k.

What still allocates (5M, per op): 0.49 calls for `std::map` level nodes, nothing else.

Engine instruction share after the change (5M): matching loop and book logic 37.5%, `std::map`
with its node allocations 35.5%, id index 12.0%, `vector<Trade>` 7.5%, glue and other 7.0%. By the
baseline cost model (an estimate, not hardware validated) the engine is about 181 cycles per op,
down from about 231: `std::map` operations plus level-node allocations about 36%, matching loop
about 31%, id index about 20%.

### Experiment (not committed): is the L1 miss count about the hash?

The expectation going in was about 1 L1 data miss per op, and the measurement was 1.65. The
id index still takes about 0.9 simulated misses per op because the multiply hash scatters
sequential ids across the 4 MB table, so each lookup lands on a different cache line, while the
generator mostly touches recent ids. To test that, the same table was run with an identity hash
(slot = id masked), which keeps sequential ids adjacent:

| | Mixed hash (committed) | Identity hash (experiment) |
|---|---|---|
| Simulated L1 data misses per op (5M) | 1.65 | 0.99 |
| Id index L1 misses per op | 0.91 | 0.27 |
| Instructions per op | 284 | 282 |
| Wall clock, 3 interleaved pairs | 5.60M, 5.84M, 6.18M ops/s | 5.95M, 5.70M, 6.44M ops/s |

The mechanism is confirmed, and it did not matter for speed: an L1 miss served by L2 costs on the
order of 14 cycles, about 0.6 fewer misses per op is under 10 cycles, and an op costs several
hundred cycles, so the wall-clock difference is below the noise. The identity hash is not adopted:
it is only safe for ids that happen to be dense and sequential (the strided-key test shows why
the mix exists), and it buys nothing measurable. Raw profile:
`docs/profiles/experiment_identity_hash_callgrind_5m.callgrind`.

### Notes and surprises

- **The machine has a fast mode.** An unrelated batch of 5 runs of the identity-hash binary gave
  8 to 12M ops/s (p50 about 48 ns) in 3 of 5 runs, double anything else seen, and the interleaved
  control a few minutes later did not reproduce it for either variant. So a 2x swing from machine
  state alone is possible here (frequency or scheduling on WSL2), and back-to-back sequential
  sets can be misleading. This task used interleaved A/B as a cross-check, and doing so for
  future optimizations is recommended.
- Instructions per op fell 24% (375 to 284); throughput rose 21% to 31%. The id index lost
  more than half of its own instructions (66 to 31 per op) and all of its allocation work.
- L1 misses per op fell at 5M (2.03 to 1.65) but not at 200k (1.51 to 1.58): with a small book the
  old node-based map kept its hot nodes close together, while the flat table spreads ids over a
  256 KB array. At realistic sizes the flat table wins.
- Memory trade: the table is 4 MB at 31% load for the 81k live orders. The 0.5 load limit is what
  keeps probe chains short, so some sparsity is the price.
- Simulated mispredicts per op fell from 5.30 to 4.49; the id index share fell from 1.36 to 0.69.
  Valgrind's predictor is crude, so treat this as a trend only.

### Next target

The profile now points at the `std::map` price levels. Together with their node allocations they
are 90.7 instructions per op (35.5% of engine instructions, about 36% of estimated time) and the
only remaining source of allocation (0.49 calls per op, because a level is created and destroyed
whenever it fills or empties). They also contribute 1.40 of the 4.49 simulated mispredicts per op
through tree descent and rebalancing. The matching loop itself is second (37.5% of instructions,
about 31% of estimated time) and contains the inlined map operations, so it should be revisited
after the levels. Candidate direction: a flat array of price levels indexed by tick offset, with
a best-price cursor, checking first that the price band assumption does not just overfit the
generator.

## Optimization 3: flat price-level array

Change: the `std::map` price levels are replaced by `PriceLevels` (`include/lob/price_levels.hpp`),
one per side. Prices in a window of W ticks starting at `base` index a contiguous array of
`PriceLevel {head, tail, totalQty}` (24 bytes, defined in `include/lob/price_level.hpp`). The
in-window test is a single unsigned compare, `uint64(price) - uint64(base) < W`, which is also right
at the ends of the int64 range. A bitmap with one bit per level and a cursor holding the best
non-empty index make "best price" an array read; when the best level empties, the next best is found
with `countl_zero` / `countr_zero` over bitmap words (at most W/64 word reads, typically one).
`base` and `W` are `OrderBook` constructor arguments (defaults 0 and 4096). The pool, `IdIndex` and
`NaiveMatcher` are untouched.

Prices outside the window still work, through a `std::map` per side used only for them. **That is a
slow path: it allocates a node per level and costs O(log n).** `best()` merges the two by comparing
the window's best price with the map's best price, so matching walks the levels of both in correct
price order; `depth()` merges the two sorted sequences. `OrderBook::out_of_window_orders()` counts
orders that rested out of window; while it is 0 the map has never been populated and none of the
fallback code has run. It was 0 in every measured region of every default run below.

Best-price scan versus bitmap: I chose the bitmap because scanning the level array for the next
non-empty level is O(W) every time the best level empties, which gets worse exactly as the window gets
sparser, the failure the wide-window runs are meant to expose. Rejected: a rebasing window (moves
every level, and still needs a fallback), a ring keyed by `price mod W` (aliases distant prices), a
sorted vector of levels (O(n) inserts), a hash map from price to level (flat, but no best-price
order), a two-level bitmap (only worth it for windows in the millions of ticks).

### Correctness evidence

- 103 tests pass in Debug with ASan/UBSan and in Release (73 before): 13 `PriceLevels` unit tests
  (including a randomized comparison with a `std::map` reference over windows of 0, 1, 63, 64, 65, 130
  and 300 ticks, windows not a multiple of 64, extreme and negative prices), 13 `OrderBook` window tests
  that run each scenario against `NaiveMatcher` in lockstep (sweeps crossing both window edges, best
  cursor after the best level empties, cancel of the last order in a level, orders exactly at
  `base - 1`, `base`, `base + W - 1` and `base + W`, out-of-window orders matching in-window ones,
  modify across the edge), and 4 new fuzz scenarios.
- Fuzz scenarios, each against `NaiveMatcher` with 6 seeds, comparing trades, cancel results, best
  prices, `total_qty_at` on probe prices and `depth()` ordering, with `check_invariants()` every 1000 ops:

  | Scenario | Setup | Out-of-window rests per op (guard) | Ops per seed, Debug / Release |
  |---|---|---|---|
  | in-window | band 90..110, window 0..4095 | 0 (must be exactly 0) | 40,000 / 250,000 |
  | window-edge | band 90..110, window 95..104 | 0.175 (> 0.08) | 10,000 / 62,500 |
  | all-fallback | same band, window width 0 | 0.383 (> 0.19) | 10,000 / 62,500 |
  | wide-range | band 1..5000, window 2000..2999 | 0.294 (> 0.15) | 20,000 / 125,000 |
  | far-outside | band 90..110 plus 5% of prices uniform in +-2^62 | 0.0141 (> 0.007) | 10,000 / 62,500 |

  The cancel and modify hit-rate guards (above 8%) pass in every scenario (16.9% to 18.2%). The
  window-edge and all-fallback scenarios run the same generated stream with different windows, and
  their trade counts are identical, as they must be.
  The generator gained an optional far-price mode (`far_price_pct`, off by default and drawing no
  random numbers when off, so every earlier stream and the baseline checksum are unchanged).
- Mutation check: three bugs injected into `price_levels.hpp` one at a time were all caught
  (window bound `<=` instead of `<`: ASan heap-buffer-overflow in `acquire`; best-price merge that
  ignores the fallback: 3 fuzz scenarios plus the boundary test fail; cursor not advanced when the best
  level empties: fuzz mismatches, then a hang). The hang prompted a 600 s per-test timeout in CMake.
- The checksum is `002f8ec71a31eeb9` in every default 5M-op run, and the bench produces the same
  checksum for any `--base` / `--window` on the same generated stream.

### Latency and throughput

Headline, 12 alternating-order A/B pairs on the default 5M-op workload, pinned core 2 (old = previous
commit built with the Release flags, new = this commit with the default 4096-tick window):

| Metric | Old: median (min to max) | New: median (min to max) | Change of median |
|---|---|---|---|
| p50 | 56 ns (55 to 59) | 47 ns (46 to 49) | -16.1% |
| p90 | 127 ns (120 to 159) | 90 ns (84 to 118) | -29.5% |
| p99 | 244 ns (217 to 290) | 195 ns (174 to 289) | -19.9% |
| p99.9 | 437 ns (397 to 488) | 384 ns (318 to 518) | -12.2% |
| Orders/sec | 10.22M (9.09M to 10.52M) | 11.81M (10.58M to 12.80M) | +15.5% |

The new code was faster in all 12 pairs; the paired throughput ratio has median 1.16 and range 1.05 to
1.34. That range is the honest uncertainty: the gain is real, and its size is somewhere around 5% to
30%, best estimate about 15%. Two other interleaved sets gave +20.0% (6 rounds, 3 variants) and +8.2%
(5 rounds, 4 variants, one pair at 0.78 when the machine dropped into its slow state), so a quote of
"about 15%" is not conservative or inflated, but anything finer would be.

Window size, 6 interleaved rounds with the old code for reference: old 8.86M ops/s, new with a 4096-tick
window 10.62M (+20.0%), new with a window that just fits (`--base 90 --window 21`) 10.40M (+17.4%). Per
round the tight window was 0.87 to 1.04 times the wide one, median 1.00. On this workload a sparse
window costs nothing measurable. The simulated profile is identical for the two windows (216
instructions and 1.63 L1 misses per op), because the 21 occupied levels sit in the same bitmap word
and the same 504 bytes of the array either way.

The sequential 5-run sets taken at the start of the task (before, p50 92 ns and 6.07M ops/s; after,
p50 52 ns and 9.60M ops/s, range 6.40M to 10.31M) look like a +58% gain. **That figure is not
trustworthy**: the machine was in its slow state for the "before" set and mostly in its fast state for
the "after" set, and the first "after" run (6.40M) shows the transition. It is not used anywhere above.

Re-measure of the whole history on one scale (5 interleaved rounds, four builds, medians), because the
earlier Log rows come from separate sessions in different machine states and cannot be compared with
this row:

| Version | p50 | p99 | p99.9 | Orders/sec | Step |
|---|---|---|---|---|---|
| Baseline (`std::map`, `unordered_map`, heap Orders) | 91 ns | 561 ns | 1,041 ns | 6.07M | |
| Pooled Orders, reused trade buffer | 82 ns | 385 ns | 684 ns | 7.20M | +18.6% |
| Flat id index | 57 ns | 257 ns | 454 ns | 9.71M | +34.8% |
| Flat price levels | 48 ns | 220 ns | 414 ns | 10.51M | +8.2% |

Overall about 1.7x on the baseline workload. The last step reads +8% here and +15.5% in the 12-pair run.

### Engine-only profile (Callgrind, same method as before)

| | Before (flat id index, `std::map` levels) | After (flat levels) |
|---|---|---|
| Instructions per op | 281 (200k ops), 284 (5M ops) | 213 (200k), 216 (5M) |
| Allocator calls per op | 0.52 (200k), 0.49 (5M) | 0.00, 0.00 |
| Allocator instructions per op | 39 | 0 |
| Simulated L1 data misses per op | 1.58 (200k), 1.65 (5M) | 1.56 (200k), 1.63 (5M) |
| Simulated mispredicts per op | 4.27 (200k), 4.49 (5M) | 2.73, 2.96 |
| Window of 21 ticks, 5M | | 216, 0.00, 1.63, 2.96 (identical) |

The engine no longer allocates per operation, but it is not quite zero: the raw profile
(`after_levels_callgrind_5m.callgrind`) records 36 allocator calls from the program in the 5M measured
ops (20 `operator new[]` and 16 `operator new`, which reach `malloc` 51 times in all). The 20
`operator new[]` calls, and the 5 `operator new` calls the profile attributes to a caller, come from
`OrderBook::rest`, where the order pool adds a 4096-slot chunk each time the book grows past its
previous peak (81,137 orders rest at the end of the run). That rounds to 0.00 calls per op. Price-level cost per op
(5M): `std::map` 51.9 own instructions plus 38.8 for its node allocations (90.7) became 20.5 for the
array and bitmap plus 1.4 for `empty()` checks on the unused fallback map (21.9). The matching loop and
book logic stayed at 96 (95 after), the id index at 31, the trade-vector logic at 19 to 25 (some
classification drift between categories of a few instructions). By the baseline cost model (an
estimate, not hardware validated) the engine drops from about 181 to about 124 cycles per op.

L1 misses did not move: they come from the id index (0.91 per op) and, outside the engine, from the
harness reading its op array (0.63 per op). Raw profiles are in `docs/profiles/after_levels_*`.

### Overfitting risk and what the wide-window runs show

The generator draws prices from 90 to 110, 21 adjacent ticks, so almost everything that makes a flat
array look good is built into the workload: the occupied levels share a few cache lines, the best
cursor never moves more than a few ticks, and the bitmap scan never leaves one 64-bit word. The
4096-tick window being as fast as the 21-tick window therefore says only that an empty tick costs
nothing, not that a sparse book is cheap. To test the parts the default workload cannot, `lob_latency`
now takes `--price-min` and `--price-max`; here are three interleaved rounds on a band of 1..2000
(levels spread over 2000 ticks; a window that misses it sees about 39 out-of-window rests per 100 ops):

| Window | Orders/sec (median of 3) | p50 | p99 | Out-of-window rests in the measured loop |
|---|---|---|---|---|
| 4096 ticks at base 0 (covers the band) | 10.58M | 47 ns | 240 ns | 0 |
| 21 ticks at base 90 (covers about 1% of it) | 7.73M | 71 ns | 356 ns | 1,931,854 |
| width 0 (everything through the fallback) | 7.87M | 71 ns | 332 ns | 1,946,698 |

- With a window that covers a spread-out band, speed holds (10.6M, against 11.8M on the narrow band),
  so scanning a sparse bitmap is cheap at W=4096, where a scan is at most 64 words.
- When the window misses the traffic the engine falls back to the old structure's behavior: about 26%
  slower and a 38% to 48% worse p99, plus a heap allocation per new level. All three produce the same checksum
  (`9e169e3f9cf3a289` for this band), so the fallback is correct, only slow.
- So the benefit depends on the window being chosen to cover where prices trade. A fixed window is a
  real limitation: prices drift, and nothing here recenters the window. A production version would need
  to recenter or at least alarm on `out_of_window_orders()`. I did not measure windows far larger than
  4096 (for example a million ticks, where a bitmap scan can reach thousands of words and a two-level
  bitmap would be needed), nor a book whose best level empties with the next one thousands of ticks
  away, which is the worst case for the scan.

### Next target

With allocation gone, the profile is flat: no single structure is left to remove. Engine instructions
per op (5M, 188 of 216 excluding the harness): matching loop and book logic 95 (51%), id index 31
(16%), trade-vector logic 25 (13%), price levels 21 (11%), other 16 (8%). The model puts the matching
loop at about 43% of estimated time and the id index at about 29%, the latter because of its 0.9 L1
misses per op, although the identity-hash experiment showed those misses barely move wall-clock time.
The most concrete lead is redundant probing: `submit_limit` probes the id index once to reject a
duplicate and again to insert, `cancel` finds and then erases, and each fill erases by id again. Fusing
those into single-probe operations would trim both the id-index instructions and the book logic. After
that, line-level profiling of `match_against` and `rest` (which are 87 and 42 instructions per op) is
the way to find what the remaining 95 matching-loop instructions are spent on.

## Replay tool (`lob_replay`)

Not a latency result. These numbers say the tool works and how fast it runs end to end. The events per second below include reading and parsing the file, matching on the `MatchingEngine`, and formatting, hashing and writing the trade log. `lob_latency` times only the engine, per operation. The two figures are not comparable.

Workload: `--generate million.events --events 1000000 --symbols 3 --seed 1`. The input file is 21,687,804 bytes (1,000,001 lines, one of them the header comment). The generator is the same `OrderGenerator` as the benchmarks (prices 90 to 110), with each new order assigned to one of 3 symbols.

| Run | Result |
|---|---|
| Plain replay 1, `--trades` file, pinned to core 2 | 0.356 s, 2,812,036 events/s |
| Plain replay 2, same, pinned to core 2 | 0.346 s, 2,888,967 events/s |
| `--verify` (every event also through one `NaiveMatcher` per symbol), not pinned | passed, 8.0 s, 124,563 events/s |

All three gave the same trade count (550,871) and the same trade log hash, `0xde0a019985dd119f`. The two plain runs wrote byte-for-byte identical trade logs (11,763,417 bytes, 550,871 lines). Other summary counts: 189,455 cancels and 75,982 modifies of an id that was not resting, 0 rejected orders, 0 resizes of the global id table, and 3303, 3461 and 3847 orders resting at the end on symbols 1, 2 and 3.

Caveats: two timed runs on WSL2, not interleaved, so the 2.81M and 2.89M figures only show the order of magnitude. This machine has a slow state and a fast state (see Optimization 2 and 3), and I did not control for it here. The `--verify` run was not pinned and its time is dominated by `NaiveMatcher`. The tool and its tests are described in README.md.

## Pipeline benchmark (`lob_pipeline`)

A producer thread pushes the pre-generated operations into an `SpscQueue`, and a matcher thread pops them and applies them to one `OrderBook` with a reused trade buffer. Exactly one thread ever touches the book. The workload is the same as `lob_latency` (default generator config, seed 1, 200,000 warm-up operations then 5,000,000 measured). The benchmark reports **matcher-side throughput** only: measured operations divided by the time from the end of the warm-up to the last operation processed. It does not measure how long an item spends in the queue, so it says nothing about queue latency.

Commands:

    cmake --build build-release -j
    ./build-release/bench/lob_pipeline --ops 5000000 --warmup 200000 --seed 1 --matcher-core 2 --producer-core 4
    python3 tools/pipeline_compare.py --rounds 7

The second command runs one variant (`--variant default|uncached|unpadded|batch32`). The third runs every variant plus `lob_latency` once per round, 7 rounds, rotating which one goes first, and prints medians, ranges and paired comparisons.

Machine and cores: Intel Core Ultra 9 185H, 22 logical cores, WSL2. The matcher thread is pinned to core 2 (SMT siblings 2-3), the same core `lob_latency` is pinned to. The producer thread is pinned to core 4 (siblings 4-5), a different physical core. The program checks the core count first: it refuses to run with fewer than 2 cores, or if the two cores are the same or do not exist, and prints a warning if they are SMT siblings of one physical core. It prints the cores each thread actually ran on at the start and the end (core 2 and core 4 in every run here). It refuses to run in a Debug build. Queue capacity is 1024 slots of 40-byte `Op`.

**Determinism.** For the same operations and seed, the pipeline gives the same checksum as `lob_latency`: `002f8ec71a31eeb9`, with 2,811,186 trades and 81,137 resting orders. All 105 runs below (three sets of 35) produced that one checksum. Putting a queue and a second thread in front of the book did not change any result.

### The four variants, interleaved, 7 rounds, three independent sets

Median of 7 rounds in M ops/s, with the min and max in brackets. "Paired" counts the rounds in which the variant beat the default measured in the same round, with the median of those per-round ratios (sets B and C; for set A, all 7 rounds had both the uncached and unpadded variants below the default and batch pop above it, read off the per-round lines).

| Variant | Set A | Set B | Set C | Paired, set B | Paired, set C |
|---|---|---|---|---|---|
| Default: cached counters, padded | 7.54 (6.87 to 8.44) | 7.57 (7.11 to 8.11) | 7.42 (7.05 to 7.90) | reference | reference |
| Uncached counters, padded | 6.46 (6.06 to 6.92) | 6.31 (6.06 to 6.46) | 6.32 (6.03 to 7.07) | 0/7 faster, x0.83 | 0/7 faster, x0.86 |
| Cached counters, unpadded | 6.63 (6.47 to 7.19) | 6.76 (6.38 to 7.10) | 6.55 (5.57 to 7.11) | 0/7 faster, x0.91 | 0/7 faster, x0.89 |
| Batch pop of 32 | 15.30 (13.54 to 15.59) | 15.11 (14.53 to 16.07) | 14.74 (13.70 to 15.29) | 7/7 faster, x1.99 | 7/7 faster, x1.99 |
| Single thread (`lob_latency`, same session) | 7.58 (6.87 to 7.67) | 6.80 (6.36 to 7.40) | 7.24 (6.60 to 7.88) | | |

The run-to-run spread of the default (max minus min, as a share of its median) was 20.8%, 13.2% and 11.4% in the three sets.

Which differences are larger than that spread:

- **Batch pop of 32: yes, clearly.** About twice the default (+103%, +100%, +99%), the ranges do not overlap in any set, and it was faster in 7 of 7 rounds in each of the three sets.
- **Uncached and unpadded: probably real, but about the same size as the noise.** Both were lower than the default in all 21 paired rounds across the three sets, by about 14% to 17% (uncached) and 9% to 12% (unpadded). But by the strict "ranges do not overlap" rule they separate from the default only in set B (the default's own spread is 11% to 21%). So I trust the direction (the sign never flipped in 21 rounds) and I do not trust the exact percentage.
- **Default pipeline against single thread: no difference I can claim.** The pipeline default was within about 10% of `lob_latency` in every set (single thread against default: +0.5%, -10.2%, -2.5%). `lob_latency` also pays about 25 ns per operation for its two timer calls and the pipeline does not, so the two are not the same harness and this is not a measure of queue overhead.

### Where the time goes: the matcher is the bottleneck, and that changes how to read the table

In the default variant the producer found the queue full about 1.75 million times in 5,000,000 measured operations (1,767,690, 1,747,790 and 1,857,075 in the three sets), and the matcher found it empty about 100 times (107, 102, 103). So the queue is nearly always full: the matcher is slower than the producer and the producer waits. The throughput above is therefore the matcher's, and the variant differences are about how well the matcher copes with a producer that is spinning on the queue, not about how fast the queue moves items in a balanced pipeline.

### Experiment (not committed): why does batch pop double the throughput?

Batch pop does one `release` store to `head` per 32 items instead of one per item. My hypothesis was that this matters so much because the producer, spinning on a full queue, keeps loading the `head` cache line, so each single-item pop has to win the line back to store to it. To test it without touching the consumer, I made a scratch copy of the benchmark in which the producer executes N pause instructions (instead of 1) after each failed push, and ran the default variant (single-item pops) interleaved with batch pop, 5 rounds:

| Variant | Throughput, median (min to max) | Producer found the queue full (median) |
|---|---|---|
| default, 1 pause per failed push (as committed) | 7.29M (6.95M to 7.78M) | 1,806,674 |
| default, 16 pauses per failed push | 12.82M (11.91M to 13.69M) | 178,728 |
| default, 64 pauses per failed push | 14.08M (13.40M to 14.44M) | 51,071 |
| default, 256 pauses per failed push | 14.88M (14.27M to 15.05M) | 12,673 |
| batch pop of 32, 1 pause per failed push | 15.05M (13.38M to 15.72M) | 150,448 |

With single-item pops and a producer that waits longer when the queue is full, the default reaches 14.9M, which is what batch pop reaches. So most of batch pop's gain here comes from stopping the consumer's `head` stores from fighting the producer's polling, not from anything about batching items. This is an artifact of the setup: the producer only copies pre-generated operations, so it is far faster than the matcher and is always waiting. A real producer that is slower than the matcher would not behave like this. The experiment code is not in the repo; it is the benchmark with the single `cpu_relax()` after a failed push in the producer loop replaced by a loop of N of them.

### Caveats

- One machine under WSL2, which has a slow state and a fast state (see Optimization 2 and 3). The single-thread number moved between 6.80M and 7.58M across the three sets. The sets are independent, and the paired view is what removes the drift common to one round.
- One queue capacity (1024), one workload, one pair of cores.
- Throughput of the matcher thread only. No queue latency, no tail, no end-to-end time per operation.
- The queue is checked by unit tests, a two-thread stress test (50,000,000 items in a Release build) and ThreadSanitizer (`-DLOB_TSAN=ON`). x86 is strongly ordered, so the stress test passes even with a missing acquire or release; ThreadSanitizer is what checks the memory orderings.


## NSE F&O replay

Does the engine, fed real exchange orders, produce the trades the exchange produced? This section answers that for a small real sample. It is a correctness and modelling check, not a speed result.

### Data

NSE's free sample of its historical F&O order and trade data ("Sample Files for F&O Order & Trade Data", FULL format): 300,000 order records and 300,000 trade records from 10 April 2024. The orders on real contracts cover 09:15:00 to 09:15:12 IST, the first 12 seconds of trading; the trade file runs on to 10:31 but only trades inside the order window are compared. Stock futures and stock options only: 28 stocks plus NSE's test symbol 151NSETEST, 2,210 contracts in all (2,209 real ones plus one test contract, which is left out everywhere). The data is NSE's and is not redistributed; it stays outside the repo.

### Method

1. `nse_convert` turns each order record into replay events with `lob/nse_events`: entry to LIMIT (MARKET if the market flag is set), modify to MODIFY, cancel to CANCEL. The event id is the NSE order number and each contract gets its own book. Prices were in integer paise for these results; since fc2251c they are 5-paise ticks (see "NSE replay speed" below), which gives the same match results. Pre-open records, spread and combination orders and stop-loss orders are skipped and counted, along with every later record of a skipped order.
2. `nse_compare` replays the same events through `MatchingEngine` in process, one book per contract, and matches the engine's trades with NSE's trades in the window by (contract, buy order number, sell order number): exact (same price and quantity), same pair with a different price or quantity, NSE-only, engine-only.
3. Each unmatched trade gets a likely cause from the record history of its two orders: the first cause in the list that applies, plus a count of every cause that applies.

### Match, before and after the IOC fix

NSE made 1,384 trades in the window. Percentages are of those 1,384.

| | Before (466c193) | After (d21aee0) |
|---|---|---|
| Exact: same pair, price and quantity | 242 (17.5%) | 1,213 (87.6%) |
| Same pair, different quantity (price never differs) | 3 (0.2%) | 8 (0.6%) |
| NSE trades the engine never produced | 1,139 (82.3%) | 163 (11.8%) |
| Engine trades NSE never produced | 667 (48.2%) | 110 (7.9%) |
| Engine trades in the window | 912 | 1,331 |

The fix: an IOC order is replayed as a LIMIT at its price followed at once by a CANCEL of the same id. Matching is single-threaded and deterministic, so nothing can arrive between the two events and the pair behaves exactly like IOC. Before it, IOC orders were skipped: their trades were missed, and the liquidity they took in NSE stayed in the engine's book, where later orders traded against it. NSE writes its own cancel of an IOC's unfilled rest into the order file (5,873 such records, all at the IOC's own time or within 1 ms); these are skipped and counted, since the replay has already removed the order.

### Causes of what is left (after the IOC fix)

NSE trades the engine missed:

| Cause | First that applies | Any that applies |
|---|---|---|
| One side is a spread or combination leg (skipped) | 99 | 99 |
| One side is a stop-loss order (skipped) | 6 | 7 |
| One side was partly filled in NSE before | 9 | 18 |
| One side was modified before the trade | 21 | 74 |
| One side traded with another order in the engine | 28 | 133 |
| Unexplained | 0 | 0 |

Engine trades NSE never produced:

| Cause | First that applies | Any that applies |
|---|---|---|
| In NSE the resting side was hit first by a skipped order (all 73 by a spread or combination order) | 73 | 73 |
| One side was already used up by other NSE trades | 37 | 110 |
| In NSE the incoming side traded with other orders | 0 | 65 |
| One side was modified or cancelled in NSE later, untraded | 0 | 36 |
| Unexplained | 0 | 0 |

Before the fix, 875 missed trades had an IOC order on one side, and 511 of the 574 engine-only trades whose resting side NSE had already filled were explained by an IOC order. Spread and combination orders are now the main gap, both directly (99 missed, 73 engine-only) and through the stale liquidity they leave in the engine's book.

### Finding: a modify sets the new open quantity

The spec does not say whether a modify's volume is the new total (filled part included), the new open quantity, or the change. Only two orders in the sample decide it, being modified after a partial fill and then filled again, and both trade more after the modify than a total would allow:

- Order ...24812 was filled 3,000, then modified with volume 7,500, then filled 7,500 more: 10,500 in all, above any volume it ever carried. A total would have left 4,500.
- Order ...19185 was filled 1,500, then modified with volume 1,500, then filled 1,500 more. A total would have left nothing.

So a modify sets the new open quantity, which is what `MatchingEngine::modify` takes, and the volume is passed through as is. An earlier reading took it as the total, from 44 of 45 records after a partial fill repeating the volume from before the fill, but a trader who resends the same size on every modify produces that pattern under either reading. Replaying modifies as totals (the order's engine fills subtracted) matched slightly worse: 1,209 exact, 8 different, 167 NSE-only, 113 engine-only. It was not committed.

### Rejected experiment: spread legs as IOC orders

Replaying each spread or combination leg as an IOC-style order at its own leg price, instead of skipping it, made things much worse: 1,019 exact (73.6%), 9 different, 356 NSE-only and 3,029 engine-only, with 4,057 engine trades against 1,213 exact before. It was an approximation in any case: NSE executes the legs of such an order together or not at all, while here each leg trades on its own. The thousands of extra trades fit that: legs trading alone where NSE, needing every leg to fill, traded none. Not committed. Modelling all-or-none legs is the next thing to test.

### Throughput

Not reported. Three sets of three `lob_replay` runs on the converted file (276,492 events, Release, pinned to core 2) did not agree with each other on WSL2, so no figure is given. Such a figure would include parsing and trade log output and would not be comparable to `lob_latency` in any case.

### Caveats

- The first 12 seconds of one day, stock F&O only. Index derivatives and the cash market are not covered.
- Matching by order numbers needs both orders in the order file. All 1,384 trades in the window have both.
- The causes are labels from the record history, not proofs; one difference early on can leave the engine's book different from NSE's for the rest of the window.

## NSE replay speed

Measured with `nse_replay_bench` (6b36be8), which parses and converts the whole NSE order file into memory first and then times only the `MatchingEngine` calls over its 276,492 events, after one untimed warm-up run. Release, pinned to core 2, WSL2.

The hypothesis was that the engine was slow on this data because its prices miss the price window. They did. In paise every book's window was [0, 4096), so it held only option prices under 40.96 rupees, and 58.6% of the orders that came to rest (131,803 of 224,870) took the `std::map` fallback, 100% on the four busiest futures. Every order and trade price in the sample is a multiple of 5 paise (299,942 non-zero limit prices, 246 trigger prices, 300,000 trade prices, no exception), so the fix (fc2251c) does two things. It replays prices in 5-paise ticks, and it centres each contract's window on that contract's first limit price (`MatchingEngine::add_symbol`, `centre_new_window`). `nse_compare` still gives exactly 1,213 / 8 / 163 / 110 with a byte-identical report. `lob_latency` still prints checksum 002f8ec71a31eeb9 and the synthetic replay still gives hash 0xde0a019985dd119f.

The fallback share fell to 6.2% (13,976 of 224,870), not to near 0. A contract's first limit price is often a far-off order. SHREECEM's 26000 CE call, for one, is centred on Rs 2.50 (tick 50) and 99.9% of its rests miss, and the SIEMENS and HDFCAMC futures miss 79% to 94%.

The fix did not make the replay faster. Interleaved A/B, the commit-A binary against fc2251c, each run one process with 5 timed runs (its median shown), the order alternating:

| Pair | First | Before (6b36be8), events/s | After (fc2251c), events/s | After / before |
|---|---|---|---|---|
| 1 | before | 1,044,794 | 574,233 | 0.550 |
| 2 | after | 689,292 | 817,709 | 1.186 |
| 3 | before | 711,954 | 848,826 | 1.192 |
| 4 | after | 1,085,990 | 808,453 | 0.744 |
| 5 | before | 990,098 | 543,359 | 0.549 |
| 6 | after | 921,444 | 844,528 | 0.917 |
| 7 | before | 1,186,352 | 767,626 | 0.647 |
| 8 | after | 648,726 | 435,622 | 0.672 |

Median before 955,771 events/s, median after 788,040 events/s. The paired ratio runs from 0.549 to 1.192, and the new code won 2 of the 8 pairs. Both are noisy (before ranges from 648,726 to 1,186,352), but most pairs say the fix is slower here.

### Experiment (not committed): window size

Same bench at fc2251c, with the window size set from an environment variable, 3 rounds of each size in turn:

| Window (ticks) | Median of 5 runs, events/s, rounds 1 to 3 | Orders resting outside the window | Peak RSS |
|---|---|---|---|
| 4096 | 717,935 / 526,271 / 502,232 | 13,976 (6.2%) | 1.05 GiB |
| 1024 | 1,456,922 / 1,415,586 / 1,382,621 | 58,320 (25.9%) | 0.74 GiB |
| 256 | 1,420,321 / 1,416,051 / 1,428,428 | 132,523 (58.9%) | 0.67 GiB |
| 64 | 1,329,102 / 1,311,721 / 1,031,329 | 184,246 (81.9%) | 0.65 GiB |

A smaller window is about twice as fast even though far more orders fall back. Each book allocates and zeroes 2 x 4,096 levels of 24 bytes (196 KB). With 2,206 books that is about 434 MB per run, and it happens inside the timed loop as each contract first appears. Cachegrind (warm-up plus one run, parsing included) puts `OrderBook::OrderBook` first by last-level cache misses: 18.1M of them at 4,096 ticks and 7.9M at 1,024. The old code paid the same construction cost. Why the centred 4,096 window is slower than the old one with the same allocation is not settled. A likely reason is that the old code never touched those arrays after zeroing them, while now each event reads and writes cold lines scattered over that 434 MB, where a contract's few `std::map` nodes sat close together. Cachegrind models no TLB, so this is not measured. For many small books, the window's size, not just its place, decides the speed.

Caveats: WSL2, one machine, one 12-second sample. In the runs above book construction is inside the timed region in both versions; the next part times it apart.

### Creation and matching timed apart

`nse_replay_bench` now creates every contract's book before the matching loop, with `add_symbol` (2,206 books, each centred on its contract's first limit price with quantity above 0), and times creation and matching separately. 6b36be8's own binary cannot report matching alone, because it creates each book inside the loop. So `--old-layout` replays the way 6b36be8 did, with prices in paise and every window at [0, 4096), and the books are created first in the same way. It reproduces 6b36be8 exactly: the same 131,803 out-of-window rests and the same trades and checksum (cfa8de4dfe7a3483). Interleaved, 8 pairs, the order alternating, each run one process with 5 timed runs (medians shown):

| Pair | First | Old layout, matching events/s | Centred, matching events/s | Centred / old | Creation ms, old / centred |
|---|---|---|---|---|---|
| 1 | old | 1,726,447 | 1,070,511 | 0.620 | 67.57 / 73.49 |
| 2 | centred | 1,686,248 | 1,223,637 | 0.726 | 64.66 / 77.42 |
| 3 | old | 1,613,907 | 757,839 | 0.470 | 69.23 / 139.64 |
| 4 | centred | 1,552,351 | 1,223,832 | 0.788 | 72.44 / 75.69 |
| 5 | old | 1,516,828 | 1,047,669 | 0.691 | 69.31 / 83.38 |
| 6 | centred | 1,364,673 | 1,213,847 | 0.889 | 70.35 / 68.40 |
| 7 | old | 1,529,138 | 1,166,788 | 0.763 | 68.03 / 72.71 |
| 8 | centred | 1,170,456 | 1,081,845 | 0.924 | 72.20 / 66.66 |

Matching median: old layout 1,540,745 events/s, centred 1,124,317 events/s. The paired ratio runs from 0.470 to 0.924, and the centred window won none of the 8 pairs. Creation takes about the same time in both (median 69.27 ms old, 74.59 ms centred), since both allocate and zero the same arrays. So excluding creation does not rescue the centred window: on this data, matching itself is slower with most orders in the window than with most of them in `std::map`.

Cachegrind does not see it. Over one warm-up and one run of each layout (parsing and creation identical), the centred layout executes 97,478,664 fewer instructions (about 350 per event, mostly `std::map` insert, erase and rebalancing that no longer happen) and has slightly fewer simulated D1 misses (55.4M against 56.3M) and last-level misses (36.7M against 37.0M). Whatever makes it slower is outside what Cachegrind models. It models no TLB, no page walks and no prefetching. The level arrays put each contract's levels in its own 196 KB block, so the events of 2,206 books are spread over about 434 MB, while a book's few `std::map` nodes are small and sit close together. TLB misses are the leading suspect, but they are not measured: `perf` is not available under this WSL2, and transparent huge pages are already set to `always` (running with `GLIBC_TUNABLES=glibc.malloc.hugetlb=1` gave 1,144,148 events/s against 1,244,549 without it, one run each, no clear change). The cause is open.

### Experiment (not committed): level arrays that cost nothing until touched

The idea was that a window's level array is mostly never used, so its memory should not be paid for. That is safe because an all-zero `PriceLevel` is exactly an empty level (head and tail nullptr, which is all-zero bits on x86-64 and AArch64 Linux, totalQty 0), and `PriceLevel` is a trivially destructible aggregate, so it is an implicit-lifetime type and zeroed storage holds valid levels without a constructor call. Default-init instead of value-init does not help: `PriceLevel`'s default member initializers zero it either way.

- `calloc`: no change (peak RSS 1,096,568 KiB, as before). Each side's array is 98 KB, below glibc's mmap threshold, so it comes from the heap and `calloc` zeroes it with a memset like the vector did.
- Anonymous `mmap` per array: the kernel zero-fills a page on first touch, so untouched pages are never mapped. Peak RSS fell from 1,096,568 KiB to 707,916 KiB.

Interleaved against the committed `std::vector` arrays, 8 pairs in each layout, the order alternating:

| Layout | Creation ms, median (vector / mmap) | Matching events/s, median (vector / mmap) | Matching ratio mmap / vector | Pairs mmap won on matching |
|---|---|---|---|---|
| Centred | 68.87 / 20.94 | 1,194,085 / 1,012,848 | 0.784 to 0.911 | 0 of 8 |
| Old (paise, windows at 0) | 66.81 / 20.36 | 1,615,770 / 1,290,333 | 0.698 to 0.858 | 0 of 8 |

`mmap` cut creation by about 48 ms, but matching got slower in all 16 pairs. The page faults that `mmap` avoids at creation happen instead on the first touch of each page during matching, and each fault costs more than zeroing the page did. Per centred run the total is about 300 ms either way (68.87 ms plus 276,492 events at 1,194,085 per second, against 20.94 ms plus 276,492 at 1,012,848), a difference of about 2%, inside the noise. It moves the cost rather than removing it, so it was not committed, and `PriceLevels` is unchanged.

Result so far: centring each contract's window keeps the trades identical and cuts the out-of-window share from 58.6% to 6.2%, but on this sample of 2,206 small books it makes matching slower, not faster, with the cause not yet measured.
