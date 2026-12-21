import type { Level, Side } from '../lob';

// Every price either book has on one side, highest first (the order both sides are drawn in), so
// Before and After can put the same price on the same row.
export function rowPrices(...books: Level[][]): number[] {
  return [...new Set(books.flat().map((l) => l.price))].sort((a, b) => b - a);
}

interface Props {
  label: string;
  asks: Level[]; // best first
  bids: Level[];
  askRows: number[]; // prices to draw, highest first; from rowPrices
  bidRows: number[];
  acting: number | null;
  matched: number[];
  changed?: Record<Side, Set<number>>;
  cleared?: Record<Side, Set<number>>; // levels that emptied in this step, drawn faded
}

// A read-only depth ladder with the acting order and the orders it matched marked.
export function BookView({ label, asks, bids, askRows, bidRows, acting, matched, changed, cleared }: Props) {
  const rows = (side: Side, levels: Level[], prices: number[]) => {
    const byPrice = new Map(levels.map((l) => [l.price, l]));
    return prices.map((price) => {
      const l = byPrice.get(price);
      const cls = side === 'sell' ? 'ask' : 'bid';
      if (!l) {
        return cleared?.[side].has(price) ? (
          <tr key={price} className={`level ${cls} cleared`}>
            <td className="num price">{price}</td>
            <td className="num">0</td>
            <td className="faint">cleared</td>
          </tr>
        ) : (
          <tr key={price} className="level blank" aria-hidden="true">
            <td colSpan={3} />
          </tr>
        );
      }
      const isChanged = changed?.[side].has(l.price) ?? false;
      return (
        <tr key={price} className={`level ${cls}${isChanged ? ' changed' : ''}`}>
          <td className="num price">{l.price}</td>
          <td className="num">{l.totalQty}</td>
          <td>
            <div className="queue">
              {l.orders.map((o) => {
                const mark = o.id === acting ? 'acting' : matched.includes(o.id) ? 'matched' : undefined;
                return (
                  <span key={o.id} className={`order static${mark ? ` order-${mark}` : ''}`} title={mark ? `#${o.id}, ${mark}` : undefined}>
                    <span className="oid">#{o.id}</span>
                    <span>{o.remaining}</span>
                  </span>
                );
              })}
            </div>
          </td>
        </tr>
      );
    });
  };

  return (
    <div className="bookview">
      <p className="section-label bookview-label">{label}</p>
      <table className="ladder">
        <colgroup>
          <col className="c-price" />
          <col className="c-qty" />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th className="num">Price</th>
            <th className="num">Qty</th>
            <th>Queue, front first</th>
          </tr>
        </thead>
        <tbody>
          {askRows.length === 0 ? (
            <tr className="empty-row">
              <td colSpan={3}>No asks</td>
            </tr>
          ) : (
            rows('sell', asks, askRows)
          )}
          <tr className="spread-row">
            <td colSpan={3}>
              <span className="spread">
                <span>
                  <span className="ask-word">Asks</span> above
                </span>
                <span>
                  <span className="bid-word">Bids</span> below
                </span>
              </span>
            </td>
          </tr>
          {bidRows.length === 0 ? (
            <tr className="empty-row">
              <td colSpan={3}>No bids</td>
            </tr>
          ) : (
            rows('buy', bids, bidRows)
          )}
        </tbody>
      </table>
    </div>
  );
}
