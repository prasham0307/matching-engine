import { useEffect, useState } from 'react';
import { loadEngine } from '../engine';
import type { LobModule } from '../lob';
import { CodeLinks } from './CodeLinks';
import { Ladder } from './Ladder';
import { OrderEntry } from './OrderEntry';
import { TradeSession } from './session';
import { Tape } from './Tape';

export function TradeTab() {
  const [lob, setLob] = useState<LobModule | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadEngine().then(setLob, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  if (error) return <p className="empty">The engine failed to load: {error}</p>;
  if (!lob) return <p className="empty">Loading the engine.</p>;
  return <Trade lob={lob} />;
}

function Trade({ lob }: { lob: LobModule }) {
  // One session for the page's lifetime; the WASM objects inside it are freed on reset.
  const [session] = useState(() => new TradeSession(lob));
  const [version, setVersion] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const update = () => setVersion(session.version);

  const asks = session.depth('sell');
  const bids = session.depth('buy');
  const selected = selectedId === null ? undefined : session.order(selectedId);
  const verify = session.verify;

  return (
    <div className="trade">
      <section className="summary" aria-label="Latest action and book statistics">
        <div className="summary-action">
          <span className="summary-label">Latest action</span>
          <p className="summary-text flash-text" key={version} aria-live="polite">
            {session.explanation}
          </p>
        </div>
        <div className="summary-meta">
          <dl className="stats">
            <div>
              <dt>Resting orders</dt>
              <dd>{session.restingOrders()}</dd>
            </div>
            <div>
              <dt>Ask levels</dt>
              <dd>{asks.length}</dd>
            </div>
            <div>
              <dt>Bid levels</dt>
              <dd>{bids.length}</dd>
            </div>
            <div>
              <dt>Trades</dt>
              <dd>{session.tradeCount()}</dd>
            </div>
          </dl>
          <div className="verify">
            <label>
              <input
                type="checkbox"
                checked={verify.status !== 'off'}
                onChange={(e) => {
                  session.setVerify(e.target.checked);
                  update();
                }}
              />
              Verify
            </label>
            {verify.status === 'agree' && (
              <span className="verify-msg">
                <span className="dot dot-ok" aria-hidden="true" />
                Reference matcher agrees
                <span className="faint">({verify.checked} actions)</span>
              </span>
            )}
            {verify.status === 'mismatch' && (
              <span className="verify-msg bad" role="alert">
                <span className="dot dot-bad" aria-hidden="true" />
                {verify.message}
              </span>
            )}
            {verify.status === 'off' && <span className="faint">Not checking against the reference matcher</span>}
            {import.meta.env.DEV && verify.status === 'agree' && (
              <button
                type="button"
                className="btn btn-quiet"
                title="Development builds only: changes the reference book alone"
                onClick={() => {
                  session.forceMismatch();
                  update();
                }}
              >
                Force mismatch (dev)
              </button>
            )}
            <CodeLinks files={['src/naive_matcher.cpp']} />
          </div>
        </div>
      </section>

      <div className="trade-grid">
        <OrderEntry
          onSubmit={(f) => {
            session.submit(f);
            update();
          }}
          onReset={() => {
            session.reset();
            setSelectedId(null);
            update();
          }}
          onExample={() => {
            session.loadExample();
            setSelectedId(null);
            update();
          }}
          onRandom={() => {
            session.addRandom();
            update();
          }}
        />
        <Ladder
          asks={asks}
          bids={bids}
          changed={session.changed}
          version={version}
          selected={selected}
          onSelect={setSelectedId}
          onCancel={(id) => {
            session.cancel(id);
            setSelectedId(null);
            update();
          }}
          onModify={(id, price, qty) => {
            session.modify(id, price, qty);
            update();
          }}
        />
        <Tape tape={session.tape} flashFromSeq={session.flashFromSeq} />
      </div>
    </div>
  );
}
