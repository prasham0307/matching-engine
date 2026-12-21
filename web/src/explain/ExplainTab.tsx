import { useEffect, useRef, useState } from 'react';
import { loadEngine } from '../engine';
import type { LobModule } from '../lob';
import { CodeLinks } from '../trade/CodeLinks';
import { BookView, rowPrices } from './BookView';
import { buildWalkthrough, WalkStep } from './walkthrough';

export function ExplainTab() {
  const [lob, setLob] = useState<LobModule | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadEngine().then(setLob, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  if (error) return <p className="empty">The engine failed to load: {error}</p>;
  if (!lob) return <p className="empty">Loading the engine.</p>;
  return <Walkthrough lob={lob} />;
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

function Walkthrough({ lob }: { lob: LobModule }) {
  const [steps] = useState(() => buildWalkthrough(lob));
  const [i, setI] = useState(0);
  const last = steps.length - 1;
  const go = (n: number) => setI(Math.max(0, Math.min(last, n)));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      if (e.key === 'ArrowRight') setI((n) => Math.min(last, n + 1));
      if (e.key === 'ArrowLeft') setI((n) => Math.max(0, n - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [last]);

  // On a phone the step list scrolls sideways; keep the current step in view.
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[aria-current="step"]');
    const list = listRef.current;
    if (el && list && list.scrollWidth > list.clientWidth) list.scrollTo({ left: el.offsetLeft - list.offsetLeft - 16, behavior: 'smooth' });
  }, [i]);

  const step = steps[i];
  return (
    <div className="explain">
      <nav className="panel steps" aria-label="Steps">
        <div className="panel-head">
          <h2 className="panel-title">Price-time priority</h2>
        </div>
        <ol className="step-list" ref={listRef}>
          {steps.map((s, n) => (
            <li key={n}>
              <button type="button" className="step-link" aria-current={n === i ? 'step' : undefined} onClick={() => go(n)}>
                <span className="step-num">{n}</span>
                <span>{s.title}</span>
              </button>
            </li>
          ))}
        </ol>
        <p className="hint steps-foot">
          The books and trades on each step come from the engine, checked against the reference matcher.
        </p>
      </nav>

      <section className="panel" aria-labelledby="step-title" aria-live="polite">
        <div className="panel-head">
          <h2 className="panel-title" id="step-title">
            {i === 0 ? step.title : `Step ${i} of ${last}: ${step.title}`}
          </h2>
          <div className="step-controls">
            <button type="button" className="btn" onClick={() => go(i - 1)} disabled={i === 0}>
              Previous
            </button>
            <button type="button" className="btn btn-primary" onClick={() => go(i + 1)} disabled={i === last}>
              Next
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => go(0)} disabled={i === 0}>
              Restart
            </button>
          </div>
        </div>
        <StepBody step={step} />
        <p className="hint key-hint explain-keys">
          <span className="nowrap">
            <kbd>←</kbd> and <kbd>→</kbd> move between steps.
          </span>
        </p>
      </section>
    </div>
  );
}

function StepBody({ step }: { step: WalkStep }) {
  // Both books share one set of rows, so a price sits on the same row before and after.
  const askRows = rowPrices(step.after.asks, step.before?.asks ?? []);
  const bidRows = rowPrices(step.after.bids, step.before?.bids ?? []);
  return (
    <div className="panel-body step-body">
      {step.action && (
        <p className="step-action">
          <span className="summary-label">Action</span> <span className="mono">{step.action}</span>
        </p>
      )}
      <p className="summary-text">{step.result}</p>
      {step.rules.length > 0 && (
        <p className="rules">
          <span className="summary-label">Rule</span>{' '}
          {step.rules.map((r) => (
            <span key={r} className="rule">
              {r}
            </span>
          ))}
        </p>
      )}
      <div className="why">
        {step.why.map((w) => (
          <p key={w}>{w}</p>
        ))}
      </div>

      {step.action && (
        <p className="legend hint">
          <span className="nowrap">
            <span className="order static order-acting">
              <span className="oid">#</span>
            </span>{' '}
            acting order
          </span>
          <span className="nowrap">
            <span className="order static order-matched">
              <span className="oid">#</span>
            </span>{' '}
            matched against it
          </span>
          <span className="nowrap">
            <span className="legend-changed" aria-hidden="true" /> level changed
          </span>
        </p>
      )}

      <div className={step.before ? 'books' : 'books books-one'}>
        {step.before && (
          <BookView
            label="Before"
            asks={step.before.asks}
            bids={step.before.bids}
            askRows={askRows}
            bidRows={bidRows}
            acting={step.acting}
            matched={step.matched}
          />
        )}
        <BookView
          label={step.before ? 'After' : 'Book'}
          asks={step.after.asks}
          bids={step.after.bids}
          askRows={askRows}
          bidRows={bidRows}
          acting={step.acting}
          matched={step.matched}
          changed={step.changed}
          cleared={step.cleared}
        />
      </div>

      {step.action && (
        <div className="step-trades">
          <p className="section-label">Trades from this step</p>
          {step.trades.length === 0 ? (
            <p className="faint">None.</p>
          ) : (
            <table className="tape">
              <thead>
                <tr>
                  <th>Maker</th>
                  <th>Taker</th>
                  <th>Price</th>
                  <th>Qty</th>
                </tr>
              </thead>
              <tbody>
                {step.trades.map((t, n) => (
                  <tr key={n}>
                    <td>#{t.maker}</td>
                    <td>
                      #{t.taker}
                      {step.side && <span className={`taker-side ${step.side}`}>{step.side}</span>}
                    </td>
                    <td className={step.side ?? undefined}>{t.price}</td>
                    <td>{t.qty}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      <CodeLinks files={['src/order_book.cpp', 'include/lob/price_levels.hpp']} />
    </div>
  );
}
