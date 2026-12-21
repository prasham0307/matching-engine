import { beforeAll, describe, expect, it } from 'vitest';
import createLob from '@lob-wasm';
import type { Level, LobModule } from '../lob';
import { cumulative, depthAt, depthView, priceLabels, sampleDepth } from './depth';
import { TradeSession } from './session';

let lob: LobModule;
beforeAll(async () => {
  lob = (await createLob()) as LobModule;
});

const level = (price: number, totalQty: number): Level => ({ price, totalQty, orders: [] });

describe('cumulative depth', () => {
  it('adds up the example book from the best price outwards', () => {
    const s = new TradeSession(lob);
    s.loadExample();
    const view = depthView(s.depth('buy'), s.depth('sell'))!;
    expect(view.bids).toEqual([
      { price: 100, cum: 8 },
      { price: 99, cum: 18 },
    ]);
    expect(view.asks).toEqual([
      { price: 101, cum: 5 },
      { price: 102, cum: 11 },
      { price: 103, cum: 15 },
    ]);
    expect(view.max).toBe(18);
    // Centred on the middle of the spread (100.5), wide enough for the farthest level plus a margin.
    expect([view.lo, view.hi]).toEqual([97, 104]);
  });

  it('steps at each level and is zero inside the spread', () => {
    const view = depthView([level(100, 8), level(99, 10)], [level(101, 5), level(103, 4)])!;
    expect(depthAt(view.bids, 'buy', 100.5)).toBe(0);
    expect(depthAt(view.bids, 'buy', 100)).toBe(8);
    expect(depthAt(view.bids, 'buy', 99.5)).toBe(8);
    expect(depthAt(view.bids, 'buy', 90)).toBe(18);
    expect(depthAt(view.asks, 'sell', 100.9)).toBe(0);
    expect(depthAt(view.asks, 'sell', 102)).toBe(5);
    expect(depthAt(view.asks, 'sell', 110)).toBe(9);
  });

  it('samples one value per pixel column, bids on the left and asks on the right', () => {
    const view = depthView([level(100, 8)], [level(101, 5)])!;
    const bids = sampleDepth(view, 'buy', 10);
    const asks = sampleDepth(view, 'sell', 10);
    // Range 99 to 102 over 10 columns: 100 falls at column 3.3 and 101 at column 6.7.
    expect(bids).toEqual([8, 8, 8, 0, 0, 0, 0, 0, 0, 0]);
    expect(asks).toEqual([0, 0, 0, 0, 0, 0, 0, 5, 5, 5]);
  });

  it('handles an empty book and a book with one side', () => {
    expect(depthView([], [])).toBeNull();
    const view = depthView([level(50, 3)], [])!;
    expect(view.asks).toEqual([]);
    expect(view.lo).toBeLessThan(50);
    expect(view.hi).toBeGreaterThan(50);
    expect(cumulative([])).toEqual([]);
  });
});

describe('price labels', () => {
  const overlaps = (ls: { price: number; x: number; anchor: string }[], cw: number) =>
    ls.some((l, i) => {
      if (i === 0) return false;
      const span = (m: typeof l) => {
        const w = String(m.price).length * cw;
        return m.anchor === 'end' ? [m.x - w, m.x] : m.anchor === 'start' ? [m.x, m.x + w] : [m.x - w / 2, m.x + w / 2];
      };
      return span(l)[0] < span(ls[i - 1])[1];
    });

  it('labels every level of the example book, left to right', () => {
    const view = depthView([level(100, 8), level(99, 10)], [level(101, 5), level(102, 6), level(103, 4)])!;
    expect(priceLabels(view, 600, 7.5).map((l) => l.price)).toEqual([99, 100, 101, 102, 103]);
  });

  it('labels every Nth level when there are more than 12, without overlaps, keeping the best prices', () => {
    const bids = Array.from({ length: 20 }, (_, i) => level(100 - i, 1));
    const asks = Array.from({ length: 20 }, (_, i) => level(101 + i, 1));
    const view = depthView(bids, asks)!;
    for (const width of [340, 600, 1000]) {
      const labels = priceLabels(view, width, 7.5);
      expect(labels.length).toBeLessThanOrEqual(14);
      expect(labels.map((l) => l.price)).toContain(100);
      expect(labels.map((l) => l.price)).toContain(101);
      expect(overlaps(labels, 7.5)).toBe(false);
    }
  });
});
