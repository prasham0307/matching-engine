import { StackedBar } from './Charts';
import { NSE_TRADES, type MatchCounts } from './data';

const fmt = (n: number) => n.toLocaleString('en-US');

// Exact, different and missed as one bar of all NSE trades, with the extra engine trades under it.
export const MATCH_PARTS = [
  { key: 'exact', label: 'Exact', className: 'res-exact' },
  { key: 'different', label: 'Same pair, different quantity', className: 'res-different' },
  { key: 'missed', label: 'Missed by the engine', className: 'res-missed' },
] as const;

export function MatchLegend() {
  return (
    <div className="res-legend">
      {MATCH_PARTS.map((p) => (
        <span key={p.key} className="res-legend-item">
          <span className={`res-swatch ${p.className}`} aria-hidden="true" />
          {p.label}
        </span>
      ))}
      <span className="res-legend-item">
        <span className="res-swatch res-extra" aria-hidden="true" />
        Extra: engine trades NSE never made
      </span>
    </div>
  );
}

export function MatchRow({ c, total = NSE_TRADES }: { c: MatchCounts | (Omit<MatchCounts, 'commit'> & { commit?: string }); total?: number }) {
  return (
    <div className="res-match">
      <div className="res-match-head">
        <span className="res-match-label">
          {c.label}
          {c.commit && <span className="mono faint"> {c.commit}</span>}
        </span>
        <span className="res-match-nums">
          <span className="mono">{fmt(c.exact)}</span> exact, <span className="mono">{fmt(c.different)}</span> different,{' '}
          <span className="mono">{fmt(c.missed)}</span> missed of <span className="mono">{fmt(total)}</span>
        </span>
      </div>
      <StackedBar
        total={total}
        tip={`${c.label}: ${fmt(c.exact)} exact, ${fmt(c.different)} different, ${fmt(c.missed)} missed of ${fmt(total)}`}
        parts={MATCH_PARTS.map((p) => ({ key: p.key, value: c[p.key], className: p.className }))}
      />
      <div className="res-extra-row">
        <StackedBar
          total={total}
          height={8}
          tip={`${c.label}: ${fmt(c.extra)} extra engine trades`}
          parts={[{ key: 'extra', value: c.extra, className: 'res-extra' }]}
        />
        <span className="res-extra-text">
          <span className="mono">{fmt(c.extra)}</span> extra
        </span>
      </div>
    </div>
  );
}
