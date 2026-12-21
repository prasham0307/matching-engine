import { useEffect, useRef, useState } from 'react';
import { loadEngine } from '../engine';
import type { LobModule } from '../lob';
import { CodeLinks } from '../trade/CodeLinks';
import { Tape } from '../trade/Tape';
import { PlaybackLadder } from './PlaybackLadder';
import { DEFAULT_SEED, FlowKind, PlaybackSession } from './session';
import { SpreadChart } from './SpreadChart';

type Speed = 10 | 100 | 1000 | 'max';
const SPEEDS: { value: Speed; label: string }[] = [
  { value: 10, label: '10' },
  { value: 100, label: '100' },
  { value: 1000, label: '1,000' },
  { value: 'max', label: 'Max' },
];
const FLOWS: { value: FlowKind; label: string }[] = [
  { value: 'market', label: 'Market-like' },
  { value: 'benchmark', label: 'Benchmark workload' },
];
const FRAME_MS = 33; // render at most about 30 times a second
const MAX_BUDGET_MS = 10; // engine time per animation frame at "as fast as possible"

// Kept outside the component so leaving the tab and coming back resumes the same run, paused.
let kept: { session: PlaybackSession; speed: Speed } | null = null;

export function PlaybackTab() {
  const [lob, setLob] = useState<LobModule | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    loadEngine().then(setLob, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  if (error) return <p className="empty">The engine failed to load: {error}</p>;
  if (!lob) return <p className="empty">Loading the engine.</p>;
  return <Player lob={lob} />;
}

const fmt = (n: number) => n.toLocaleString('en-US');

function Player({ lob }: { lob: LobModule }) {
  const [session, setSession] = useState(() => kept?.session ?? new PlaybackSession(lob, DEFAULT_SEED));
  const [speed, setSpeed] = useState<Speed>(kept?.speed ?? 100);
  const [playing, setPlaying] = useState(false);
  const [seedText, setSeedText] = useState(String(session.seed));
  const [, setFrame] = useState(0);
  const flashFrom = useRef(Infinity);
  const render = () => setFrame((f) => f + 1);

  useEffect(() => {
    kept = { session, speed };
  }, [session, speed]);

  // Starts over with a new session (new seed, flow or a change to verification).
  const restart = (seed: number, verify: boolean, kind: FlowKind = session.kind) => {
    const next = new PlaybackSession(lob, seed, verify, kind);
    session.dispose();
    setSession(next);
    setSeedText(String(seed));
    flashFrom.current = Infinity;
  };

  useEffect(() => {
    if (!playing) {
      // Actions applied since the last drawn frame still need a point on the chart.
      session.sample();
      render();
      return;
    }
    let raf = 0;
    let last = performance.now();
    let lastRender = 0;
    let carry = 0;
    let firstSeq = session.trades + 1;
    session.startClock(performance.now());
    const tick = (now: number) => {
      const dt = Math.min(now - last, 100); // a hidden tab does not catch up in one burst
      last = now;
      if (speed === 'max') session.runFor(MAX_BUDGET_MS);
      else {
        carry += (speed * dt) / 1000;
        const n = Math.floor(carry);
        carry -= n;
        session.step(n);
      }
      session.mark(performance.now());
      if (now - lastRender >= FRAME_MS || session.stopped) {
        lastRender = now;
        session.sample();
        // New tape rows flash only at speeds slow enough to follow.
        flashFrom.current = speed === 10 || speed === 100 ? firstSeq : Infinity;
        firstSeq = session.trades + 1;
        render();
      }
      if (session.stopped) setPlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, session]);

  const stepOnce = () => {
    const firstSeq = session.trades + 1;
    session.step(1);
    session.sample();
    flashFrom.current = firstSeq;
    render();
  };

  const seed = Number(seedText);
  const seedValid = /^\d+$/.test(seedText.trim()) && seed <= Number.MAX_SAFE_INTEGER;
  const applySeed = () => {
    if (seedValid && seed !== session.seed) restart(seed, session.verify.status !== 'off');
  };

  const verify = session.verify;
  const asks = session.depth('sell');
  const bids = session.depth('buy');

  return (
    <div className="trade">
      <section className="summary" aria-label="Playback controls">
        <div className="pb-controls">
          <div className="pb-buttons">
            <button
              type="button"
              className="btn btn-primary pb-play"
              onClick={() => setPlaying((p) => !p)}
              disabled={session.stopped}
            >
              {playing ? 'Pause' : 'Play'}
            </button>
            <button type="button" className="btn" onClick={stepOnce} disabled={playing || session.stopped}>
              Step
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                setPlaying(false);
                restart(session.seed, verify.status !== 'off');
              }}
            >
              Reset
            </button>
          </div>
          <div className="field pb-speed">
            <span className="field-label" id="speed-label">
              Actions per second
            </span>
            <div className="segmented segmented-4" role="group" aria-labelledby="speed-label">
              {SPEEDS.map((s) => (
                <button key={s.label} type="button" aria-pressed={speed === s.value} onClick={() => setSpeed(s.value)}>
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div className="field pb-flow">
            <span className="field-label" id="flow-label">
              Order flow
            </span>
            <div className="segmented" role="group" aria-labelledby="flow-label">
              {FLOWS.map((f) => (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={session.kind === f.value}
                  onClick={() => {
                    if (f.value !== session.kind) restart(session.seed, session.verify.status !== 'off', f.value);
                  }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          <label className="field pb-seed">
            <span className="field-label">Seed</span>
            <input
              className="input"
              inputMode="numeric"
              autoComplete="off"
              value={seedText}
              aria-invalid={seedValid ? undefined : true}
              onChange={(e) => setSeedText(e.target.value)}
              onBlur={applySeed}
              onKeyDown={(e) => e.key === 'Enter' && applySeed()}
            />
          </label>
        </div>
        <div className="summary-action">
          <span className="summary-label">Latest action</span>
          <p className="summary-text">{session.last}</p>
        </div>
        <div className="summary-meta">
          <dl className="stats">
            <div>
              <dt>Actions</dt>
              <dd>{fmt(session.actions)}</dd>
            </div>
            <div>
              <dt>Trades</dt>
              <dd>{fmt(session.trades)}</dd>
            </div>
            <div>
              <dt>Trades in the last second</dt>
              <dd>{playing ? fmt(session.tradeRate(performance.now())) : 'paused'}</dd>
            </div>
            <div>
              <dt>Resting orders</dt>
              <dd>{fmt(session.restingOrders())}</dd>
            </div>
          </dl>
          <div className="verify">
            <label>
              <input
                type="checkbox"
                checked={verify.status !== 'off'}
                onChange={(e) => {
                  setPlaying(false);
                  restart(session.seed, e.target.checked);
                }}
              />
              Verify
            </label>
            {verify.status === 'agree' && (
              <span className="verify-msg">
                <span className="dot dot-ok" aria-hidden="true" />
                Reference matcher agrees
                <span className="faint">({fmt(verify.checked)} actions)</span>
              </span>
            )}
            {verify.status === 'mismatch' && (
              <span className="verify-msg bad" role="alert">
                <span className="dot dot-bad" aria-hidden="true" />
                {verify.message} Playback stopped.
              </span>
            )}
            {verify.status === 'off' && (
              <span className="faint">
                Off: the reference matcher rescans the book on every action, so it slows playback as the book grows.
                Turning it on starts over from action 1.
              </span>
            )}
            <CodeLinks
              files={[
                session.kind === 'market' ? 'web/src/playback/marketFlow.ts' : 'include/lob/order_generator.hpp',
                'src/naive_matcher.cpp',
              ]}
            />
          </div>
        </div>
      </section>

      <div className="pb-grid">
        <PlaybackLadder asks={asks} bids={bids} />
        <section className="panel pb-chart-panel" aria-label="Best bid and ask over time">
          <SpreadChart samples={session.samples} plot={300} />
          <p className="hint pb-note">
            {session.kind === 'market'
              ? `Market-like flow (seed ${session.seed}), made in this page: the mid price drifts in a slow random walk, limit orders land a few ticks either side of it, about 1 in 12 crosses the spread, and recent or stale orders get cancelled or modified.`
              : `Generated by OrderGenerator (seed ${session.seed}): 55% limit, 10% market, 25% cancel and 10% modify, prices 90 to 110, quantities 1 to 20: the benchmarks' synthetic workload, with its default settings.`}
          </p>
        </section>
        <Tape tape={session.tape} flashFromSeq={flashFrom.current} />
      </div>
    </div>
  );
}
