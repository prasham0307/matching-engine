import { CodeLinks } from './CodeLinks';
import type { TapeTrade } from './session';

const SHOWN = 200;

// Trades, newest first. Rows from the latest action mount fresh, so their flash plays once.
export function Tape({ tape, flashFromSeq }: { tape: TapeTrade[]; flashFromSeq: number }) {
  return (
    <section className="panel tape-panel" aria-labelledby="tape-title">
      <div className="panel-head">
        <h2 className="panel-title" id="tape-title">
          Trades
        </h2>
        <CodeLinks files={['src/order_book.cpp']} />
      </div>
      <div className="tape-body">
        {tape.length === 0 ? (
          <div className="tape-empty">
            <p className="tape-empty-title">No trades yet</p>
            <p className="faint">A trade happens when an order reaches the best price on the other side.</p>
          </div>
        ) : (
          <div className="tape-scroll">
            <table className="tape">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Maker</th>
                  <th>Taker</th>
                  <th>Price</th>
                  <th>Qty</th>
                </tr>
              </thead>
              <tbody>
                {tape.slice(0, SHOWN).map((t) => (
                  <tr key={t.seq} className={t.seq >= flashFromSeq ? 'flash' : undefined}>
                    <td className="seq">{t.seq}</td>
                    <td>#{t.maker}</td>
                    <td>
                      #{t.taker}
                      <span className={`taker-side ${t.takerSide}`}>{t.takerSide}</span>
                    </td>
                    <td className={t.takerSide}>{t.price}</td>
                    <td>{t.qty}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {tape.length > SHOWN && <p className="empty">Showing the latest {SHOWN} of {tape.length} trades.</p>}
          </div>
        )}
      </div>
    </section>
  );
}
