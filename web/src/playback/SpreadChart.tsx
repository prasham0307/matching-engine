import { useLayoutEffect, useRef, useState } from 'react';
import type { Sample } from './session';

const TOP = 22;
const AXIS = 22;

const fmt = (n: number) => n.toLocaleString('en-US');

// Best bid and best ask over the session's samples (its most recent SAMPLES_KEEP), oldest at the
// left edge and newest at the right, as stepped lines with the spread between them shaded. Same marks and tokens as the Trade tab's depth chart.
export function SpreadChart({ samples, plot = 152 }: { samples: Sample[]; plot?: number }) {
  const PLOT = plot;
  const BASE = TOP + PLOT;
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = boxRef.current!;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const prices = samples.flatMap((s) => [s.bid, s.ask]).filter((p): p is number => p !== null);
  const lo = prices.length ? Math.min(...prices) - 1 : 0;
  const hi = prices.length ? Math.max(...prices) + 1 : 1;
  const y = (p: number) => TOP + ((hi - p) / (hi - lo)) * PLOT;
  const slot = width / Math.max(1, samples.length); // the samples always fill the width
  const x = (i: number) => i * slot;

  // One stepped path per side, broken wherever that side of the book was empty.
  const line = (key: 'bid' | 'ask') => {
    let d = '';
    let open = false;
    samples.forEach((s, i) => {
      const p = s[key];
      if (p === null) {
        open = false;
        return;
      }
      const yy = y(p).toFixed(1);
      d += open ? `V${yy}` : `M${x(i).toFixed(1)} ${yy}`;
      d += `H${Math.min(width, x(i) + slot).toFixed(1)}`;
      open = true;
    });
    return d;
  };
  let spread = '';
  samples.forEach((s, i) => {
    if (s.bid === null || s.ask === null) return;
    spread += `M${x(i).toFixed(1)} ${y(s.ask).toFixed(1)}H${Math.min(width, x(i) + slot).toFixed(1)}V${y(s.bid).toFixed(1)}H${x(i).toFixed(1)}Z`;
  });

  const last = samples[samples.length - 1];
  return (
    <div className="depth spread-chart">
      <div className="depth-head">
        <h3 className="depth-title">Best bid and ask over time</h3>
        <span className="depth-legend">
          <span className="bid-word">Bid</span> <span className="mono">{last?.bid ?? 'none'}</span>{' '}
          <span className="ask-word">Ask</span> <span className="mono">{last?.ask ?? 'none'}</span>{' '}
          <span className="faint">
            Spread <span className="mono">{last && last.bid !== null && last.ask !== null ? last.ask - last.bid : 'none'}</span>
          </span>
        </span>
      </div>
      <div className="depth-plot" ref={boxRef}>
        {width > 0 && (
          <svg
            width={width}
            height={BASE + AXIS}
            role="img"
            aria-label={last ? `Best bid ${last.bid ?? 'none'} and best ask ${last.ask ?? 'none'} after action ${last.action}` : 'No actions yet'}
          >
            <line className="depth-grid" x1={0} x2={width} y1={TOP} y2={TOP} />
            <path className="depth-spread" d={spread} />
            <path className="depth-line bid" d={line('bid')} />
            <path className="depth-line ask" d={line('ask')} />
            <line className="depth-axis" x1={0} x2={width} y1={BASE + 0.5} y2={BASE + 0.5} />
            {samples.length > 0 ? (
              <>
                <text className="depth-label" x={0} y={TOP - 8}>
                  {hi}
                </text>
                <text className="depth-label" x={0} y={BASE - 4}>
                  {lo}
                </text>
                {/* The oldest action number, only where it clears the newest one at the right. */}
                {samples.length > 1 && (7 + fmt(samples[0].action).length + fmt(last.action).length) * 7.2 + 16 < width && (
                  <text className="depth-label" x={0} y={BASE + 16}>
                    action {fmt(samples[0].action)}
                  </text>
                )}
                <text className="depth-label" x={width} y={BASE + 16} textAnchor="end">
                  {fmt(last.action)}
                </text>
              </>
            ) : (
              <text className="depth-label" x={width / 2} y={TOP + PLOT / 2} textAnchor="middle">
                No actions yet
              </text>
            )}
          </svg>
        )}
      </div>
    </div>
  );
}
