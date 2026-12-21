import type { Level, Side } from '../lob';

export interface Step {
  price: number;
  cum: number; // quantity at this price and every better one
}

// Running total from the best price outwards. Levels come best first, as the engine reports them.
export function cumulative(levels: Level[]): Step[] {
  let cum = 0;
  return levels.map((l) => ({ price: l.price, cum: (cum += l.totalQty) }));
}

export interface DepthView {
  lo: number; // price at the left edge
  hi: number; // price at the right edge
  max: number; // largest cumulative quantity on either side
  bids: Step[];
  asks: Step[];
}

// The price range is centred on the middle of the spread, so the best bid and best ask meet in the middle.
export function depthView(bids: Level[], asks: Level[]): DepthView | null {
  const b = cumulative(bids);
  const a = cumulative(asks);
  if (b.length === 0 && a.length === 0) return null;
  const bestBid = b[0]?.price;
  const bestAsk = a[0]?.price;
  const mid = bestBid !== undefined && bestAsk !== undefined ? (bestBid + bestAsk) / 2 : (bestBid ?? bestAsk)!;
  const far = Math.max(b.length ? mid - b[b.length - 1].price : 0, a.length ? a[a.length - 1].price - mid : 0);
  const half = far + Math.max(1, far * 0.1);
  return {
    lo: mid - half,
    hi: mid + half,
    max: Math.max(b.length ? b[b.length - 1].cum : 0, a.length ? a[a.length - 1].cum : 0),
    bids: b,
    asks: a,
  };
}

// Cumulative quantity a market order could reach at this price:
// bids count every level at or above it, asks every level at or below it.
export function depthAt(steps: Step[], side: Side, price: number): number {
  let cum = 0;
  for (const s of steps) {
    if (side === 'buy' ? s.price < price : s.price > price) break;
    cum = s.cum;
  }
  return cum;
}

// Cumulative quantity for each of `width` pixel columns, sampled at the column centre.
export function sampleDepth(view: DepthView, side: Side, width: number): number[] {
  const steps = side === 'buy' ? view.bids : view.asks;
  const out = new Array<number>(width);
  for (let i = 0; i < width; i++) out[i] = depthAt(steps, side, view.lo + ((i + 0.5) / width) * (view.hi - view.lo));
  return out;
}
