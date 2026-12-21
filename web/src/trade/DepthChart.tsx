import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Level } from '../lob';
import { depthView, DepthView, sampleDepth } from './depth';

const TOP = 22; // room for the top label
const PLOT = 152; // plot height in pixels
const AXIS = 22; // room for the price labels
const BASE = TOP + PLOT;
const TWEEN_MS = 200;
const CHAR = 7.5; // rough width of one mono digit at 12 to 13px

// What gets drawn, in pixels, so a change of range or scale can be tweened like any other.
interface Frame {
  bid: number[]; // bar height per pixel column
  ask: number[];
  band: [number, number]; // spread, left and right x
}

function frameOf(view: DepthView | null, width: number): Frame {
  if (!view || width === 0) return { bid: new Array(width).fill(0), ask: new Array(width).fill(0), band: [width / 2, width / 2] };
  const scale = (q: number) => (q / view.max) * PLOT;
  const x = (p: number) => ((p - view.lo) / (view.hi - view.lo)) * width;
  const bestBid = view.bids[0]?.price;
  const bestAsk = view.asks[0]?.price;
  const band: [number, number] =
    bestBid !== undefined && bestAsk !== undefined ? [x(bestBid), x(bestAsk)] : [width / 2, width / 2];
  return { bid: sampleDepth(view, 'buy', width).map(scale), ask: sampleDepth(view, 'sell', width).map(scale), band };
}

function lerp(a: Frame, b: Frame, t: number): Frame {
  const mix = (u: number, v: number) => u + (v - u) * t;
  return {
    bid: a.bid.map((u, i) => mix(u, b.bid[i])),
    ask: a.ask.map((u, i) => mix(u, b.ask[i])),
    band: [mix(a.band[0], b.band[0]), mix(a.band[1], b.band[1])],
  };
}

// A stepped outline over the columns with depth, and the same outline closed down to the baseline.
function paths(h: number[]): { line: string; area: string } {
  const y = (v: number) => (BASE - v).toFixed(1);
  let line = '';
  let area = '';
  for (let i = 0; i < h.length; i++) {
    if (h[i] <= 0.25) continue;
    const s = i;
    let body = '';
    while (i + 1 < h.length && h[i + 1] > 0.25) {
      i++;
      if (Math.abs(h[i] - h[i - 1]) > 0.05) body += `H${i}V${y(h[i])}`;
    }
    const e = i + 1;
    // No vertical stroke along the chart's own left or right edge.
    line += `${s === 0 ? `M0 ${y(h[s])}` : `M${s} ${BASE}V${y(h[s])}`}${body}H${e}${e === h.length ? '' : `V${BASE}`}`;
    area += `M${s} ${BASE}V${y(h[s])}${body}H${e}V${BASE}Z`;
  }
  return { line, area };
}

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function DepthChart({ bids, asks, version }: { bids: Level[]; asks: Level[]; version: number }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [shown, setShown] = useState<Frame>(() => frameOf(null, 0));
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const view = depthView(bids, asks);

  useLayoutEffect(() => {
    const el = boxRef.current!;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const from = shownRef.current;
    const to = frameOf(view, width);
    if (reducedMotion() || from.bid.length !== to.bid.length) {
      setShown(to);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / TWEEN_MS);
      setShown(lerp(from, to, 1 - (1 - t) ** 3));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // The book only changes when the session's version does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, width]);

  const bid = paths(shown.bid);
  const ask = paths(shown.ask);
  const bestBid = view?.bids[0]?.price;
  const bestAsk = view?.asks[0]?.price;
  const x = (p: number) => (view ? ((p - view.lo) / (view.hi - view.lo)) * width : 0);
  const labelY = BASE + 16;

  // Price labels: the best prices sit against their walls, the range ends only where they do not collide.
  const labels: { x: number; text: string; anchor: 'start' | 'end' }[] = [];
  if (bestBid !== undefined) labels.push({ x: x(bestBid) - 4, text: String(bestBid), anchor: 'end' });
  if (bestAsk !== undefined) labels.push({ x: x(bestAsk) + 4, text: String(bestAsk), anchor: 'start' });
  if (view) {
    const lo = Math.ceil(view.lo);
    const hi = Math.floor(view.hi);
    const leftEdge = Math.min(...labels.map((l) => (l.anchor === 'end' ? l.x - l.text.length * CHAR : l.x)));
    const rightEdge = Math.max(...labels.map((l) => (l.anchor === 'start' ? l.x + l.text.length * CHAR : l.x)));
    if (String(lo).length * CHAR + 16 < leftEdge) labels.push({ x: 0, text: String(lo), anchor: 'start' });
    if (width - String(hi).length * CHAR - 16 > rightEdge) labels.push({ x: width, text: String(hi), anchor: 'end' });
  }
  const spread = bestBid !== undefined && bestAsk !== undefined ? bestAsk - bestBid : undefined;

  return (
    <div className="depth">
      <div className="depth-head">
        <h3 className="depth-title">Cumulative depth</h3>
        <span className="depth-legend">
          <span className="bid-word">Bids</span> <span className="ask-word">Asks</span>{' '}
          <span className="faint">total quantity reachable from the best price</span>
        </span>
      </div>
      <div className="depth-plot" ref={boxRef}>
        {width > 0 && (
          <svg
            width={width}
            height={BASE + AXIS}
            role="img"
            aria-label={
              view
                ? `Cumulative depth: ${view.bids.at(-1)?.cum ?? 0} on the bid side, ${view.asks.at(-1)?.cum ?? 0} on the ask side`
                : 'Cumulative depth: the book is empty'
            }
          >
            {spread !== undefined && (
              <>
                <rect className="depth-spread" x={shown.band[0]} y={TOP} width={Math.max(0, shown.band[1] - shown.band[0])} height={PLOT} />
                <text className="depth-label" x={(shown.band[0] + shown.band[1]) / 2} y={TOP - 8} textAnchor="middle">
                  spread {spread}
                </text>
              </>
            )}
            <line className="depth-grid" x1={0} x2={width} y1={TOP} y2={TOP} />
            <path className="depth-area bid" d={bid.area} />
            <path className="depth-area ask" d={ask.area} />
            <path className="depth-line bid" d={bid.line} />
            <path className="depth-line ask" d={ask.line} />
            <line className="depth-axis" x1={0} x2={width} y1={BASE + 0.5} y2={BASE + 0.5} />
            {view ? (
              <>
                <text className="depth-label" x={0} y={TOP - 8}>
                  {view.max}
                </text>
                {labels.map((l) => (
                  <text key={l.text + l.anchor} className="depth-label" x={l.x} y={labelY} textAnchor={l.anchor}>
                    {l.text}
                  </text>
                ))}
              </>
            ) : (
              <text className="depth-label" x={width / 2} y={TOP + PLOT / 2} textAnchor="middle">
                Empty book
              </text>
            )}
          </svg>
        )}
      </div>
    </div>
  );
}
