import type { Level, Side } from '../lob';

interface Props {
  label: string;
  asks: Level[]; // best first
  bids: Level[];
  acting: number | null;
  matched: number[];
  changed?: Record<Side, Set<number>>;
}

// A read-only depth ladder with the acting order and the orders it matched marked.
export function BookView({ label, asks, bids, acting, matched, changed }: Props) {
  const rows = (side: Side, levels: Level[]) =>
    levels.map((l) => {
      const isChanged = changed?.[side].has(l.price) ?? false;
      return (
        <tr key={l.price} className={`level ${side === 'sell' ? 'ask' : 'bid'}${isChanged ? ' changed' : ''}`}>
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
          {asks.length === 0 ? (
            <tr className="empty-row">
              <td colSpan={3}>No asks</td>
            </tr>
          ) : (
            rows('sell', [...asks].reverse())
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
          {bids.length === 0 ? (
            <tr className="empty-row">
              <td colSpan={3}>No bids</td>
            </tr>
          ) : (
            rows('buy', bids)
          )}
        </tbody>
      </table>
    </div>
  );
}
