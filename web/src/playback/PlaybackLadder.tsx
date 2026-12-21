import type { CSSProperties } from 'react';
import type { LevelTotal, Side } from '../lob';
import { CodeLinks } from '../trade/CodeLinks';
import { LADDER_LEVELS } from './session';

// The top LADDER_LEVELS levels a side. Always the same number of rows, so the panel does not
// jump while the book changes many times a second.
export function PlaybackLadder({ asks, bids }: { asks: LevelTotal[]; bids: LevelTotal[] }) {
  const maxQty = Math.max(1, ...asks.map((l) => l.totalQty), ...bids.map((l) => l.totalQty));
  const bestAsk = asks[0]?.price;
  const bestBid = bids[0]?.price;
  const row = (side: Side, l: LevelTotal | undefined, key: string) =>
    l ? (
      <tr
        key={key}
        className={`level ${side === 'sell' ? 'ask' : 'bid'}`}
        style={{ '--depth': `${(l.totalQty / maxQty) * 100}%` } as CSSProperties}
      >
        <td className="num price">{l.price}</td>
        <td className="num">{l.totalQty}</td>
      </tr>
    ) : (
      <tr key={key} className="level blank">
        <td colSpan={2} />
      </tr>
    );
  const pad = (levels: LevelTotal[]) => Array.from({ length: LADDER_LEVELS }, (_, i) => levels[i]);

  return (
    <section className="panel book-panel" aria-labelledby="pb-ladder-title">
      <div className="panel-head">
        <h2 className="panel-title" id="pb-ladder-title">
          Top {LADDER_LEVELS} levels
        </h2>
        <CodeLinks files={['src/order_book.cpp']} />
      </div>
      <table className="ladder pb-ladder">
        <colgroup>
          <col />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th className="num">Price</th>
            <th className="num">Qty</th>
          </tr>
        </thead>
        <tbody>
          {pad(asks)
            .map((l, i) => row('sell', l, `a${i}`))
            .reverse()}
          <tr className="spread-row">
            <td colSpan={2}>
              <span className="spread">
                <span>
                  <span className="ask-word">Ask</span> <b>{bestAsk ?? 'none'}</b>
                </span>
                <span>
                  <span className="bid-word">Bid</span> <b>{bestBid ?? 'none'}</b>
                </span>
                <span>
                  Spread <b>{bestAsk !== undefined && bestBid !== undefined ? bestAsk - bestBid : 'none'}</b>
                </span>
              </span>
            </td>
          </tr>
          {pad(bids).map((l, i) => row('buy', l, `b${i}`))}
        </tbody>
      </table>
    </section>
  );
}
