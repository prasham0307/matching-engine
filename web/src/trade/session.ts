import type { Engine, Level, LobModule, NaiveMatcher, Side, Trade } from '../lob';

// State behind the Trade tab: one engine book (symbol 1), an optional NaiveMatcher that receives
// every action as a cross-check, the trade tape and the text describing the latest action.
// Plain TypeScript, no React, so it can be tested directly against the WASM build.

export const SYMBOL = 1;
export const MIN_PRICE = 1;
export const MAX_PRICE = 1_000_000;
export const MAX_QTY = 1_000_000;
export const RANDOM_SEED = 1;
export const RANDOM_BATCH = 20;
export const RANDOM_EMPTY_MID = 100; // where random orders centre when the book is empty
export const RANDOM_MAX_QTY = 20;

// A small seeded generator (mulberry32), so random batches repeat exactly after every reset.
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// lob_demo's `scenario quiz` continues ids from 20, so its example order (buy 8 at 102) is #20.
export const EXAMPLE_NEXT_ID = 20;

export type Action =
  | { kind: 'limit'; id: number; side: Side; price: number; qty: number }
  | { kind: 'market'; id: number; side: Side; qty: number }
  | { kind: 'cancel'; id: number }
  | { kind: 'modify'; id: number; price: number; qty: number };

export interface TapeTrade extends Trade {
  seq: number; // 1 for the first trade since the last reset
  takerSide: Side;
}

export type VerifyState =
  | { status: 'off' }
  | { status: 'agree'; checked: number }
  | { status: 'mismatch'; message: string };

export interface RestingOrder {
  id: number;
  side: Side;
  price: number;
  qty: number;
  remaining: number;
  position: number; // 1 = front of its level's queue
  queueLength: number;
}

// The example book from lob_demo's `scenario quiz` and the README, in the same submit order.
export const EXAMPLE_BOOK: Action[] = [
  { kind: 'limit', id: 3, side: 'sell', price: 103, qty: 4 },
  { kind: 'limit', id: 2, side: 'sell', price: 102, qty: 6 },
  { kind: 'limit', id: 1, side: 'sell', price: 101, qty: 3 },
  { kind: 'limit', id: 4, side: 'sell', price: 101, qty: 2 },
  { kind: 'limit', id: 11, side: 'buy', price: 100, qty: 5 },
  { kind: 'limit', id: 12, side: 'buy', price: 100, qty: 3 },
  { kind: 'limit', id: 13, side: 'buy', price: 99, qty: 10 },
];

// ---- Form validation ----

export interface OrderForm {
  side: Side;
  type: 'limit' | 'market';
  price: string;
  qty: string;
}

export interface FormErrors {
  price?: string;
  qty?: string;
}

const WHOLE = /^\d+$/;

export function validateQty(text: string): string | undefined {
  const t = text.trim();
  if (t === '') return 'Enter a quantity.';
  if (!WHOLE.test(t) || Number(t) <= 0) return 'Quantity must be a whole number above 0.';
  if (Number(t) > MAX_QTY) return 'Quantity can be at most 1,000,000.';
  return undefined;
}

export function validatePrice(text: string): string | undefined {
  const t = text.trim();
  if (t === '') return 'A limit order needs a price.';
  if (!WHOLE.test(t) || Number(t) < MIN_PRICE) return 'Price must be a whole number of ticks, 1 or more.';
  if (Number(t) > MAX_PRICE) return 'Price can be at most 1,000,000.';
  return undefined;
}

export function validateForm(f: OrderForm): FormErrors {
  const errors: FormErrors = {};
  const qty = validateQty(f.qty);
  if (qty) errors.qty = qty;
  if (f.type === 'limit') {
    const price = validatePrice(f.price);
    if (price) errors.price = price;
  }
  return errors;
}

// ---- Text ----

const opposite = (side: Side): Side => (side === 'buy' ? 'sell' : 'buy');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// "5 at 101 and 3 at 102": fills grouped by consecutive price, in the order they happened.
export function describeFills(trades: Trade[]): string {
  const groups: { price: number; qty: number }[] = [];
  for (const t of trades) {
    const last = groups[groups.length - 1];
    if (last && last.price === t.price) last.qty += t.qty;
    else groups.push({ price: t.price, qty: t.qty });
  }
  return joinList(groups.map((g) => `${g.qty} at ${g.price}`));
}

export function describeAction(a: Action): string {
  switch (a.kind) {
    case 'limit':
      return `${a.side} ${a.qty} at ${a.price}, order #${a.id}`;
    case 'market':
      return `market ${a.side} ${a.qty}, order #${a.id}`;
    case 'cancel':
      return `cancel #${a.id}`;
    case 'modify':
      return `modify #${a.id} to ${a.qty} at ${a.price}`;
  }
}

export interface ExplainContext {
  oppositeBest: number | null; // best price on the other side before the action
  target?: RestingOrder; // the resting order a cancel or modify refers to, before the action
}

// One plain sentence about what the latest action did.
export function explain(a: Action, trades: Trade[], found: boolean, ctx: ExplainContext): string {
  const filled = trades.reduce((sum, t) => sum + t.qty, 0);
  switch (a.kind) {
    case 'limit': {
      const head = `${cap(a.side)} ${a.qty} at ${a.price}`;
      const left = a.qty - filled;
      if (filled > 0) {
        const rest = left === 0 ? 'nothing left to rest.' : `${left} rests at ${a.price} as order #${a.id}.`;
        return `${head} matched ${describeFills(trades)}; ${rest}`;
      }
      const other = a.side === 'buy' ? 'ask' : 'bid';
      if (ctx.oppositeBest === null) return `${head} rests as order #${a.id}; there are no ${other}s to match.`;
      return `${head} does not reach the best ${other} of ${ctx.oppositeBest}, so it rests as order #${a.id}.`;
    }
    case 'market': {
      const head = `Market ${a.side} ${a.qty}`;
      if (filled === 0) return `${head} found no ${opposite(a.side)} orders; nothing traded and nothing rests.`;
      const left = a.qty - filled;
      const rest = left === 0 ? 'fully filled.' : `${left} unfilled and dropped, since market orders never rest.`;
      return `${head} matched ${describeFills(trades)}; ${rest}`;
    }
    case 'cancel': {
      if (!found || !ctx.target) return `Order #${a.id} is not resting, so there was nothing to cancel.`;
      const t = ctx.target;
      return `Cancelled order #${a.id}, ${t.side} ${t.remaining} at ${t.price}.`;
    }
    case 'modify': {
      if (!found || !ctx.target) return `Order #${a.id} is not resting, so there was nothing to modify.`;
      const head = `Order #${a.id} is now ${ctx.target.side} ${a.qty} at ${a.price}`;
      const left = a.qty - filled;
      if (filled === 0) return `${head}; it lost its place and waits at the back of the ${a.price} queue.`;
      const rest = left === 0 ? 'nothing left to rest.' : `${left} rests at the back of the ${a.price} queue.`;
      return `${head} and matched ${describeFills(trades)}; ${rest}`;
    }
  }
}

// ---- Engine vs reference comparison ----

const fmtTrade = (t: Trade) => `${t.qty} at ${t.price} (maker #${t.maker}, taker #${t.taker})`;
const fmtLevel = (l: Level | undefined) =>
  l ? `${l.totalQty} at ${l.price} (${l.orders.map((o) => `#${o.id} x${o.remaining}`).join(', ')})` : 'nothing';

// First difference between the engine's trades and the reference's, in words; null if equal.
export function compareTrades(engine: Trade[], reference: Trade[]): string | null {
  const n = Math.max(engine.length, reference.length);
  for (let i = 0; i < n; i++) {
    const a = engine[i];
    const b = reference[i];
    if (!a || !b) {
      return `the engine made ${plural(engine.length, 'trade')} and the reference made ${reference.length}`;
    }
    if (a.maker !== b.maker || a.taker !== b.taker || a.price !== b.price || a.qty !== b.qty) {
      return `trade ${i + 1} was ${fmtTrade(a)} in the engine but ${fmtTrade(b)} in the reference`;
    }
  }
  return null;
}

// First difference between two depth snapshots of one side: price, total and each queue's ids
// and remaining quantities in order. Sequence numbers are internal to each matcher, so they are
// not compared.
export function compareDepth(side: Side, engine: Level[], reference: Level[]): string | null {
  const name = side === 'buy' ? 'bid' : 'ask';
  const n = Math.max(engine.length, reference.length);
  for (let i = 0; i < n; i++) {
    const a = engine[i];
    const b = reference[i];
    const same =
      a &&
      b &&
      a.price === b.price &&
      a.totalQty === b.totalQty &&
      a.orders.length === b.orders.length &&
      a.orders.every((o, j) => o.id === b.orders[j].id && o.remaining === b.orders[j].remaining);
    if (!same) {
      return `${name} level ${i + 1} was ${fmtLevel(a)} in the engine but ${fmtLevel(b)} in the reference`;
    }
  }
  return null;
}

// ---- The two matchers behind one interface ----

interface Book {
  limit(id: number, side: Side, price: number, qty: number): Trade[];
  market(id: number, side: Side, qty: number): Trade[];
  cancel(id: number): boolean;
  modify(id: number, price: number, qty: number): boolean;
  lastTrades(): Trade[];
  depth(side: Side): Level[];
}

function engineBook(e: Engine): Book {
  return {
    limit: (id, side, price, qty) => e.submitLimit(SYMBOL, id, side, price, qty),
    market: (id, side, qty) => e.submitMarket(SYMBOL, id, side, qty),
    cancel: (id) => e.cancel(id),
    modify: (id, price, qty) => e.modify(id, price, qty),
    lastTrades: () => e.lastTrades(),
    depth: (side) => e.depth(SYMBOL, side),
  };
}

function naiveBook(n: NaiveMatcher): Book {
  return {
    limit: (id, side, price, qty) => n.submitLimit(id, side, price, qty),
    market: (id, side, qty) => n.submitMarket(id, side, qty),
    cancel: (id) => n.cancel(id),
    modify: (id, price, qty) => n.modify(id, price, qty),
    lastTrades: () => n.lastTrades(),
    depth: (side) => n.depth(side),
  };
}

function applyTo(book: Book, a: Action): { trades: Trade[]; found: boolean } {
  switch (a.kind) {
    case 'limit':
      return { trades: book.limit(a.id, a.side, a.price, a.qty), found: true };
    case 'market':
      return { trades: book.market(a.id, a.side, a.qty), found: true };
    case 'cancel':
      return { trades: [], found: book.cancel(a.id) };
    case 'modify': {
      const found = book.modify(a.id, a.price, a.qty);
      return { trades: found ? book.lastTrades() : [], found };
    }
  }
}

export function findOrder(bids: Level[], asks: Level[], id: number): RestingOrder | undefined {
  for (const [side, levels] of [['buy', bids], ['sell', asks]] as const) {
    for (const level of levels) {
      const i = level.orders.findIndex((o) => o.id === id);
      if (i >= 0) {
        const o = level.orders[i];
        return { id, side, price: level.price, qty: o.qty, remaining: o.remaining, position: i + 1, queueLength: level.orders.length };
      }
    }
  }
  return undefined;
}

// ---- Session ----

export class TradeSession {
  nextId = 1;
  tape: TapeTrade[] = []; // newest first
  explanation = 'The book is empty. Place an order, or load the example book.';
  verify: VerifyState;
  // For the brief highlight: trades with seq >= flashFromSeq, and levels whose total changed,
  // came from the latest action. version changes on every action so React can restart the flash.
  flashFromSeq = Infinity;
  changed: Record<Side, Set<number>> = { buy: new Set(), sell: new Set() };
  version = 0;

  private engine!: Engine;
  private naive: NaiveMatcher | null = null;
  private rand = seededRandom(RANDOM_SEED);
  private log: Action[] = []; // every action since the last reset, to rebuild the reference
  private actions = 0;

  constructor(private readonly lob: LobModule, verifyOn = true) {
    this.verify = verifyOn ? { status: 'agree', checked: 0 } : { status: 'off' };
    this.fresh();
  }

  depth(side: Side): Level[] {
    return this.engine.depth(SYMBOL, side);
  }
  bestBid(): number | null {
    return this.engine.bestBid(SYMBOL);
  }
  bestAsk(): number | null {
    return this.engine.bestAsk(SYMBOL);
  }
  restingOrders(): number {
    return this.engine.restingOrders();
  }
  tradeCount(): number {
    return this.tape.length;
  }
  order(id: number): RestingOrder | undefined {
    return findOrder(this.depth('buy'), this.depth('sell'), id);
  }

  reset(): void {
    this.fresh();
    this.explanation = 'Book cleared. The next order is #1.';
    this.touch();
  }

  loadExample(): void {
    this.fresh();
    for (const a of EXAMPLE_BOOK) this.run(a);
    this.nextId = EXAMPLE_NEXT_ID;
    this.explanation =
      'Loaded the example book from lob_demo: asks at 101, 102 and 103, bids at 100 and 99. Try buy 8 at 102.';
    this.touch(this.snapshot(), this.tape.length + 1);
  }

  // Places an order from the form; the caller has already validated it.
  submit(f: OrderForm): Trade[] {
    const id = this.nextId++;
    const qty = Number(f.qty);
    const a: Action =
      f.type === 'limit'
        ? { kind: 'limit', id, side: f.side, price: Number(f.price), qty }
        : { kind: 'market', id, side: f.side, qty };
    return this.act(a);
  }

  cancel(id: number): Trade[] {
    return this.act({ kind: 'cancel', id });
  }

  modify(id: number, price: number, qty: number): Trade[] {
    return this.act({ kind: 'modify', id, price, qty });
  }

  // Adds RANDOM_BATCH random limit orders around the current mid price (RANDOM_EMPTY_MID on an
  // empty book). Each order sits 0 to 5 ticks behind the mid on its own side; about one in seven
  // reaches one tick past it, so a batch fills both sides and makes a few trades. The generator
  // restarts from RANDOM_SEED on every reset, so the same clicks give the same book.
  addRandom(): void {
    const before = this.snapshot();
    const firstSeq = this.tape.length + 1;
    const bid = this.bestBid();
    const ask = this.bestAsk();
    const mid = bid !== null && ask !== null ? (bid + ask) / 2 : (bid ?? ask ?? RANDOM_EMPTY_MID);
    const int = (n: number) => Math.floor(this.rand() * n);
    const sides = { buy: 0, sell: 0 };
    for (let i = 0; i < RANDOM_BATCH; i++) {
      const side: Side = this.rand() < 0.5 ? 'buy' : 'sell';
      const offset = int(7) - 1; // -1 crosses the mid, 0 to 5 rest behind it
      const price = Math.max(MIN_PRICE, side === 'buy' ? Math.floor(mid) - offset : Math.ceil(mid) + offset);
      sides[side]++;
      this.run({ kind: 'limit', id: this.nextId++, side, price, qty: 1 + int(RANDOM_MAX_QTY) });
    }
    const trades = this.tape.length - firstSeq + 1;
    this.explanation =
      `Added ${RANDOM_BATCH} random limit orders around ${mid} (seed ${RANDOM_SEED}): ` +
      `${plural(sides.buy, 'buy')} and ${plural(sides.sell, 'sell')}; ${plural(trades, 'trade')}.`;
    this.touch(before, firstSeq);
  }

  setVerify(on: boolean): void {
    this.naive?.delete();
    this.naive = null;
    if (!on) {
      this.verify = { status: 'off' };
    } else {
      // Rebuild the reference from every action since the last reset, then compare the books.
      this.naive = new this.lob.NaiveMatcher();
      const ref = naiveBook(this.naive);
      for (const a of this.log) applyTo(ref, a);
      this.verify = { status: 'agree', checked: this.log.length };
      const diff = this.compareBooks();
      if (diff) this.verify = { status: 'mismatch', message: `After enabling verification: ${diff}.` };
    }
    this.touch();
  }

  // Development only: rests an extra order in the reference matcher alone, so the books differ.
  forceMismatch(): void {
    if (!this.naive) return;
    this.naive.submitLimit(9_000_000_001, 'buy', 1, 1);
    const diff = this.compareBooks();
    if (diff && this.verify.status !== 'mismatch') {
      this.verify = { status: 'mismatch', message: `After a forced change to the reference: ${diff}.` };
    }
    this.touch();
  }

  dispose(): void {
    this.engine.delete();
    this.naive?.delete();
  }

  // ---- internals ----

  private fresh(): void {
    this.engine?.delete();
    this.naive?.delete();
    this.engine = new this.lob.Engine();
    this.naive = this.verify.status === 'off' ? null : new this.lob.NaiveMatcher();
    this.rand = seededRandom(RANDOM_SEED);
    this.log = [];
    this.actions = 0;
    this.nextId = 1;
    this.tape = [];
    if (this.verify.status !== 'off') this.verify = { status: 'agree', checked: 0 };
  }

  // One user action: run it, explain it, mark what changed.
  private act(a: Action): Trade[] {
    const before = this.snapshot();
    const firstSeq = this.tape.length + 1;
    const target = a.kind === 'cancel' || a.kind === 'modify' ? findOrder(before.buy, before.sell, a.id) : undefined;
    const side = a.kind === 'limit' || a.kind === 'market' ? a.side : target?.side;
    const oppositeBest = side === 'buy' ? this.bestAsk() : side === 'sell' ? this.bestBid() : null;
    const { trades, found } = this.run(a);
    this.explanation = explain(a, trades, found, { oppositeBest, target });
    this.touch(before, firstSeq);
    return trades;
  }

  private run(a: Action): { trades: Trade[]; found: boolean } {
    this.actions++;
    // A modify that crosses trades as the taker, on the side of the order it moves.
    const takerSide = a.kind === 'limit' || a.kind === 'market' ? a.side : a.kind === 'modify' ? this.order(a.id)?.side : undefined;
    this.log.push(a);
    const result = applyTo(engineBook(this.engine), a);
    if (this.naive) {
      const ref = applyTo(naiveBook(this.naive), a);
      if (this.verify.status === 'agree') {
        let diff =
          result.found !== ref.found
            ? `the engine ${result.found ? 'found' : 'did not find'} order #${a.id} but the reference ${ref.found ? 'did' : 'did not'}`
            : compareTrades(result.trades, ref.trades);
        diff ??= this.compareBooks();
        this.verify = diff
          ? { status: 'mismatch', message: `Mismatch after action ${this.actions} (${describeAction(a)}): ${diff}.` }
          : { status: 'agree', checked: this.verify.checked + 1 };
      }
    }
    for (const t of result.trades) this.tape.unshift({ ...t, seq: this.tape.length + 1, takerSide: takerSide ?? 'buy' });
    return result;
  }

  private compareBooks(): string | null {
    if (!this.naive) return null;
    return (
      compareDepth('sell', this.depth('sell'), this.naive.depth('sell')) ??
      compareDepth('buy', this.depth('buy'), this.naive.depth('buy'))
    );
  }

  private snapshot(): Record<Side, Level[]> {
    return { buy: this.depth('buy'), sell: this.depth('sell') };
  }

  private touch(before?: Record<Side, Level[]>, firstSeq = Infinity): void {
    this.version++;
    this.flashFromSeq = firstSeq;
    for (const side of ['buy', 'sell'] as const) {
      const set = new Set<number>();
      if (before) {
        const old = new Map(before[side].map((l) => [l.price, l.totalQty]));
        for (const l of this.depth(side)) if (old.get(l.price) !== l.totalQty) set.add(l.price);
      }
      this.changed[side] = set;
    }
  }
}
