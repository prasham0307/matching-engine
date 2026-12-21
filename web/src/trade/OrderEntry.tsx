import { FormEvent, useEffect, useRef, useState } from 'react';
import type { Side } from '../lob';
import { CodeLinks } from './CodeLinks';
import { OrderForm, RANDOM_BATCH, validateForm } from './session';

interface Props {
  onSubmit: (form: OrderForm) => void;
  onReset: () => void;
  onExample: () => void;
  onRandom: () => void;
}

// B and S switch side unless the user is typing in a field.
function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

export function OrderEntry({ onSubmit, onReset, onExample, onRandom }: Props) {
  const [form, setForm] = useState<OrderForm>({ side: 'buy', type: 'limit', price: '100', qty: '10' });
  const [showErrors, setShowErrors] = useState(false);
  const priceRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  const errors = validateForm(form);
  const set = (patch: Partial<OrderForm>) => setForm((f) => ({ ...f, ...patch }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === 'b') set({ side: 'buy' });
      if (key === 's') set({ side: 'sell' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (errors.price || errors.qty) {
      setShowErrors(true);
      (errors.price ? priceRef : qtyRef).current?.focus();
      return;
    }
    setShowErrors(false);
    onSubmit(form);
  };

  const valid = !errors.price && !errors.qty;
  const label = !valid
    ? form.side === 'buy' ? 'Buy' : 'Sell'
    : `${form.side === 'buy' ? 'Buy' : 'Sell'} ${form.qty.trim()} ${form.type === 'limit' ? `at ${form.price.trim()}` : 'at market'}`;
  const priceError = showErrors ? errors.price : undefined;
  const qtyError = showErrors ? errors.qty : undefined;

  return (
    <section className="panel entry-panel" aria-labelledby="entry-title">
      <div className="panel-head">
        <h2 className="panel-title" id="entry-title">
          New order
        </h2>
        <CodeLinks files={['web/bindings.cpp']} />
      </div>
      <form className="panel-body entry" onSubmit={submit} noValidate>
        <div className="entry-row entry-toggles">
          <div className="field">
            <span className="field-label" id="side-label">
              Side
            </span>
            <div className="segmented" role="group" aria-labelledby="side-label">
              {(['buy', 'sell'] as Side[]).map((s) => (
                <button key={s} type="button" className={`seg-${s}`} aria-pressed={form.side === s} onClick={() => set({ side: s })}>
                  {s === 'buy' ? 'Buy' : 'Sell'}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span className="field-label" id="type-label">
              Type
            </span>
            <div className="segmented" role="group" aria-labelledby="type-label">
              {(['limit', 'market'] as const).map((t) => (
                <button key={t} type="button" aria-pressed={form.type === t} onClick={() => set({ type: t })}>
                  {t === 'limit' ? 'Limit' : 'Market'}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="entry-row">
          <label className="field">
            <span className="field-label">Price, ticks</span>
            <input
              ref={priceRef}
              className="input"
              inputMode="numeric"
              autoComplete="off"
              value={form.type === 'market' ? '' : form.price}
              placeholder={form.type === 'market' ? 'any' : ''}
              disabled={form.type === 'market'}
              aria-invalid={priceError ? true : undefined}
              aria-describedby={priceError ? 'price-error' : undefined}
              onChange={(e) => set({ price: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">Quantity</span>
            <input
              ref={qtyRef}
              className="input"
              inputMode="numeric"
              autoComplete="off"
              value={form.qty}
              aria-invalid={qtyError ? true : undefined}
              aria-describedby={qtyError ? 'qty-error' : undefined}
              onChange={(e) => set({ qty: e.target.value })}
            />
          </label>
        </div>
        {(priceError || qtyError) && (
          <div className="field">
            {priceError && (
              <p className="field-error" id="price-error">
                {priceError}
              </p>
            )}
            {qtyError && (
              <p className="field-error" id="qty-error">
                {qtyError}
              </p>
            )}
          </div>
        )}
        <button type="submit" className={`submit submit-${form.side}`}>
          {label}
        </button>
        <p className="hint key-hint">
          <span className="nowrap">
            <kbd>Enter</kbd> submits.
          </span>{' '}
          <span className="nowrap">
            <kbd>B</kbd> and <kbd>S</kbd> switch side.
          </span>
        </p>
        {form.type === 'market' && <p className="hint">A market order takes what it can and never rests.</p>}
      </form>
      <div className="book-actions">
        <span className="section-label">Book</span>
        <button type="button" className="btn" onClick={onExample}>
          Load example book
        </button>
        <button type="button" className="btn" onClick={onRandom}>
          Add {RANDOM_BATCH} random orders
        </button>
        <button type="button" className="btn" onClick={onReset}>
          Reset book
        </button>
      </div>
    </section>
  );
}
