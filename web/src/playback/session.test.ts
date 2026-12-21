import { beforeAll, describe, expect, it } from 'vitest';
import createLob from '@lob-wasm';
import type { LobModule } from '../lob';
import { LADDER_LEVELS, PlaybackSession, TAPE_KEEP } from './session';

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
  it('is repeatable for a seed and differs between seeds', () => {
    const run = (seed: number) => {
      const s = new PlaybackSession(lob, seed);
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

  it('matches the reference matcher, action by action and book by book', () => {
    const s = new PlaybackSession(lob, 1, true);
    for (let i = 0; i < 20; i++) s.step(250);
    expect(s.verify).toEqual({ status: 'agree', checked: 5000 });
    s.dispose();
  });

  it('gives the same trades with and without verification', () => {
    const a = new PlaybackSession(lob, 7);
    const b = new PlaybackSession(lob, 7, true);
    a.step(3000);
    b.step(3000);
    expect(summary(b)).toEqual(summary(a));
    a.dispose();
    b.dispose();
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

  it('samples only when something happened and measures trades per second', () => {
    const s = new PlaybackSession(lob, 1);
    s.step(100);
    s.sample(0);
    s.sample(10); // nothing new: ignored
    s.step(100);
    s.sample(500);
    expect(s.samples.map((p) => p.action)).toEqual([100, 200]);
    const traded = s.samples[1].trades - s.samples[0].trades;
    expect(s.tradeRate()).toBeCloseTo(traded * 2);
    s.dispose();
  });

  it('reads the top levels through Engine.levels, matching the full depth', () => {
    const s = new PlaybackSession(lob, 3);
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
