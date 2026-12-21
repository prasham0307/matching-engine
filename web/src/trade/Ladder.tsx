import { CSSProperties, FormEvent, useEffect, useRef, useState } from 'react';
import type { Level, Side } from '../lob';
import { CodeLinks } from './CodeLinks';
import { DepthChart } from './DepthChart';
import { RestingOrder, validatePrice, validateQty } from './session';

interface Props {
  asks: Level[]; // best (lowest) first, as the engine reports them
  bids: Level[]; // best (highest) first
  changed: Record<Side, Set<number>>;
  version: number;
  selected: RestingOrder | undefined;
  onSelect: (id: number | null) => void;
  onCancel: (id: number) => void;
  onModify: (id: number, price: number, qty: number) => void;
}

const ordinal = (n: number) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${s}`;
};

export function Ladder({ asks, bids, changed, version, selected, onSelect, onCancel, onModify }: Props) {
  const maxQty = Math.max(1, ...asks.map((l) => l.totalQty), ...bids.map((l) => l.totalQty));
  const bestAsk = asks[0]?.price;
  const bestBid = bids[0]?.price;

  const rows = (side: Side, levels: Level[]) =>
    levels.map((l) => {
      const flash = changed[side].has(l.price);
      return (
        <tr
          key={`${l.price}-${flash ? version : 0}`}
          className={`level ${side === 'sell' ? 'ask' : 'bid'}${flash ? ' flash' : ''}`}
          // Depth: a faint bar behind the whole row, growing from the price, scaled to the largest level.
          style={{ '--depth': `${(l.totalQty / maxQty) * 100}%` } as CSSProperties}
        >
          <td className="num price">{l.price}</td>
          <td className="num">{l.totalQty}</td>
          <td>
            <div className="queue">
              {l.orders.map((o, i) => (
                <button
                  key={o.id}
                  type="button"
                  className="order"
                  aria-pressed={selected?.id === o.id}
                  aria-label={`Order ${o.id}, ${o.remaining} left, ${ordinal(i + 1)} in the queue at ${l.price}`}
                  title={`Order #${o.id}: ${o.remaining} of ${o.qty} left, ${ordinal(i + 1)} in the queue`}
                  onClick={() => onSelect(selected?.id === o.id ? null : o.id)}
                >
                  <span className="oid">#{o.id}</span>
                  <span>{o.remaining}</span>
                </button>
              ))}
            </div>
          </td>
        </tr>
      );
    });

  return (
    <section className="panel book-panel" aria-labelledby="ladder-title">
      <div className="panel-head">
        <h2 className="panel-title" id="ladder-title">
          Order book
        </h2>
        <CodeLinks files={['include/lob/order_book.hpp', 'src/order_book.cpp', 'include/lob/price_levels.hpp']} />
      </div>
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
          <tr className="side-label">
            <td colSpan={3}>
              <span className="ask-word">Asks</span> <span className="faint">sell orders, best at the bottom</span>
            </td>
          </tr>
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
                  Best ask <b>{bestAsk ?? 'none'}</b>
                </span>
                <span>
                  Best bid <b>{bestBid ?? 'none'}</b>
                </span>
                <span>
                  Spread <b>{bestAsk !== undefined && bestBid !== undefined ? bestAsk - bestBid : 'none'}</b>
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
          <tr className="side-label">
            <td colSpan={3}>
              <span className="bid-word">Bids</span> <span className="faint">buy orders, best at the top</span>
            </td>
          </tr>
        </tbody>
      </table>
      <p className="hint ladder-hint">Click an order in a queue to cancel or modify it.</p>
      {selected && <OrderEditor key={selected.id} order={selected} onClose={() => onSelect(null)} onCancel={onCancel} onModify={onModify} />}
      <DepthChart bids={bids} asks={asks} version={version} />
    </section>
  );
}

interface EditorProps {
  order: RestingOrder;
  onClose: () => void;
  onCancel: (id: number) => void;
  onModify: (id: number, price: number, qty: number) => void;
}

function OrderEditor({ order, onClose, onCancel, onModify }: EditorProps) {
  const [price, setPrice] = useState(String(order.price));
  const [qty, setQty] = useState(String(order.remaining));
  const [showErrors, setShowErrors] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const priceError = showErrors ? validatePrice(price) : undefined;
  const qtyError = showErrors ? validateQty(qty) : undefined;

  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  const modify = (e: FormEvent) => {
    e.preventDefault();
    if (validatePrice(price) || validateQty(qty)) {
      setShowErrors(true);
      return;
    }
    onModify(order.id, Number(price), Number(qty));
  };

  return (
    <div className="editor" ref={ref} aria-label={`Order ${order.id}`}>
      <p className="editor-title">
        <b>#{order.id}</b> {order.side} {order.remaining} at <span className="mono">{order.price}</span>
        <span className="muted">
          {' '}
          ({order.remaining < order.qty ? `${order.remaining} of ${order.qty} left, ` : ''}
          {ordinal(order.position)} of {order.queueLength} in the queue)
        </span>
      </p>
      <form className="editor-form" onSubmit={modify} noValidate>
        <label className="field">
          <span className="field-label">New price</span>
          <input className="input" inputMode="numeric" value={price} aria-invalid={priceError ? true : undefined} onChange={(e) => setPrice(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">New quantity</span>
          <input className="input" inputMode="numeric" value={qty} aria-invalid={qtyError ? true : undefined} onChange={(e) => setQty(e.target.value)} />
        </label>
        <div className="editor-buttons">
          <button type="submit" className="btn btn-primary">
            Modify
          </button>
          <button type="button" className="btn" onClick={() => onCancel(order.id)}>
            Cancel order
          </button>
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Close
          </button>
        </div>
      </form>
      {(priceError || qtyError) && <p className="field-error">{priceError ?? qtyError}</p>}
      <p className="note">
        Modify cancels the order and enters it again, so it loses its place and joins the back of the queue, even if
        only the quantity changes. If the new price crosses the book it trades first.
      </p>
    </div>
  );
}
