// Every figure on the Results tab, with where it comes from. Nothing here is measured by the site.
// data.test.ts checks each `quote` against the file it names, that every number of a figure is in
// its quote, and that every number written anywhere in this file appears in README.md or
// docs/RESULTS.md. Change a number here only after it changes there.

export type Doc = 'README.md' | 'docs/RESULTS.md';

export interface Source {
  doc: Doc;
  section: string;
  quote: string; // copied from the doc, character for character
}

// a. Optimization steps. Throughput and latency from the interleaved re-measure (README Results
// table). Instructions and allocator calls per order from Callgrind at 5M ops, engine only.
export interface Version {
  name: string;
  short: string;
  ordersPerSec: number; // millions
  p50: number; // ns
  p99: number;
  p999: number;
  latency: Source;
  instructions: number; // per order
  allocCalls: number; // per order
  profile: Source;
}

const BASE_ROW = {
  doc: 'README.md',
  section: 'Results',
} as const;

export const VERSIONS: Version[] = [
  {
    name: 'Baseline: std::map levels, unordered_map ids, heap orders',
    short: 'Baseline',
    ordersPerSec: 6.07,
    p50: 91,
    p99: 561,
    p999: 1041,
    latency: { ...BASE_ROW, quote: '| Baseline (`std::map`, `unordered_map`, heap orders) | 91 ns | 561 ns | 1,041 ns | 6.07M |' },
    instructions: 596,
    allocCalls: 3.18,
    profile: {
      doc: 'docs/RESULTS.md',
      section: 'Optimization 1, engine-only profile',
      quote: '| Instructions per op | 596 | 374 (200k ops), 375 (5M ops) |\n| Allocator calls per op | 3.35 (200k), 3.18 (5M) | 1.35 (200k), 1.27 (5M) |',
    },
  },
  {
    name: 'Pooled orders, reused trade buffer',
    short: 'Pooled orders',
    ordersPerSec: 7.2,
    p50: 82,
    p99: 385,
    p999: 684,
    latency: { ...BASE_ROW, quote: '| Pooled orders, reused trade buffer | 82 ns | 385 ns | 684 ns | 7.20M |' },
    instructions: 375,
    allocCalls: 1.27,
    profile: {
      doc: 'docs/RESULTS.md',
      section: 'Optimization 1, engine-only profile',
      quote: '| Instructions per op | 596 | 374 (200k ops), 375 (5M ops) |\n| Allocator calls per op | 3.35 (200k), 3.18 (5M) | 1.35 (200k), 1.27 (5M) |',
    },
  },
  {
    name: 'Flat open-addressed id index',
    short: 'Flat id index',
    ordersPerSec: 9.71,
    p50: 57,
    p99: 257,
    p999: 454,
    latency: { ...BASE_ROW, quote: '| Flat id index | 57 ns | 257 ns | 454 ns | 9.71M |' },
    instructions: 284,
    allocCalls: 0.49,
    profile: {
      doc: 'docs/RESULTS.md',
      section: 'Optimization 2, engine-only profile',
      quote: '| Instructions per op | 374 (200k ops), 375 (5M ops) | 281 (200k), 284 (5M) |\n| Allocator calls per op | 1.35 (200k), 1.27 (5M) | 0.52 (200k), 0.49 (5M) |',
    },
  },
  {
    name: 'Flat price-level array',
    short: 'Flat price levels',
    ordersPerSec: 10.51,
    p50: 48,
    p99: 220,
    p999: 414,
    latency: { ...BASE_ROW, quote: '| Flat price levels | 48 ns | 220 ns | 414 ns | 10.51M |' },
    instructions: 216,
    allocCalls: 0,
    profile: {
      doc: 'docs/RESULTS.md',
      section: 'Optimization 3, engine-only profile',
      quote: '| Instructions per op | 281 (200k ops), 284 (5M ops) | 213 (200k), 216 (5M) |\n| Allocator calls per op | 0.52 (200k), 0.49 (5M) | 0.00, 0.00 |',
    },
  },
];

export const STEPS_TEXT = {
  title: 'Taking allocation and pointer chasing out of the hot path took throughput from 6.07M to 10.51M orders per second.',
  caption:
    'Orders per second from the README table: 5,000,000 operations, seed 1, one pinned core, the four versions measured interleaved (median of 5 rounds). Instructions and allocator calls per order are from Callgrind over the engine alone at 5M operations (docs/RESULTS.md). The 10.51M rests on a synthetic workload whose prices sit on 21 adjacent ticks.',
};

export const LATENCY_TEXT = {
  title: 'The tail improved most: p99 went from 561 ns to 220 ns and p99.9 from 1,041 ns to 414 ns, while p50 went from 91 ns to 48 ns.',
  caption:
    'Per-operation latency percentiles from the same interleaved run as the throughput (README Results table). Each operation is timed on its own with steady_clock, so the figures include the timer. WSL2 timings are noisy; treat differences of a few percent as noise.',
};

// c. NSE replay, before and after the IOC fix. Percentages are of the 1,384 NSE trades.
export interface MatchCounts {
  label: string;
  commit: string;
  exact: number;
  different: number;
  missed: number;
  extra: number;
}

export const NSE_TRADES = 1384;

export const NSE_MATCH: { before: MatchCounts; after: MatchCounts; source: Source } = {
  before: { label: 'Before the IOC fix', commit: '466c193', exact: 242, different: 3, missed: 1139, extra: 667 },
  after: { label: 'After the IOC fix', commit: 'd21aee0', exact: 1213, different: 8, missed: 163, extra: 110 },
  source: {
    doc: 'docs/RESULTS.md',
    section: 'NSE F&O replay, Match, before and after the IOC fix',
    quote:
      '| Exact: same pair, price and quantity | 242 (17.5%) | 1,213 (87.6%) |\n| Same pair, different quantity (price never differs) | 3 (0.2%) | 8 (0.6%) |\n| NSE trades the engine never produced | 1,139 (82.3%) | 163 (11.8%) |\n| Engine trades NSE never produced | 667 (48.2%) | 110 (7.9%) |',
  },
};

export const NSE_TOTAL_SOURCE: Source = {
  doc: 'docs/RESULTS.md',
  section: 'NSE F&O replay, Match, before and after the IOC fix',
  quote: 'NSE made 1,384 trades in the window.',
};

export const NSE_TEXT = {
  title: 'Replaying IOC orders as a limit plus an immediate cancel took exact matches from 242 to 1,213 of the 1,384 real NSE trades.',
  caption:
    "NSE's free F&O sample: the first 12 seconds of trading on 10 April 2024, stock futures and options only. Trades are matched by contract, buy order number and sell order number. Before the fix, IOC orders were skipped, so their trades were missed and the liquidity they took stayed in the engine's book. Extra trades are engine trades NSE never made, so they sit outside the 1,384. Source: docs/RESULTS.md, NSE F&O replay.",
};

// d. What is left after the IOC fix: the first cause that applies to each unmatched trade.
export interface Cause {
  label: string;
  group: 'spread' | 'stop' | 'drift';
  count: number;
}

export const MISSED_CAUSES: Cause[] = [
  { label: 'Spread or combination leg (not modelled)', group: 'spread', count: 99 },
  { label: 'Stop-loss order (not modelled)', group: 'stop', count: 6 },
  { label: 'Book drift: traded with another order in the engine', group: 'drift', count: 28 },
  { label: 'Book drift: modified before the trade', group: 'drift', count: 21 },
  { label: 'Book drift: partly filled in NSE before', group: 'drift', count: 9 },
];

export const MISSED_SOURCE: Source = {
  doc: 'docs/RESULTS.md',
  section: 'NSE F&O replay, Causes of what is left',
  quote:
    '| One side is a spread or combination leg (skipped) | 99 | 99 |\n| One side is a stop-loss order (skipped) | 6 | 7 |\n| One side was partly filled in NSE before | 9 | 18 |\n| One side was modified before the trade | 21 | 74 |\n| One side traded with another order in the engine | 28 | 133 |',
};

export const EXTRA_CAUSES: Cause[] = [
  { label: 'Resting side was hit first in NSE by a spread order', group: 'spread', count: 73 },
  { label: 'Book drift: one side already used up by other NSE trades', group: 'drift', count: 37 },
];

export const EXTRA_SOURCE: Source = {
  doc: 'docs/RESULTS.md',
  section: 'NSE F&O replay, Causes of what is left',
  quote:
    '| In NSE the resting side was hit first by a skipped order (all 73 by a spread or combination order) | 73 | 73 |\n| One side was already used up by other NSE trades | 37 | 110 |',
};

export const LEFT_TEXT = {
  title: 'Spread orders are most of what is left: 99 of the 163 missed trades and 73 of the 110 extra ones.',
  caption:
    "Each unmatched trade is counted once, under the first cause that applies; none is unexplained. Spread and stop-loss orders are skipped because the engine does not model them. Book drift means one earlier difference left the engine's book unlike NSE's. The causes are labels from each order's record history, not proofs. Source: docs/RESULTS.md, Causes of what is left.",
};

// e. Real data reversed a synthetic result.
export const WINDOWS = {
  fallbackBefore: 58.6,
  fallbackAfter: 6.2,
  fallbackSource: {
    doc: 'docs/RESULTS.md',
    section: 'NSE replay speed',
    quote: 'cuts the out-of-window share from 58.6% to 6.2%',
  } as Source,
  matchingBefore: 1540745, // events per second, median of 8 interleaved pairs
  matchingAfter: 1124317,
  matchingSource: {
    doc: 'docs/RESULTS.md',
    section: 'NSE replay speed, Creation and matching timed apart',
    quote: 'Matching median: old layout 1,540,745 events/s, centred 1,124,317 events/s.',
  } as Source,
};

export const WINDOWS_TEXT = {
  title: 'Real data reversed a synthetic result: centring each price window cut the slow fallback from 58.6% to 6.2% of resting orders, yet matching got slower.',
  caption:
    "On the synthetic workload the flat price-level array was a clear win. On NSE's sample, with 2,206 small books, centring each book's window on its first price kept the trades identical and moved most orders off the std::map fallback, but matching fell from 1,540,745 to 1,124,317 events per second (median of 8 interleaved pairs; the centred layout won none of them). The cause is not measured. Cachegrind shows fewer instructions and slightly fewer cache misses, and it models no TLB; TLB misses across the many level arrays are the leading guess, but perf is not available under this WSL2. Source: docs/RESULTS.md, NSE replay speed.",
};

// f. How correctness is checked. Plain list, no figures beyond the ones above.
export const CHECKS: { name: string; text: string }[] = [
  {
    name: 'Unit and scenario tests',
    text: 'GoogleTest suites for the order book, price levels, id index, order pool, replay, NSE parsing and the queue, run in Debug and Release.',
  },
  {
    name: 'Differential fuzzing',
    text: 'Random order streams go through the engine and NaiveMatcher, a simple reference matcher, comparing trades, cancel results, best prices and depth, with invariant checks along the way.',
  },
  {
    name: 'Sanitizers',
    text: 'The Debug build runs every test under AddressSanitizer and UndefinedBehaviorSanitizer; the queue is also checked with ThreadSanitizer.',
  },
  {
    name: 'Same answer in the browser',
    text: 'The WebAssembly build reproduces the native lob_latency checksum and the replay hashes.',
  },
  {
    name: 'NSE, trade by trade',
    text: "Real NSE orders are replayed and every engine trade is matched against NSE's own trade file: 1,213 of 1,384 exactly.",
  },
];

export const FOOTNOTE = {
  text: 'Measured on an Intel Core Ultra 9 185H under WSL2, Release build (-O3), one thread pinned to a core. WSL2 timings are noisy and the machine switches between a slow and a fast state, so the versions were measured interleaved, and differences of a few percent are noise.',
  source: {
    doc: 'README.md',
    section: 'Results',
    quote: 'on an Intel Core Ultra 9 185H under WSL2',
  } as Source,
};

export const NSE_SAMPLE_PAGE = 'https://www.nseindia.com/static/market-data/eod-historical-data-subscription';
