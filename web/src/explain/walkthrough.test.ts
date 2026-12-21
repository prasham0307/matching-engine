import { beforeAll, describe, expect, it } from 'vitest';
import createLob from '@lob-wasm';
import type { Level, LobModule } from '../lob';
import { rowPrices } from './BookView';
import { buildWalkthrough, SCRIPT, WalkStep } from './walkthrough';

let steps: WalkStep[];
beforeAll(async () => {
  steps = buildWalkthrough((await createLob()) as LobModule);
});

const queues = (levels: Level[]) => levels.map((l) => [l.price, l.orders.map((o) => [o.id, o.remaining])]);
const trades = (s: WalkStep) => s.trades.map((t) => [t.maker, t.taker, t.price, t.qty]);

// Each check below is what the step's hand-written text claims; the data comes from the engine.
describe('Explain walkthrough', () => {
  it('has a start step and 6 to 8 actions, all agreeing with the reference matcher', () => {
    expect(steps.length).toBe(SCRIPT.length + 1);
    expect(SCRIPT.length).toBeGreaterThanOrEqual(6);
    expect(SCRIPT.length).toBeLessThanOrEqual(8);
    expect(steps.at(-1)!.verify).toEqual({ status: 'agree', checked: 7 + SCRIPT.length });
  });

  it('1 and 2: two sells at 104 rest and queue in arrival order', () => {
    expect(steps[1].action).toBe('Sell 5 at 104, order #20');
    expect(trades(steps[1])).toEqual([]);
    expect(trades(steps[2])).toEqual([]);
    expect(queues(steps[2].after.asks).at(-1)).toEqual([104, [[20, 5], [21, 3]]]);
  });

  it('3: buy 8 at 102 sweeps 101 front first, then 102, at the resting prices', () => {
    expect(trades(steps[3])).toEqual([
      [1, 22, 101, 3],
      [4, 22, 101, 2],
      [2, 22, 102, 3],
    ]);
    expect(steps[3].after.asks[0]).toMatchObject({ price: 102, totalQty: 3 });
    expect(steps[3].after.bids.some((l) => l.orders.some((o) => o.id === 22))).toBe(false);
  });

  it('4: a partial fill leaves #11 at the front with 3', () => {
    expect(trades(steps[4])).toEqual([[11, 23, 100, 2]]);
    expect(queues(steps[4].after.bids)[0]).toEqual([100, [[11, 3], [12, 3]]]);
  });

  it('5: cancelling #3 removes the 103 level and moves nothing else', () => {
    expect(steps[5].after.asks.map((l) => l.price)).toEqual([102, 104]);
    expect(queues(steps[5].after.bids)).toEqual(queues(steps[5].before!.bids));
  });

  it('6: modify sends #20 behind #21', () => {
    expect(trades(steps[6])).toEqual([]);
    expect(queues(steps[6].after.asks).at(-1)).toEqual([104, [[21, 3], [20, 4]]]);
  });

  it('7: market buy 10 takes 3 at 102, then #21 before #20 at 104', () => {
    expect(trades(steps[7])).toEqual([
      [2, 24, 102, 3],
      [21, 24, 104, 3],
      [20, 24, 104, 4],
    ]);
    expect(steps[7].after.asks).toEqual([]);
  });

  it('marks emptied levels as cleared and lines both books up by price', () => {
    expect([...steps[3].cleared.sell]).toEqual([101]); // the sweep empties 101
    expect([...steps[5].cleared.sell]).toEqual([103]); // the cancel empties 103
    expect([...steps[7].cleared.sell].sort()).toEqual([102, 104]); // the market order empties both
    expect(steps[1].cleared).toEqual({ buy: new Set(), sell: new Set() });
    // Step 3: 101 is gone afterwards but keeps its row in both books.
    expect(rowPrices(steps[3].after.asks, steps[3].before!.asks)).toEqual([104, 103, 102, 101]);
  });
});
