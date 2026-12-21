import { useEffect, useRef, useState } from 'react';
import type { NseContract, NseTradeRow } from '../lob';
import { CodeLinks } from '../trade/CodeLinks';
import { NSE_MATCH, NSE_SAMPLE_PAGE, NSE_TRADES } from './data';
import type { FromWorker, InputFile } from './replayJob';
import { MatchLegend, MatchRow } from './Match';

type Done = Extract<FromWorker, { type: 'done' }>;
type State =
  | { kind: 'idle' }
  | { kind: 'running'; stage: string; fraction: number; names: string }
  | { kind: 'error'; message: string }
  | { kind: 'done'; run: Done; names: string };

// The last finished run survives a switch to another tab.
let kept: State = { kind: 'idle' };

const fmt = (n: number) => n.toLocaleString('en-US');
const rupees = (paise: number) => (paise / 100).toFixed(2);

// "Replay it yourself": the visitor's own copy of NSE's sample goes through the same comparison
// as nse_compare, in a Web Worker, without leaving the browser.
export function ReplayPanel() {
  const [state, setState] = useState<State>(kept);
  const worker = useRef<Worker | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    kept = state.kind === 'running' ? { kind: 'idle' } : state;
  }, [state]);
  useEffect(() => () => worker.current?.terminate(), []);

  const start = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const names = [...list].map((f) => f.name).join(', ');
    setState({ kind: 'running', stage: 'Reading the files', fraction: 0, names });
    const files: InputFile[] = await Promise.all([...list].map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
    worker.current?.terminate();
    const w = new Worker(new URL('./nseWorker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    // The worker is stopped as soon as it answers: a full run holds hundreds of MB of books.
    w.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data;
      if (m.type === 'progress') setState({ kind: 'running', stage: m.stage, fraction: m.fraction, names });
      else {
        w.terminate();
        worker.current = null;
        setState(m.type === 'done' ? { kind: 'done', run: m, names } : { kind: 'error', message: m.message });
      }
    };
    w.onerror = (e) => {
      w.terminate();
      worker.current = null;
      setState({ kind: 'error', message: e.message || 'The worker stopped unexpectedly (perhaps out of memory).' });
    };
    w.postMessage({ files }, files.map((f) => f.bytes.buffer));
    if (input.current) input.current.value = '';
  };

  const running = state.kind === 'running';
  return (
    <section className="panel res-section res-wide replay" aria-labelledby="res-replay">
      <div className="replay-head">
        <h2 className="res-title" id="res-replay">
          Replay it yourself
        </h2>
        <CodeLinks files={['src/nse_compare.cpp', 'web/src/results/replayJob.ts']} />
      </div>
      <p className="replay-intro">
        Download NSE&apos;s free sample (&quot;Sample Files for F&amp;O Order &amp; Trade Data&quot;, the file{' '}
        <span className="mono">Sample_FOsegment.zip</span>) from{' '}
        <a href={NSE_SAMPLE_PAGE} target="_blank" rel="noreferrer">
          NSE&apos;s historical data page
        </a>
        , then pick the zip or the two .txt files inside it. <strong>Your file is read only inside this browser and is never uploaded.</strong>{' '}
        Parsing, conversion, the replay and the comparison all run here in WebAssembly, in a background worker, with the same code as the
        nse_compare tool. It needs a desktop browser with plenty of free memory.
      </p>
      <div className="replay-pick">
        <label className={running ? 'btn btn-primary disabled' : 'btn btn-primary'}>
          {state.kind === 'done' ? 'Pick other files' : 'Pick the zip or the two .txt files'}
          <input
            ref={input}
            type="file"
            accept=".zip,.txt"
            multiple
            disabled={running}
            className="visually-hidden"
            onChange={(e) => void start(e.target.files)}
          />
        </label>
        {state.kind !== 'idle' && state.kind !== 'error' && <span className="faint replay-names">{state.names}</span>}
      </div>

      {state.kind === 'running' && (
        <div className="replay-progress">
          <div className="replay-stage">
            <span>{state.stage}</span>
            <span className="mono">{Math.round(state.fraction * 100)}%</span>
          </div>
          <div
            className="replay-bar"
            role="progressbar"
            aria-label="Replay progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(state.fraction * 100)}
          >
            <div className="replay-bar-fill" style={{ width: `${state.fraction * 100}%` }} />
          </div>
        </div>
      )}
      {state.kind === 'error' && (
        <p className="replay-error" role="alert">
          {state.message}
        </p>
      )}
      {state.kind === 'done' && <ReplayResult run={state.run} />}
    </section>
  );
}

function ReplayResult({ run }: { run: Done }) {
  const r = run.result;
  const published = NSE_MATCH.after;
  const same =
    r.nseTrades === NSE_TRADES &&
    r.match.exact === published.exact &&
    r.match.different === published.different &&
    r.match.missed === published.missed &&
    r.match.extra === published.extra;
  const rows = [
    ['Exact: same pair, price and quantity', r.match.exact, published.exact],
    ['Same pair, different quantity', r.match.different, published.different],
    ['NSE trades the engine missed', r.match.missed, published.missed],
    ['Engine trades NSE never made (extra)', r.match.extra, published.extra],
  ] as const;
  return (
    <div className="replay-result" aria-live="polite">
      <p className="replay-summary">
        {same ? (
          <strong>Your run matches the published result exactly.</strong>
        ) : (
          <strong>Your files give a different result from the published one, so they are probably not NSE&apos;s sample.</strong>
        )}{' '}
        <span className="muted">
          Window {r.windowFrom} to {r.windowTo.slice(11)} IST, {fmt(r.eventsApplied)} events replayed, {fmt(r.nseTrades)} NSE trades and{' '}
          {fmt(r.engineTrades)} engine trades in it, {run.seconds.toFixed(1)} s in this browser.
        </span>
      </p>
      <MatchLegend />
      <MatchRow c={{ label: 'Your run', ...r.match }} total={r.nseTrades} />

      <div className="replay-tables">
        <table className="tape res-table">
          <caption>Match</caption>
          <thead>
            <tr>
              <th>Outcome</th>
              <th>Your run</th>
              <th>Published</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, yours, pub]) => (
              <tr key={name}>
                <td>{name}</td>
                <td>{fmt(yours)}</td>
                <td className={yours === pub ? 'faint' : 'replay-diff'}>{fmt(pub)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <CauseTable title="Why NSE trades were missed" causes={r.missedCauses} />
        <CauseTable title="Why the engine made extra trades" causes={r.extraCauses} />
      </div>
      <p className="res-caption">
        Each unmatched trade counts once under the first cause that applies (&quot;first&quot;); &quot;any&quot; counts every trade a cause
        applies to.
      </p>
      <ContractView contracts={r.contracts} />
    </div>
  );
}

function CauseTable({ title, causes }: { title: string; causes: { cause: string; first: number; any: number }[] }) {
  return (
    <table className="tape res-table">
      <caption>{title}</caption>
      <thead>
        <tr>
          <th>Cause</th>
          <th>First</th>
          <th>Any</th>
        </tr>
      </thead>
      <tbody>
        {causes.map((c) => (
          <tr key={c.cause} className={c.first === 0 && c.any === 0 ? 'faint' : undefined}>
            <td className="res-cause">{c.cause}</td>
            <td>{fmt(c.first)}</td>
            <td>{fmt(c.any)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const MARK_TEXT: Record<NseTradeRow['mark'], string> = {
  exact: 'Exact',
  different: 'Different quantity',
  missed: 'Missed',
  extra: 'Extra',
};

function ContractView({ contracts }: { contracts: NseContract[] }) {
  const sorted = [...contracts].sort((a, b) => b.nse - a.nse || a.name.localeCompare(b.name));
  const [id, setId] = useState(sorted[0]?.id ?? 0);
  const c = sorted.find((x) => x.id === id) ?? sorted[0];
  if (!c) return null;
  const asks = [...(c.book.asks ?? [])].reverse();
  const bids = c.book.bids ?? [];
  return (
    <div className="replay-contract">
      <label className="field replay-select">
        <span className="field-label">Contract ({fmt(contracts.length)} with trades in the window)</span>
        <select className="input" value={c.id} onChange={(e) => setId(Number(e.target.value))}>
          {sorted.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}: {x.nse} NSE trades, {x.exact} exact
            </option>
          ))}
        </select>
      </label>
      <div className="replay-contract-grid">
        <div className="replay-book">
          <h3 className="res-sub">Engine book at the end of the window</h3>
          <table className="ladder">
            <thead>
              <tr>
                <th>Price (Rs)</th>
                <th>Qty</th>
              </tr>
            </thead>
            <tbody>
              {asks.map((l) => (
                <tr key={`a${l.price}`} className="level ask">
                  <td className="price">{rupees(l.price)}</td>
                  <td className="qty">{fmt(l.totalQty)}</td>
                </tr>
              ))}
              <tr className="replay-mid">
                <td colSpan={2}>
                  {asks.length === 0 && bids.length === 0
                    ? 'Empty'
                    : `${fmt(c.book.askLevels ?? 0)} ask and ${fmt(c.book.bidLevels ?? 0)} bid levels`}
                </td>
              </tr>
              {bids.map((l) => (
                <tr key={`b${l.price}`} className="level bid">
                  <td className="price">{rupees(l.price)}</td>
                  <td className="qty">{fmt(l.totalQty)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="res-caption">Top 10 levels a side. The engine&apos;s book, not NSE&apos;s: they differ wherever a trade above is not exact.</p>
        </div>
        <div className="replay-trades">
          <h3 className="res-sub">
            Trades: {c.exact} exact, {c.different} different, {c.missed} missed, {c.extra} extra
          </h3>
          <div className="replay-trades-scroll">
            <table className="tape res-table">
              <thead>
                <tr>
                  <th>Time (IST)</th>
                  <th>Outcome</th>
                  <th>Price (Rs)</th>
                  <th>Qty</th>
                  <th>Buy order</th>
                  <th>Sell order</th>
                </tr>
              </thead>
              <tbody>
                {c.trades.map((t, i) => (
                  <tr key={i}>
                    <td>{t.time}</td>
                    <td>
                      <span className={`replay-mark ${t.mark}`}>{MARK_TEXT[t.mark]}</span>
                    </td>
                    <td>{rupees(t.nsePrice ?? t.enginePrice!)}</td>
                    <td>
                      {t.mark === 'different' ? (
                        <span title="NSE quantity, then the engine's">
                          {fmt(t.nseQty!)} / {fmt(t.engineQty!)}
                        </span>
                      ) : (
                        fmt(t.nseQty ?? t.engineQty!)
                      )}
                    </td>
                    <td>{t.buy}</td>
                    <td>{t.sell}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="res-caption">
            Missed: NSE made the trade and the engine did not. Extra: the engine made it and NSE did not. For a different quantity, NSE&apos;s
            quantity comes first.
          </p>
        </div>
      </div>
    </div>
  );
}
