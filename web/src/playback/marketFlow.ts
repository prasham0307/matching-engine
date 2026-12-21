import type { GeneratedOp, Side, Trade } from '../lob';
import { seededRandom } from '../trade/session';

// A market-like order flow, generated in the page (the engine's OrderGenerator is the benchmark
// workload: uniform prices over a fixed band, which piles orders up at the band's edges).
//
// A mid price drifts in a slow random walk. Limit orders land a few ticks either side of it,
// mostly within ten ticks; about one in twelve crosses the spread. Cancels and modifies pick orders this
// flow believes are resting: often a recent one, otherwise the one farthest from the mid, so
// stale orders left behind by the drift get cleared. The flow learns what rests from the trades
// the engine reports (observe), so it rarely targets an order that has already filled.

export const MARKET_START_MID = 100;
const TARGET_RESTING = 250; // cancels become more likely above this many resting orders
const RECENT = 40;

interface Resting {
  side: Side;
  price: number;
  remaining: number;
}

export class MarketFlow {
  mid = MARKET_START_MID;
  private rand: () => number;
  private nextId = 1;
  private book = new Map<number, Resting>(); // what this flow believes is resting
  private recent: number[] = []; // ids of recent resting orders, newest last

  constructor(seed: number) {
    this.rand = seededRandom(seed);
  }

  next(): GeneratedOp {
    // The mid moves by at most 0.15 of a tick per action, so it wanders slowly, with a faint pull
    // back towards where it started so a long run does not drift off for good.
    this.mid = Math.max(10, this.mid + (this.rand() - 0.5) * 0.3 + (MARKET_START_MID - this.mid) * 0.0005);
    const pressure = Math.max(0, (this.book.size - TARGET_RESTING) / TARGET_RESTING);
    const cancelWeight = 0.24 + Math.min(0.2, pressure * 0.2);
    const r = this.rand();
    if (this.book.size > 0 && r < cancelWeight) return { kind: 'cancel', id: this.pick(), side: 'buy', price: 0, qty: 0 };
    if (this.book.size > 0 && r < cancelWeight + 0.08) {
      const id = this.pick();
      const side = this.book.get(id)!.side;
      return { kind: 'modify', id, side, price: this.price(side, false), qty: this.qty() };
    }
    const side: Side = this.rand() < 0.5 ? 'buy' : 'sell';
    if (this.rand() < 0.07) return { kind: 'market', id: this.nextId++, side, price: 0, qty: this.qty() };
    return { kind: 'limit', id: this.nextId++, side, price: this.price(side, this.rand() < 0.08), qty: this.qty() };
  }

  // Keeps the flow's picture of the book in step with what the engine did.
  observe(op: GeneratedOp, found: boolean, trades: Trade[]): void {
    for (const t of trades) {
      const maker = this.book.get(t.maker);
      if (maker && (maker.remaining -= t.qty) <= 0) this.book.delete(t.maker);
    }
    const filled = trades.reduce((q, t) => q + t.qty, 0);
    if (op.kind === 'cancel' || (op.kind === 'modify' && found)) this.book.delete(op.id);
    if (op.kind === 'modify' && !found) this.book.delete(op.id);
    if ((op.kind === 'limit' || (op.kind === 'modify' && found)) && op.qty > filled) {
      this.book.set(op.id, { side: op.side, price: op.price, remaining: op.qty - filled });
      this.recent.push(op.id);
      if (this.recent.length > RECENT * 4) this.recent = this.recent.slice(-RECENT);
    }
  }

  // Ticks from the mid, 0 to 9 and mostly close.
  private price(side: Side, cross: boolean): number {
    // Half land close to the mid (an exponential spread), half anywhere in the next ten ticks.
    const near = () => Math.floor(-Math.log(1 - this.rand()) * 1.5);
    const away = cross ? -1 - Math.floor(this.rand() * 2) : this.rand() < 0.5 ? near() : Math.floor(this.rand() * 10);
    const base = side === 'buy' ? Math.floor(this.mid) - away : Math.ceil(this.mid) + away;
    return Math.max(1, base);
  }

  // Mostly small sizes, now and then a large one.
  private qty(): number {
    return 1 + Math.floor(this.rand() ** 2 * 25);
  }

  // A recent resting order six times in ten, otherwise the one farthest from the mid.
  private pick(): number {
    if (this.rand() < 0.6) {
      for (let tries = 0; tries < 8; tries++) {
        const id = this.recent[this.recent.length - 1 - Math.floor(this.rand() * Math.min(RECENT, this.recent.length))];
        if (id !== undefined && this.book.has(id)) return id;
      }
    }
    let far = -1;
    let farthest = -1;
    for (const [id, o] of this.book) {
      const d = Math.abs(o.price - this.mid);
      if (d > farthest) {
        farthest = d;
        far = id;
      }
    }
    return far;
  }
}
