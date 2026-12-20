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

  // A compact line in the header: the self-test result is in the tooltip.
  if (status.state === 'loading') {
    return (
      <span className="engine-status" role="status">
        <span className="dot" aria-hidden="true" />
        <span className="label">Loading engine</span>
      </span>
    );
  }
  if (status.state === 'error') {
    return (
      <span className="engine-status" role="alert" title={status.message}>
        <span className="dot dot-bad" aria-hidden="true" />
        <span className="label">Engine failed to load</span>
      </span>
    );
  }
  return (
    <span
      className="engine-status"
      role="status"
      title={`Self-test: after buy 10 at 100, best bid ${status.bid ?? 'none'}, best ask ${status.ask ?? 'none'}`}
    >
      <span className="dot dot-ok" aria-hidden="true" />
      <span className="label">Engine ready</span>
    </span>
  );
}
