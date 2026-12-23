import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

// SVG charts for the Results tab, in the same marks and tokens as the depth and spread charts:
// thin bars with rounded data ends, recessive axes, direct labels, a native tooltip per mark.

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

export interface Bar {
  label: ReactNode;
  value: number;
  text: string; // the value as shown at the end of the bar
  sub?: ReactNode; // a second line under the label
  tip: string; // tooltip
  accent?: boolean; // the bar the title is about; the rest are neutral
}

const BAR = 12;
const CHAR = 7.2; // width of one 12px mono character

// A bar path with 4px rounded corners at the data end only, anchored square on the baseline.
function barPath(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h / 2);
  if (w <= 0) return '';
  return `M${x} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h - r}Q${x + w} ${y + h} ${x + w - r} ${y + h}H${x}Z`;
}

// Horizontal bars, one series: the label above each bar and the value at its end.
export function Bars({ bars, max, label }: { bars: Bar[]; max: number; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  return (
    <div className="res-bars" ref={ref} role="list" aria-label={label}>
      {bars.map((b, i) => {
        const room = Math.max(0, width - b.text.length * CHAR - 8);
        const w = Math.max(2, (b.value / max) * room);
        return (
          <div key={i} className="res-bar-row" role="listitem" title={b.tip}>
            <div className="res-bar-label">
              {b.label}
              {b.sub && <span className="res-bar-sub">{b.sub}</span>}
            </div>
            {width > 0 && (
              <svg width={width} height={BAR + 4} aria-hidden="true">
                <path className={b.accent ? 'res-bar accent' : 'res-bar'} d={barPath(0, 2, w, BAR)} />
                <text className="depth-label res-value" x={w + 6} y={BAR + 1}>
                  {b.text}
                </text>
              </svg>
            )}
          </div>
        );
      })}
    </div>
  );
}

export interface Segment {
  key: string;
  value: number;
  className: string;
}

// One bar split into parts that add up to `total`, with a 2px surface gap between parts.
export function StackedBar({ parts, total, height = 16, tip }: { parts: Segment[]; total: number; height?: number; tip: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  let x = 0;
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div ref={ref} className="res-stack" title={tip}>
      {width > 0 && (
        <svg width={width} height={height} aria-hidden="true">
          {shown.map((p, i) => {
            const w = (p.value / total) * width;
            const gap = i < shown.length - 1 ? 2 : 0;
            const r = i === shown.length - 1 ? barPath(x, 0, Math.max(1, w - gap), height) : '';
            const el = r ? (
              <path key={p.key} className={p.className} d={r} />
            ) : (
              <rect key={p.key} className={p.className} x={x} y={0} width={Math.max(1, w - gap)} height={height} />
            );
            x += w;
            return el;
          })}
        </svg>
      )}
    </div>
  );
}

export interface GridRow {
  label: string;
  accent?: boolean;
  cells: { value: number; text: string; tip: string }[];
}

// Rows by columns, each cell a bar scaled to its column's `max`: small multiples on one grid, so
// how far each column falls can be read straight down it.
export function BarGrid({ columns, rows, label }: { columns: { name: string; max: number }[]; rows: GridRow[]; label: string }) {
  return (
    <table className="res-grid" aria-label={label}>
      <thead>
        <tr>
          <th />
          {columns.map((c) => (
            <th key={c.name}>{c.name}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label}>
            <th scope="row">{r.label}</th>
            {r.cells.map((c, i) => (
              <td key={i} title={c.tip}>
                <GridBar value={c.value} max={columns[i].max} text={c.text} accent={r.accent} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function GridBar({ value, max, text, accent }: { value: number; max: number; text: string; accent?: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const room = Math.max(0, width - text.length * CHAR - 6);
  const w = Math.max(2, (value / max) * room);
  return (
    <div ref={ref} className="res-grid-cell">
      {width > 0 && (
        <svg width={width} height={BAR + 4} aria-hidden="true">
          <path className={accent ? 'res-bar accent' : 'res-bar'} d={barPath(0, 2, w, BAR)} />
          <text className="depth-label res-value" x={w + 4} y={BAR + 1}>
            {text}
          </text>
        </svg>
      )}
    </div>
  );
}
