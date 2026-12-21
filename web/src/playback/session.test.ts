import { beforeAll, describe, expect, it } from 'vitest';
import createLob from '@lob-wasm';
import type { LobModule } from '../lob';
import { FlowKind, LADDER_LEVELS, PlaybackSession, TAPE_KEEP, tradesInLastSecond } from './session';

let lob: LobModule;
beforeAll(async () => {
  lob = (await createLob()) as LobModule;
});

const summary = (s: PlaybackSession) => ({
  actions: s.actions,
  trades: s.trades,
  resting: s.restingOrders(),
  bid: s.bestBid(),
  ask: s.bestAsk(),
  last: s.last,
  tape: s.tape.slice(0, 5),
});

describe('playback', () => {
  for (const kind of ['market', 'benchmark'] as FlowKind[]) {
    it(`${kind}: is repeatable for a seed and differs between seeds`, () => {
      const run = (seed: number) => {
        const s = new PlaybackSession(lob, seed, false, kind);
        s.step(5000);
        const out = summary(s);
        s.dispose();
        return out;
      };
      const a = run(1);
      expect(a.actions).toBe(5000);
      expect(a.trades).toBeGreaterThan(0);
      expect(run(1)).toEqual(a);
      expect(run(2)).not.toEqual(a);
    });

    it(`${kind}: matches the reference matcher, action by action and book by book`, () => {
      const s = new PlaybackSession(lob, 1, true, kind);
      for (let i = 0; i < 20; i++) s.step(250);
      expect(s.verify).toEqual({ status: 'agree', checked: 5000 });
      s.dispose();
    });

    it(`${kind}: gives the same trades with and without verification`, () => {
      const a = new PlaybackSession(lob, 7, false, kind);
      const b = new PlaybackSession(lob, 7, true, kind);
      a.step(3000);
      b.step(3000);
      expect(summary(b)).toEqual(summary(a));
      a.dispose();
      b.dispose();
    });
  }

  it('market-like: a believable book, with levels near the best prices and none stranded far out', () => {
    const s = new PlaybackSession(lob, 1, false, 'market');
    let levels = 0;
    for (let k = 0; k < 10; k++) {
      s.step(10000);
      const bids = s.depth('buy', 1000);
      const asks = s.depth('sell', 1000);
      expect(bids.length).toBeGreaterThanOrEqual(3);
      expect(asks.length).toBeGreaterThanOrEqual(3);
      expect(asks[0].price - bids[0].price).toBeGreaterThan(0);
      expect(asks[0].price - bids[0].price).toBeLessThanOrEqual(4);
      // Every level within 20 ticks of its side's best price: nothing stranded far away.
      expect(bids[0].price - bids[bids.length - 1].price).toBeLessThanOrEqual(20);
      expect(asks[asks.length - 1].price - asks[0].price).toBeLessThanOrEqual(20);
      levels += bids.length + asks.length;
    }
    expect(levels / 10).toBeGreaterThanOrEqual(12); // about six or more levels a side on average
    s.dispose();
  });

  it('keeps the newest trades first, numbered, and at most TAPE_KEEP of them', () => {
    const s = new PlaybackSession(lob, 1);
    s.step(5000);
    expect(s.tape.length).toBe(TAPE_KEEP);
    expect(s.tape[0].seq).toBe(s.trades);
    expect(s.tape[1].seq).toBe(s.trades - 1);
    s.dispose();
  });

  it('steps one action at a time and shows at most 10 levels a side', () => {
    const s = new PlaybackSession(lob, 1);
    expect(s.step(1)).toBe(1);
    expect(s.last).toMatch(/^Action 1: /);
    s.step(2000);
    expect(s.depth('buy').length).toBeLessThanOrEqual(LADDER_LEVELS);
    expect(s.depth('sell').length).toBeLessThanOrEqual(LADDER_LEVELS);
    s.dispose();
  });

  it('samples only when something happened and keeps a window of the latest points', () => {
    const s = new PlaybackSession(lob, 1);
    s.step(100);
    s.sample();
    s.sample(); // nothing new: ignored
    s.step(100);
    s.sample();
    expect(s.samples.map((p) => p.action)).toEqual([100, 200]);
    for (let i = 0; i < 400; i++) {
      s.step(1);
      s.sample();
    }
    expect(s.samples.length).toBe(300);
    expect(s.samples[299].action).toBe(600);
    expect(s.samples[0].action).toBe(301);
    s.dispose();
  });

  it('counts trades in the last second of wall time', () => {
    const marks = [
      { t: 0, trades: 0 },
      { t: 400, trades: 100 },
      { t: 900, trades: 250 },
      { t: 1500, trades: 520 },
    ];
    // At 1,500 ms the newest mark at least a second old is the one at 400 ms (100 trades).
    expect(tradesInLastSecond(marks, 520, 1500)).toBe(420);
    // Less than a second in: everything since the first mark.
    expect(tradesInLastSecond(marks.slice(0, 3), 250, 900)).toBe(250);
    expect(tradesInLastSecond([], 0, 0)).toBe(0);
  });

  it('restarts the rate clock on play, so a pause does not drag the figure down', () => {
    const s = new PlaybackSession(lob, 1);
    s.startClock(0);
    s.step(1000);
    s.mark(1000);
    const first = s.tradeRate(1000);
    expect(first).toBe(s.trades);
    // Paused for a minute, then playing again for a second at the same pace.
    const before = s.trades;
    s.startClock(61_000);
    s.step(1000);
    s.mark(62_000);
    expect(s.tradeRate(62_000)).toBe(s.trades - before);
    s.dispose();
  });

  it('reads the top levels through Engine.levels, matching the full depth', () => {
    const s = new PlaybackSession(lob, 3, false, 'benchmark');
    s.step(20000);
    const e = new lob.Engine();
    const g = new lob.Generator(3);
    for (let i = 0; i < 20000; i++) {
      const op = g.next();
      if (op.kind === 'limit') e.submitLimit(1, op.id, op.side, op.price, op.qty);
      else if (op.kind === 'market') e.submitMarket(1, op.id, op.side, op.qty);
      else if (op.kind === 'cancel') e.cancel(op.id);
      else e.modify(op.id, op.price, op.qty);
    }
    for (const side of ['buy', 'sell'] as const) {
      const full = e.depth(1, side).map((l) => ({ price: l.price, totalQty: l.totalQty }));
      expect(e.levels(1, side, 1000)).toEqual(full);
      expect(e.levels(1, side, 3)).toEqual(full.slice(0, 3));
      expect(s.depth(side)).toEqual(full.slice(0, LADDER_LEVELS));
    }
    expect(e.levels(99, 'buy', 10)).toEqual([]); // no such symbol
    e.delete();
    g.delete();
    s.dispose();
  });
});
