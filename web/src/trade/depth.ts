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

export interface PriceLabel {
  price: number;
  x: number;
  anchor: 'start' | 'middle' | 'end';
}

export const ALL_LABELS_UP_TO = 12; // label every level when there are this many or fewer

// x-axis labels at the price levels. Every level is labelled when there are at most
// ALL_LABELS_UP_TO; otherwise every Nth level on each side, counted from the best price, with N
// raised until no two labels overlap. The best bid and best ask are always labelled, set against
// their own side of the spread so they never cover each other.
export function priceLabels(view: DepthView, width: number, charWidth: number, gap = 4): PriceLabel[] {
  const x = (p: number) => ((p - view.lo) / (view.hi - view.lo)) * width;
  const count = view.bids.length + view.asks.length;
  const pick = (n: number): PriceLabel[] => {
    const left: PriceLabel[] = [];
    view.bids.forEach((s, i) => {
      if (i % n === 0) left.unshift(i === 0 ? { price: s.price, x: x(s.price) - 4, anchor: 'end' } : { price: s.price, x: x(s.price), anchor: 'middle' });
    });
    const right: PriceLabel[] = [];
    view.asks.forEach((s, i) => {
      if (i % n === 0) right.push(i === 0 ? { price: s.price, x: x(s.price) + 4, anchor: 'start' } : { price: s.price, x: x(s.price), anchor: 'middle' });
    });
    return [...left, ...right];
  };
  const extent = (l: PriceLabel): [number, number] => {
    const w = String(l.price).length * charWidth;
    if (l.anchor === 'end') return [l.x - w, l.x];
    if (l.anchor === 'start') return [l.x, l.x + w];
    return [l.x - w / 2, l.x + w / 2];
  };
  const collides = (ls: PriceLabel[]) => ls.some((l, i) => i > 0 && extent(l)[0] < extent(ls[i - 1])[1] + gap);
  const longest = Math.max(view.bids.length, view.asks.length);
  let n = count <= ALL_LABELS_UP_TO ? 1 : Math.ceil(count / ALL_LABELS_UP_TO);
  while (n < longest && collides(pick(n))) n++;
  return pick(n);
}
