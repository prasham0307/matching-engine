// Types for the Emscripten module built from web/bindings.cpp (src/wasm/lob.mjs). Kept by hand,
// in step with the EMSCRIPTEN_BINDINGS block there.

export type Side = 'buy' | 'sell';

export interface Trade {
  maker: number;
  taker: number;
  price: number;
  qty: number;
}

export interface QueuedOrder {
  id: number;
  qty: number;
  remaining: number;
  seq: number;
}

export interface Level {
  price: number;
  totalQty: number;
  orders: QueuedOrder[];
}

export interface LevelTotal {
  price: number;
  totalQty: number;
}

interface Deletable {
  delete(): void;
}

export interface Engine extends Deletable {
  submitLimit(symbol: number, id: number, side: Side, price: number, qty: number): Trade[];
  submitMarket(symbol: number, id: number, side: Side, qty: number): Trade[];
  cancel(id: number): boolean;
  modify(id: number, price: number, qty: number): boolean;
  addSymbol(symbol: number, windowBase: number): boolean;
  lastTrades(): Trade[];
  bestBid(symbol: number): number | null;
  bestAsk(symbol: number): number | null;
  depth(symbol: number, side: Side): Level[];
  // The best maxLevels levels without their queues: cheap on a large book.
  levels(symbol: number, side: Side, maxLevels: number): LevelTotal[];
  symbols(): number[];
  symbolOf(id: number): number | null;
  restingOrders(): number;
}

export interface NaiveMatcher extends Deletable {
  submitLimit(id: number, side: Side, price: number, qty: number): Trade[];
  submitMarket(id: number, side: Side, qty: number): Trade[];
  cancel(id: number): boolean;
  modify(id: number, price: number, qty: number): boolean;
  lastTrades(): Trade[];
  bestBid(): number | null;
  bestAsk(): number | null;
  depth(side: Side): Level[];
  restingOrders(): number;
}

export interface GeneratedOp {
  kind: 'limit' | 'market' | 'cancel' | 'modify';
  id: number;
  side: Side;
  price: number;
  qty: number;
}

export interface Generator extends Deletable {
  next(): GeneratedOp;
}

export interface ReplayResult {
  ok: boolean;
  message: string;
  line: number;
  events: number;
  trades: number;
  hash: string;
  log: string;
}

export interface NseEvents {
  count: number;
  kind: Uint8Array; // 0 limit, 1 market, 2 cancel, 3 modify
  side: Uint8Array; // 0 buy, 1 sell
  symbol: Uint32Array;
  id: Float64Array;
  price: Float64Array; // 5-paise ticks
  qty: Uint32Array;
}

export type NseConvertResult =
  | { ok: false; error: string }
  | {
      ok: true;
      records: number;
      events: NseEvents;
      skipped: Record<string, number>;
      contracts: (string | null)[];
      tickPaise: number;
    };

export interface LobModule {
  Engine: new () => Engine;
  NaiveMatcher: new () => NaiveMatcher;
  Generator: new (seed: number) => Generator;
  runWorkload(ops: number, warmup: number, seed: number): { checksum: string; trades: number; resting: number; ms: number };
  generateEvents(events: number, symbols: number, seed: number): string;
  replayText(text: string, wantLog: boolean): ReplayResult;
  nseConvert(bytes: Uint8Array | string): NseConvertResult;
}
