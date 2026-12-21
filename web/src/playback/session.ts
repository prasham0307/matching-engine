import type { Engine, GeneratedOp, Generator, LevelTotal, LobModule, NaiveMatcher, Side, Trade } from '../lob';
import { compareDepth, compareTrades, SYMBOL, TapeTrade, VerifyState } from '../trade/session';

// State behind the Playback tab: OrderGenerator's stream (the same one lob_latency measures) fed
// through the engine, with an optional NaiveMatcher fed the same actions as a cross-check.
// Plain TypeScript, no React, so it can be tested against the WASM build.

export const DEFAULT_SEED = 1;
export const TAPE_KEEP = 100; // trades kept for the tape
export const SAMPLES_KEEP = 240; // points kept for the best bid and ask chart
export const LADDER_LEVELS = 10;
const BATCH = 256; // actions between clock checks when running against a time budget

export interface Sample {
  t: number; // wall-clock milliseconds, for trades per second
  action: number;
  trades: number;
  bid: number | null;
  ask: number | null;
}

export class PlaybackSession {
  actions = 0;
  trades = 0;
  tape: TapeTrade[] = []; // newest first, at most TAPE_KEEP
  samples: Sample[] = [];
  // The latest action is described only when shown: building the text for every action would
  // cost more than matching it.
  private lastOp: { op: GeneratedOp; found: boolean; trades: number } | null = null;
  verify: VerifyState;

  private engine: Engine;
  private gen: Generator;
  private naive: NaiveMatcher | null;
  private sides = new Map<number, Side>(); // side of every order that may still rest

  constructor(lob: LobModule, readonly seed: number, verifyOn = false) {
    this.engine = new lob.Engine();
    this.gen = new lob.Generator(seed);
    this.naive = verifyOn ? new lob.NaiveMatcher() : null;
    this.verify = verifyOn ? { status: 'agree', checked: 0 } : { status: 'off' };
  }

  get last(): string {
    if (!this.lastOp) return 'Press Play to start the order flow, or Step to apply one action.';
    const { op, trades } = this.lastOp;
    const traded = trades ? `; ${trades} trade${trades === 1 ? '' : 's'}` : '';
    return `Action ${this.actions.toLocaleString('en-US')}: ${describe(op, this.lastOp.found)}${traded}.`;
  }

  get stopped(): boolean {
    return this.verify.status === 'mismatch';
  }

  // Totals only: copying every queue each frame gets slow once tens of thousands of orders rest.
  depth(side: Side, levels = LADDER_LEVELS): LevelTotal[] {
    return this.engine.levels(SYMBOL, side, levels);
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

  // Applies up to n actions; stops early on a mismatch. Returns how many were applied.
  step(n: number): number {
    let done = 0;
    while (done < n && !this.stopped) {
      this.apply();
      done++;
    }
    if (done > 0) this.checkBooks();
    return done;
  }

  // Applies actions until `ms` milliseconds have passed ("as fast as possible").
  runFor(ms: number): number {
    const end = performance.now() + ms;
    let done = 0;
    do done += this.step(BATCH);
    while (!this.stopped && performance.now() < end);
    return done;
  }

  // Records a point for the chart and the trade rate, if anything happened since the last one.
  sample(now = performance.now()): void {
    const prev = this.samples[this.samples.length - 1];
    if (prev && prev.action === this.actions) return;
    this.samples.push({ t: now, action: this.actions, trades: this.trades, bid: this.bestBid(), ask: this.bestAsk() });
    if (this.samples.length > SAMPLES_KEEP) this.samples.shift();
  }

  // Trades per second over roughly the last second of samples (0 until there are two).
  tradeRate(): number {
    const s = this.samples;
    if (s.length < 2) return 0;
    const last = s[s.length - 1];
    let first = s[s.length - 2];
    for (let i = s.length - 2; i >= 0 && last.t - s[i].t <= 1000; i--) first = s[i];
    const dt = last.t - first.t;
    return dt > 0 ? ((last.trades - first.trades) * 1000) / dt : 0;
  }

  dispose(): void {
    this.engine.delete();
    this.gen.delete();
    this.naive?.delete();
  }

  // ---- internals ----

  private apply(): void {
    const op = this.gen.next();
    this.actions++;
    let trades: Trade[];
    let refTrades: Trade[] | null = null;
    let found = true;
    let refFound = true;
    let takerSide: Side | undefined;
    const n = this.naive;
    switch (op.kind) {
      case 'limit':
        takerSide = op.side;
        trades = this.engine.submitLimit(SYMBOL, op.id, op.side, op.price, op.qty);
        if (n) refTrades = n.submitLimit(op.id, op.side, op.price, op.qty);
        if (trades.reduce((q, t) => q + t.qty, 0) < op.qty) this.sides.set(op.id, op.side);
        break;
      case 'market':
        takerSide = op.side;
        trades = this.engine.submitMarket(SYMBOL, op.id, op.side, op.qty);
        if (n) refTrades = n.submitMarket(op.id, op.side, op.qty);
        break;
      case 'cancel':
        trades = [];
        found = this.engine.cancel(op.id);
        if (n) {
          refFound = n.cancel(op.id);
          refTrades = [];
        }
        this.sides.delete(op.id);
        break;
      case 'modify':
        takerSide = this.sides.get(op.id);
        found = this.engine.modify(op.id, op.price, op.qty);
        trades = found ? this.engine.lastTrades() : [];
        if (n) {
          refFound = n.modify(op.id, op.price, op.qty);
          refTrades = refFound ? n.lastTrades() : [];
        }
        if (!found) this.sides.delete(op.id);
        break;
    }
    for (const t of trades) {
      this.trades++;
      this.tape.unshift({ ...t, seq: this.trades, takerSide: takerSide ?? 'buy' });
    }
    if (this.tape.length > TAPE_KEEP) this.tape.length = TAPE_KEEP;

    this.lastOp = { op, found, trades: trades.length };

    if (n && this.verify.status === 'agree') {
      const diff =
        found !== refFound
          ? `the engine ${found ? 'found' : 'did not find'} order #${op.id} but the reference ${refFound ? 'did' : 'did not'}`
          : compareTrades(trades, refTrades ?? []);
      this.verify = diff
        ? { status: 'mismatch', message: `Mismatch at action ${this.actions} (${describe(op, found)}): ${diff}.` }
        : { status: 'agree', checked: this.verify.checked + 1 };
    }
  }

  // Full book comparison is the expensive part, so it runs once per step() call, not per action.
  private checkBooks(): void {
    if (!this.naive || this.verify.status !== 'agree') return;
    const diff =
      compareDepth('sell', this.engine.depth(SYMBOL, 'sell'), this.naive.depth('sell')) ??
      compareDepth('buy', this.engine.depth(SYMBOL, 'buy'), this.naive.depth('buy'));
    if (diff) this.verify = { status: 'mismatch', message: `Books differ after action ${this.actions}: ${diff}.` };
  }
}

function describe(op: GeneratedOp, found: boolean): string {
  const missing = found ? '' : ' (not resting)';
  switch (op.kind) {
    case 'limit':
      return `limit ${op.side} ${op.qty} at ${op.price}, order #${op.id}`;
    case 'market':
      return `market ${op.side} ${op.qty}, order #${op.id}`;
    case 'cancel':
      return `cancel #${op.id}${missing}`;
    case 'modify':
      return `modify #${op.id} to ${op.qty} at ${op.price}${missing}`;
  }
}
