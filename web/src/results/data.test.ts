import { describe, expect, it } from 'vitest';
import * as data from './data';
import type { Doc, Source } from './data';

import readme from '../../../README.md?raw';
import resultsMd from '../../../docs/RESULTS.md?raw';

const unix = (s: string) => s.replace(/\r\n/g, '\n');
const DOCS: Record<Doc, string> = { 'README.md': unix(readme), 'docs/RESULTS.md': unix(resultsMd) };

// Numbers as written in prose: 1,384 or 6.07 or 58.6. A number glued to a letter before it
// (p99.9, WSL2, d21aee0) is a name, not a figure, and is skipped.
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(?<![A-Za-z0-9.,])\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?<![A-Za-z0-9.,])\d+(?:\.\d+)?/g)) {
    out.push(Number(m[0].replace(/,/g, '')));
  }
  return out;
}

const inDocs = new Set([...numbersIn(DOCS['README.md']), ...numbersIn(DOCS['docs/RESULTS.md'])]);

function sources(): Source[] {
  const all: Source[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      if ('quote' in v && 'doc' in v) all.push(v as Source);
      else Object.values(v).forEach(walk);
    }
  };
  walk(data);
  return all;
}

// Every number in data.ts: numeric fields, and numbers written inside text (quotes excluded,
// since they are checked against the docs as a whole).
function figures(): { where: string; n: number }[] {
  const out: { where: string; n: number }[] = [];
  const walk = (v: unknown, where: string) => {
    if (typeof v === 'number') out.push({ where, n: v });
    else if (typeof v === 'string') numbersIn(v).forEach((n) => out.push({ where, n }));
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${where}[${i}]`));
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) if (k !== 'quote' && k !== 'doc') walk(x, `${where}.${k}`);
    }
  };
  for (const [k, v] of Object.entries(data)) if (k !== 'NSE_SAMPLE_PAGE') walk(v, k);
  return out;
}

const quoteHas = (s: Source, ...ns: number[]) => {
  const there = numbersIn(s.quote);
  for (const n of ns) expect(there, `${n} in "${s.quote}"`).toContain(n);
};

describe('results data', () => {
  it('quotes every source exactly', () => {
    const all = sources();
    expect(all.length).toBeGreaterThan(10);
    for (const s of all) expect(DOCS[s.doc], `${s.doc}: ${s.quote}`).toContain(s.quote);
  });

  it('has every number of a figure in that figure\'s quote', () => {
    for (const v of data.VERSIONS) {
      quoteHas(v.latency, v.p50, v.p99, v.p999, v.ordersPerSec);
      quoteHas(v.profile, v.instructions, v.allocCalls);
    }
    const m = data.NSE_MATCH;
    for (const c of [m.before, m.after]) quoteHas(m.source, c.exact, c.different, c.missed, c.extra);
    quoteHas(data.NSE_TOTAL_SOURCE, data.NSE_TRADES);
    for (const c of data.MISSED_CAUSES) quoteHas(data.MISSED_SOURCE, c.count);
    for (const c of data.EXTRA_CAUSES) quoteHas(data.EXTRA_SOURCE, c.count);
    const w = data.WINDOWS;
    quoteHas(w.fallbackSource, w.fallbackBefore, w.fallbackAfter);
    quoteHas(w.matchingSource, w.matchingBefore, w.matchingAfter);
  });

  it('writes no number that is not in README.md or docs/RESULTS.md', () => {
    const all = figures();
    expect(all.length).toBeGreaterThan(80);
    const missing = all.filter((f) => !inDocs.has(f.n));
    expect(missing).toEqual([]);
  });

  it('adds up: each before and after row covers the 1,384 NSE trades', () => {
    for (const c of [data.NSE_MATCH.before, data.NSE_MATCH.after]) {
      expect(c.exact + c.different + c.missed).toBe(data.NSE_TRADES);
    }
    expect(data.MISSED_CAUSES.reduce((a, c) => a + c.count, 0)).toBe(data.NSE_MATCH.after.missed);
    expect(data.EXTRA_CAUSES.reduce((a, c) => a + c.count, 0)).toBe(data.NSE_MATCH.after.extra);
  });

  it('reads numbers as prose writes them', () => {
    expect(numbersIn('from 6.07M to 10.51M, 1,384 trades, p99.9 of 414 ns on WSL2 (d21aee0)')).toEqual([
      6.07, 10.51, 1384, 414,
    ]);
  });
});
