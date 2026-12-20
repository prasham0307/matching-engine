import { useEffect, useState } from 'react';
import { EngineStatus } from './EngineStatus';
import { Theme, useTheme } from './theme';
import { TradeTab } from './trade/TradeTab';

const REPO_URL = 'https://github.com/prasham0307/matching-engine';

const TABS = [
  { id: 'trade', label: 'Trade', blurb: 'Place orders against a live book and watch them match.' },
  { id: 'explain', label: 'Explain', blurb: 'How price-time priority, the book and the data structures work.' },
  { id: 'playback', label: 'Playback', blurb: 'Replay a stream of orders, step by step.' },
  { id: 'results', label: 'Results', blurb: 'Measured speed and the NSE replay comparison.' },
] as const;
type TabId = (typeof TABS)[number]['id'];

// The tab lives in the URL hash (#trade, #explain, ...) so it survives a reload and can be linked.
function tabFromHash(): TabId {
  const id = window.location.hash.slice(1);
  return TABS.some((t) => t.id === id) ? (id as TabId) : 'trade';
}

export function App() {
  const [tab, setTab] = useState<TabId>(tabFromHash);
  const [theme, setTheme] = useTheme();

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const current = TABS.find((t) => t.id === tab)!;
  return (
    <div className="page">
      <header className="header">
        <div className="brand">
          <h1 className="brand-name">matching-engine</h1>
          <p className="brand-desc">A C++20 limit order book matching engine, running in your browser through WebAssembly.</p>
        </div>
        <div className="header-right">
          <EngineStatus />
          <ThemeToggle theme={theme} onChange={setTheme} />
          <a className="btn" href={REPO_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
        </div>
      </header>
      <nav className="tabs" aria-label="Sections">
        {TABS.map((t) => (
          <a key={t.id} href={`#${t.id}`} className="tab" aria-current={t.id === tab ? 'page' : undefined}>
            {t.label}
          </a>
        ))}
      </nav>

      <main className="main">
        {tab === 'trade' ? (
          <TradeTab />
        ) : (
          <section className="panel placeholder" aria-labelledby="tab-title">
            <div className="panel-head">
              <h2 className="panel-title" id="tab-title">
                {current.label}
              </h2>
            </div>
            <div className="panel-body">
              <p>{current.blurb}</p>
              <p className="faint">Not built yet.</p>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

function ThemeToggle({ theme, onChange }: { theme: Theme; onChange: (t: Theme) => void }) {
  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className="btn" onClick={() => onChange(next)} aria-label={`Switch to ${next} mode`}>
      {theme === 'dark' ? 'Light' : 'Dark'}
    </button>
  );
}
