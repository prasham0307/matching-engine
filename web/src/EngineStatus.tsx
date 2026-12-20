import { useEffect, useState } from 'react';
import { loadEngine } from './engine';

type Status =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; bid: number | null; ask: number | null };

// Loads the engine and places one hard-coded order (buy 10 at 100 on symbol 1), then shows the
// best bid and ask the engine reports.
export function EngineStatus() {
  const [status, setStatus] = useState<Status>({ state: 'loading' });

  useEffect(() => {
    let live = true;
    loadEngine()
      .then((lob) => {
        const engine = new lob.Engine();
        engine.submitLimit(1, 1, 'buy', 100, 10);
        const result: Status = { state: 'ready', bid: engine.bestBid(1), ask: engine.bestAsk(1) };
        engine.delete();
        if (live) setStatus(result);
      })
      .catch((e: unknown) => {
        if (live) setStatus({ state: 'error', message: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      live = false;
    };
  }, []);

  if (status.state === 'loading') {
    return <p className="status" role="status">Loading engine...</p>;
  }
  if (status.state === 'error') {
    return (
      <p className="status status-error" role="alert">
        Engine failed to load: {status.message}
      </p>
    );
  }
  return (
    <div className="status status-ready" role="status">
      <span className="dot" aria-hidden="true" />
      <strong>Engine ready</strong>
      <span className="muted">after one order: buy 10 at 100</span>
      <span className="quote">
        <span>
          Best bid <b>{status.bid ?? 'none'}</b>
        </span>
        <span>
          Best ask <b>{status.ask ?? 'none'}</b>
        </span>
      </span>
    </div>
  );
}
