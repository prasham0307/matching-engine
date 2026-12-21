import { beforeAll, describe, expect, it } from 'vitest';
import createLob from '@lob-wasm';
import type { LobModule } from '../lob';
import {
  compareDepth,
  compareTrades,
  describeFills,
  EXAMPLE_NEXT_ID,
  explain,
  TradeSession,
  validateForm,
} from './session';

let lob: LobModule;
beforeAll(async () => {
  lob = (await createLob()) as LobModule;
});

const buy = (qty: string, price: string) => ({ side: 'buy' as const, type: 'limit' as const, price, qty });

describe('example book (lob_demo scenario quiz)', () => {
  it('buy 8 at 102 gives the same 3 trades as lob_demo, and the reference agrees', () => {
    const s = new TradeSession(lob);
    s.loadExample();
    expect(s.depth('sell').map((l) => [l.price, l.totalQty])).toEqual([[101, 5], [102, 6], [103, 4]]);
    expect(s.depth('buy').map((l) => [l.price, l.totalQty])).toEqual([[100, 8], [99, 10]]);
    expect(s.depth('sell')[0].orders.map((o) => o.id)).toEqual([1, 4]); // time priority within 101
    expect(s.nextId).toBe(EXAMPLE_NEXT_ID);

    const trades = s.submit(buy('8', '102'));
    expect(trades).toEqual([
      { maker: 1, taker: 20, price: 101, qty: 3 },
      { maker: 4, taker: 20, price: 101, qty: 2 },
      { maker: 2, taker: 20, price: 102, qty: 3 },
    ]);
    expect(s.explanation).toBe('Buy 8 at 102 matched 5 at 101 and 3 at 102; nothing left to rest.');
    expect(s.tape.map((t) => t.seq)).toEqual([3, 2, 1]); // newest first
    expect(s.tape[0]).toMatchObject({ maker: 2, taker: 20, takerSide: 'buy' });
    expect(s.verify).toEqual({ status: 'agree', checked: 8 });
    expect(s.depth('sell').map((l) => [l.price, l.totalQty])).toEqual([[102, 3], [103, 4]]);
    expect(s.flashFromSeq).toBe(1);
    expect([...s.changed.sell]).toEqual([102]); // 101 emptied and is gone; 102 changed
    s.dispose();
  });

  it('explains resting, market, cancel and modify in plain words', () => {
    const s = new TradeSession(lob);
    s.loadExample();
    s.submit(buy('5', '100'));
    expect(s.explanation).toBe('Buy 5 at 100 does not reach the best ask of 101, so it rests as order #20.');

    s.submit({ side: 'sell', type: 'market', price: '', qty: '20' });
    expect(s.explanation).toBe('Market sell 20 matched 13 at 100 and 7 at 99; fully filled.');

    s.cancel(13);
    expect(s.explanation).toBe('Cancelled order #13, buy 3 at 99.');
    s.cancel(13);
    expect(s.explanation).toBe('Order #13 is not resting, so there was nothing to cancel.');

    s.modify(2, 102, 2); // was sell 6 at 102: same price, but it still goes to the back
    expect(s.explanation).toBe('Order #2 is now sell 2 at 102; it lost its place and waits at the back of the 102 queue.');

    s.submit({ side: 'buy', type: 'market', price: '', qty: '100' });
    expect(s.explanation).toBe(
      'Market buy 100 matched 5 at 101, 2 at 102 and 4 at 103; 89 unfilled and dropped, since market orders never rest.',
    );
    expect(s.restingOrders()).toBe(0);
    expect(s.verify.status).toBe('agree');
    s.dispose();
  });

  it('modify that crosses trades as the moved order', () => {
    const s = new TradeSession(lob);
    s.loadExample();
    s.modify(12, 101, 4); // buy 3 at 100 becomes buy 4 at 101 and takes the 101 asks
    expect(s.explanation).toBe('Order #12 is now buy 4 at 101 and matched 4 at 101; nothing left to rest.');
    expect(s.tape[0]).toMatchObject({ taker: 12, takerSide: 'buy' });
    expect(s.verify.status).toBe('agree');
    s.dispose();
  });
});

describe('random orders', () => {
  it('adds 20 limit orders around 100 on an empty book, repeatably, and the reference agrees', () => {
    const run = () => {
      const s = new TradeSession(lob);
      s.addRandom();
      const out = {
        text: s.explanation,
        resting: s.restingOrders(),
        trades: s.tradeCount(),
        bids: s.depth('buy').length,
        asks: s.depth('sell').length,
        verify: s.verify,
      };
      s.dispose();
      return out;
    };
    const a = run();
    expect(a.text).toMatch(/^Added 20 random limit orders around 100 \(seed 1\): \d+ buys? and \d+ sells?; \d+ trades?\.$/);
    expect(a.verify).toEqual({ status: 'agree', checked: 20 });
    // A visibly full book on both sides, with some crossing trades.
    expect(a.resting).toBeGreaterThanOrEqual(12);
    expect(a.bids).toBeGreaterThanOrEqual(3);
    expect(a.asks).toBeGreaterThanOrEqual(3);
    expect(a.trades).toBeGreaterThan(0);
    expect(run()).toEqual(a);
  });

  it('centres later batches on the current mid', () => {
    const s = new TradeSession(lob);
    s.submit({ side: 'buy', type: 'limit', price: '500', qty: '1' });
    s.submit({ side: 'sell', type: 'limit', price: '510', qty: '1' });
    s.addRandom();
    expect(s.explanation).toMatch(/around 505 /);
    const prices = [...s.depth('buy'), ...s.depth('sell')].map((l) => l.price);
    expect(Math.min(...prices)).toBeGreaterThanOrEqual(495);
    expect(Math.max(...prices)).toBeLessThanOrEqual(515);
    s.dispose();
  });

  it('never reuses an id the user already took', () => {
    const s = new TradeSession(lob);
    s.submit(buy('1', '50'));
    s.addRandom();
    expect(s.nextId).toBe(22);
    const ids = [...s.depth('buy'), ...s.depth('sell')].flatMap((l) => l.orders.map((o) => o.id));
    expect(new Set(ids).size).toBe(ids.length);
    s.dispose();
  });
});

describe('verification', () => {
  it('turning it on later replays the log into a fresh reference', () => {
    const s = new TradeSession(lob, false);
    expect(s.verify).toEqual({ status: 'off' });
    s.loadExample();
    s.submit(buy('8', '102'));
    s.setVerify(true);
    expect(s.verify).toEqual({ status: 'agree', checked: 8 });
    s.dispose();
  });

  it('reports a forced difference in plain words and keeps the first mismatch', () => {
    const s = new TradeSession(lob);
    s.loadExample();
    s.forceMismatch();
    expect(s.verify).toEqual({
      status: 'mismatch',
      message: 'After a forced change to the reference: bid level 3 was nothing in the engine but 1 at 1 (#9000000001 x1) in the reference.',
    });
    s.submit(buy('1', '1'));
    expect(s.verify.status).toBe('mismatch');
    expect(s.verify.status === 'mismatch' && s.verify.message).toMatch(/^After a forced change/);
    s.reset();
    expect(s.verify).toEqual({ status: 'agree', checked: 0 });
    s.dispose();
  });

  it('compares trades and levels field by field', () => {
    const t = { maker: 1, taker: 2, price: 100, qty: 3 };
    expect(compareTrades([t], [t])).toBeNull();
    expect(compareTrades([t], [])).toBe('the engine made 1 trade and the reference made 0');
    expect(compareTrades([t], [{ ...t, qty: 2 }])).toBe(
      'trade 1 was 3 at 100 (maker #1, taker #2) in the engine but 2 at 100 (maker #1, taker #2) in the reference',
    );
    const level = (ids: number[]) => ({ price: 100, totalQty: ids.length, orders: ids.map((id, i) => ({ id, qty: 1, remaining: 1, seq: i })) });
    expect(compareDepth('buy', [level([1, 2])], [{ ...level([1, 2]), orders: level([1, 2]).orders.map((o) => ({ ...o, seq: 99 })) }])).toBeNull();
    expect(compareDepth('buy', [level([1, 2])], [level([2, 1])])).toBe(
      'bid level 1 was 2 at 100 (#1 x1, #2 x1) in the engine but 2 at 100 (#2 x1, #1 x1) in the reference',
    );
  });
});

describe('form validation and text helpers', () => {
  it('needs qty above 0, and a price for limit orders only', () => {
    expect(validateForm(buy('', ''))).toEqual({ qty: 'Enter a quantity.', price: 'A limit order needs a price.' });
    expect(validateForm(buy('0', '100'))).toEqual({ qty: 'Quantity must be a whole number above 0.' });
    expect(validateForm(buy('2.5', '-1'))).toEqual({
      qty: 'Quantity must be a whole number above 0.',
      price: 'Price must be a whole number of ticks, 1 or more.',
    });
    expect(validateForm({ side: 'sell', type: 'market', price: '', qty: '5' })).toEqual({});
    expect(validateForm(buy(' 5 ', '1000001'))).toEqual({ price: 'Price can be at most 1,000,000.' });
  });

  it('groups fills by price in order', () => {
    const t = (price: number, qty: number) => ({ maker: 1, taker: 2, price, qty });
    expect(describeFills([t(101, 3), t(101, 2), t(102, 3)])).toBe('5 at 101 and 3 at 102');
    expect(describeFills([t(1, 1), t(2, 1), t(3, 1)])).toBe('1 at 1, 1 at 2 and 1 at 3');
    expect(explain({ kind: 'limit', id: 5, side: 'sell', price: 10, qty: 4 }, [], true, { oppositeBest: null })).toBe(
      'Sell 4 at 10 rests as order #5; there are no bids to match.',
    );
  });
});
