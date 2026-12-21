import type { Level, LobModule, Side, Trade } from '../lob';
import { describeAction, TradeSession, VerifyState } from '../trade/session';

// The Explain tab's walkthrough: seven actions on the example book. The text is written by hand,
// but the books and trades shown with it come from the real engine (run through TradeSession,
// which also checks every action against the reference matcher). walkthrough.test.ts checks the
// engine's trades against what the text says.

export type WalkAction =
  | { kind: 'limit'; side: Side; price: number; qty: number }
  | { kind: 'market'; side: Side; qty: number }
  | { kind: 'cancel'; id: number }
  | { kind: 'modify'; id: number; price: number; qty: number };

export interface Script {
  title: string;
  action: WalkAction;
  rules: string[];
  why: string[];
}

export const START_TITLE = 'The example book';
export const START_WHY = [
  'Asks are sell orders and sit above the spread, cheapest at the bottom. Bids are buy orders and sit below it, highest at the top.',
  'Within a price, the queue runs front first: the order on the left arrived earliest and fills first.',
];

export const SCRIPT: Script[] = [
  {
    title: 'A limit order that rests',
    action: { kind: 'limit', side: 'sell', price: 104, qty: 5 },
    rules: ['A limit order that cannot trade rests at its own price'],
    why: [
      'The best bid is 100, well below 104, so no buyer will pay this price yet.',
      'Nothing trades. The order rests and opens a new level at 104.',
    ],
  },
  {
    title: 'A second order at the same price',
    action: { kind: 'limit', side: 'sell', price: 104, qty: 3 },
    rules: ['Same price, earlier first'],
    why: [
      '#21 asks the same price as #20, so it joins the 104 queue behind it.',
      'When a buyer reaches 104, #20 fills before #21 because it arrived first.',
    ],
  },
  {
    title: 'A buy that sweeps two levels',
    action: { kind: 'limit', side: 'buy', price: 102, qty: 8 },
    rules: ['Better price first', 'Same price, earlier first', "Trades at the resting order's price"],
    why: [
      'The buyer takes the cheapest asks first: all 5 at 101, where #1 arrived before #4 and fills first, then 3 of #2 at 102.',
      "Each trade is at the resting order's price, so 5 of the 8 cost 101 even though the buyer offered 102. Nothing is left to rest.",
    ],
  },
  {
    title: 'A partial fill keeps its place',
    action: { kind: 'limit', side: 'sell', price: 100, qty: 2 },
    rules: ['Same price, earlier first', 'A partial fill keeps its place'],
    why: [
      'The sell reaches the best bid of 100 and takes 2 from #11, the front of that queue.',
      '#11 has 3 left and stays at the front. Being partly filled does not cost an order its place.',
    ],
  },
  {
    title: 'A cancel',
    action: { kind: 'cancel', id: 3 },
    rules: ['Cancel removes the order; nothing else moves'],
    why: [
      '#3 was the only order at 103, so the whole level disappears.',
      'A cancel never trades, and every other order keeps its place.',
    ],
  },
  {
    title: 'A modify goes to the back',
    action: { kind: 'modify', id: 20, price: 104, qty: 4 },
    rules: ['Modify goes to the back'],
    why: [
      '#20 was first in the 104 queue. The engine treats a modify as a cancel followed by a new order.',
      'So #20 now waits behind #21, even though only its quantity changed.',
    ],
  },
  {
    title: 'A market order',
    action: { kind: 'market', side: 'buy', qty: 10 },
    rules: ['Better price first', 'Same price, earlier first'],
    why: [
      'A market order has no price: it takes the best asks until it is filled. First the 3 left on #2 at 102, then 7 at 104.',
      'At 104, #21 fills before #20 because the modify sent #20 to the back. Market orders never rest; anything unfilled would be dropped.',
    ],
  },
];

export interface Snapshot {
  bids: Level[];
  asks: Level[];
}

export interface WalkStep {
  title: string;
  action: string | null; // "buy 8 at 102, order #22"
  result: string; // the engine-driven sentence the Trade tab would show
  rules: string[];
  why: string[];
  before: Snapshot | null;
  after: Snapshot;
  trades: Trade[];
  acting: number | null; // the order taking the action
  side: Side | null; // the acting order's side, for the taker colour on its trades
  matched: number[]; // resting orders it traded with, in fill order
  changed: Record<Side, Set<number>>; // levels whose total changed, on the after book
  cleared: Record<Side, Set<number>>; // levels on the before book that this step emptied
  verify: VerifyState;
}

export function buildWalkthrough(lob: LobModule): WalkStep[] {
  const s = new TradeSession(lob);
  const snap = (): Snapshot => ({ bids: s.depth('buy'), asks: s.depth('sell') });
  s.loadExample();
  const steps: WalkStep[] = [
    {
      title: START_TITLE,
      action: null,
      result: 'Seven resting orders from lob_demo: asks at 101, 102 and 103, bids at 100 and 99.',
      rules: [],
      why: START_WHY,
      before: null,
      after: snap(),
      trades: [],
      acting: null,
      side: null,
      matched: [],
      changed: { buy: new Set(), sell: new Set() },
      cleared: { buy: new Set(), sell: new Set() },
      verify: s.verify,
    },
  ];
  for (const step of SCRIPT) {
    const before = snap();
    const a = step.action;
    let acting: number;
    let side: Side | null = null;
    let trades: Trade[];
    let label: string;
    if (a.kind === 'limit' || a.kind === 'market') {
      acting = s.nextId;
      side = a.side;
      label = describeAction({ ...a, id: acting });
      trades = s.submit({ side: a.side, type: a.kind, price: a.kind === 'limit' ? String(a.price) : '', qty: String(a.qty) });
    } else {
      acting = a.id;
      side = s.order(a.id)?.side ?? null;
      label = describeAction(a);
      trades = a.kind === 'cancel' ? s.cancel(a.id) : s.modify(a.id, a.price, a.qty);
    }
    const after = snap();
    const gone = (was: Level[], now: Level[]) => new Set(was.filter((l) => !now.some((m) => m.price === l.price)).map((l) => l.price));
    steps.push({
      title: step.title,
      action: label.charAt(0).toUpperCase() + label.slice(1),
      result: s.explanation,
      rules: step.rules,
      why: step.why,
      before,
      after,
      trades,
      acting,
      side,
      matched: trades.map((t) => t.maker),
      changed: { buy: new Set(s.changed.buy), sell: new Set(s.changed.sell) },
      cleared: { buy: gone(before.bids, after.bids), sell: gone(before.asks, after.asks) },
      verify: s.verify,
    });
  }
  s.dispose();
  return steps;
}
