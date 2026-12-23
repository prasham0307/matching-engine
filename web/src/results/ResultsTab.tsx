import type { ReactNode } from 'react';
import { BarGrid, Bars } from './Charts';
import { MatchLegend, MatchRow } from './Match';
import {
  CHECKS,
  EXTRA_CAUSES,
  FOOTNOTE,
  LATENCY_TEXT,
  LEFT_TEXT,
  MISSED_CAUSES,
  NSE_MATCH,
  NSE_TEXT,
  STEPS_TEXT,
  VERSIONS,
  WINDOWS,
  WINDOWS_TEXT,
} from './data';
import { ReplayPanel } from './ReplayPanel';

const RESULTS_MD = 'https://github.com/prasham0307/matching-engine/blob/main/docs/RESULTS.md';
const fmt = (n: number) => n.toLocaleString('en-US');
const PCTS = [
  ['p50', 'p50'],
  ['p99', 'p99'],
  ['p999', 'p99.9'],
] as const;

function Finding({ id, title, caption, children, wide }: { id: string; title: string; caption: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <section className={wide ? 'panel res-section res-wide' : 'panel res-section'} aria-labelledby={id}>
      <h2 className="res-title" id={id}>
        {title}
      </h2>
      <div className="res-chart">{children}</div>
      <p className="res-caption">{caption}</p>
    </section>
  );
}

export function ResultsTab() {
  const last = VERSIONS[VERSIONS.length - 1];
  return (
    <div className="results">
      <Finding id="res-steps" title={STEPS_TEXT.title} caption={STEPS_TEXT.caption}>
        <h3 className="res-sub">Orders per second, by version</h3>
        <Bars
          label="Orders per second by version"
          max={last.ordersPerSec}
          bars={VERSIONS.map((v) => ({
            label: v.short,
            sub: `${fmt(v.instructions)} instructions and ${v.allocCalls} allocator calls per order`,
            value: v.ordersPerSec,
            text: `${v.ordersPerSec.toFixed(2)}M`,
            tip: `${v.name}: ${v.ordersPerSec.toFixed(2)}M orders/sec, ${v.instructions} instructions and ${v.allocCalls} allocator calls per order`,
            accent: v === last,
          }))}
        />
      </Finding>

      <Finding id="res-latency" title={LATENCY_TEXT.title} caption={LATENCY_TEXT.caption}>
        <h3 className="res-sub">Latency per operation, by version; each column scaled to its baseline</h3>
        <BarGrid
          label="Latency percentiles by version"
          columns={PCTS.map(([key, name]) => ({ name: `${name}, ns`, max: VERSIONS[0][key] }))}
          rows={VERSIONS.map((v) => ({
            label: v.short,
            accent: v === last,
            cells: PCTS.map(([key, name]) => ({ value: v[key], text: fmt(v[key]), tip: `${v.name}: ${name} ${fmt(v[key])} ns` })),
          }))}
        />
      </Finding>

      <Finding id="res-nse" title={NSE_TEXT.title} caption={NSE_TEXT.caption} wide>
        <MatchLegend />
        {[NSE_MATCH.before, NSE_MATCH.after].map((c) => (
          <MatchRow key={c.commit} c={c} />
        ))}
      </Finding>

      <ReplayPanel />

      <Finding id="res-left" title={LEFT_TEXT.title} caption={LEFT_TEXT.caption}>
        <h3 className="res-sub">NSE trades the engine missed ({NSE_MATCH.after.missed})</h3>
        <Bars
          label="Missed trades by cause"
          max={MISSED_CAUSES[0].count}
          bars={MISSED_CAUSES.map((c) => ({ label: c.label, value: c.count, text: fmt(c.count), tip: `${c.label}: ${c.count}`, accent: c.group === 'spread' }))}
        />
        <h3 className="res-sub res-gap">Engine trades NSE never made ({NSE_MATCH.after.extra})</h3>
        <Bars
          label="Extra trades by cause"
          max={MISSED_CAUSES[0].count}
          bars={EXTRA_CAUSES.map((c) => ({ label: c.label, value: c.count, text: fmt(c.count), tip: `${c.label}: ${c.count}`, accent: c.group === 'spread' }))}
        />
      </Finding>

      <Finding id="res-windows" title={WINDOWS_TEXT.title} caption={WINDOWS_TEXT.caption}>
        <h3 className="res-sub">Resting orders on the slow std::map fallback</h3>
        <Bars
          label="Share of resting orders on the fallback"
          max={100}
          bars={[
            { label: 'Window at price 0', value: WINDOWS.fallbackBefore, text: `${WINDOWS.fallbackBefore}%`, tip: `Window at 0: ${WINDOWS.fallbackBefore}% on the fallback` },
            { label: 'Centred on each contract', value: WINDOWS.fallbackAfter, text: `${WINDOWS.fallbackAfter}%`, tip: `Centred: ${WINDOWS.fallbackAfter}% on the fallback`, accent: true },
          ]}
        />
        <h3 className="res-sub res-gap">Matching speed, events per second</h3>
        <Bars
          label="Matching events per second"
          max={WINDOWS.matchingBefore}
          bars={[
            { label: 'Window at price 0', value: WINDOWS.matchingBefore, text: fmt(WINDOWS.matchingBefore), tip: `Window at 0: ${fmt(WINDOWS.matchingBefore)} events/s` },
            { label: 'Centred on each contract', value: WINDOWS.matchingAfter, text: fmt(WINDOWS.matchingAfter), tip: `Centred: ${fmt(WINDOWS.matchingAfter)} events/s`, accent: true },
          ]}
        />
      </Finding>

      <section className="panel res-section res-wide" aria-labelledby="res-checks">
        <h2 className="res-title" id="res-checks">
          Correctness is checked first: a speed figure counts only if the trades are right.
        </h2>
        <ul className="res-checks">
          {CHECKS.map((c) => (
            <li key={c.name}>
              <strong>{c.name}.</strong> {c.text}
            </li>
          ))}
        </ul>
      </section>

      <p className="res-footnote">
        {FOOTNOTE.text} Every figure here is copied from{' '}
        <a href={RESULTS_MD} target="_blank" rel="noreferrer">
          docs/RESULTS.md
        </a>{' '}
        or the README, where the method and the raw runs are.
      </p>
    </div>
  );
}
