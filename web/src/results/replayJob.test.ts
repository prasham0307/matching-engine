import { zipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import createLob from '@lob-wasm';
import type { LobModule } from '../lob';
import { pickFiles, runJob, type FromWorker, type InputFile } from './replayJob';

// A hand-made fixture with a fake symbol (FAKESYM) and an NSETEST pair, no NSE data. Laid out so
// every outcome appears once or more: 201/202 and the IOC 203 against 204 match exactly; 206 is a
// stop-loss order, so its NSE trade with 205 is missed; 207 then takes 205 in the engine only
// (extra); 209 trades 80 with 208 in NSE but 60 in the engine (different), after 20 of 205 (extra).
import ordersText from '../../test/fixtures/fake_orders.txt?raw';
import tradesText from '../../test/fixtures/fake_trades.txt?raw';

const ORDERS: InputFile = { name: 'fake_orders.txt', bytes: new TextEncoder().encode(ordersText) };
const TRADES: InputFile = { name: 'fake_trades.txt', bytes: new TextEncoder().encode(tradesText) };

let lob: LobModule;
beforeAll(async () => {
  lob = (await createLob()) as LobModule;
});

async function run(files: InputFile[]) {
  const messages: FromWorker[] = [];
  await runJob(async () => lob, { files }, (m) => messages.push(m));
  return messages;
}

function done(messages: FromWorker[]) {
  const last = messages[messages.length - 1];
  if (last.type !== 'done') throw new Error(`expected done, got ${JSON.stringify(last)}`);
  return last.result;
}

describe('NSE replay job (worker path)', () => {
  it('compares the two text files and marks every trade', async () => {
    const messages = await run([ORDERS, TRADES]);
    const r = done(messages);
    expect(r.match).toEqual({ exact: 2, different: 1, missed: 1, extra: 2 });
    expect(r.nseTrades).toBe(4); // the NSETEST trade stays out
    expect(r.engineTrades).toBe(5);
    expect(r.windowFrom).toBe('2024-04-10 09:15:00.500000');
    expect(r.contracts.map((c) => c.name)).toEqual(['FAKESYM FUTSTK 25Apr2024']);
    const c = r.contracts[0];
    expect(c.trades.map((t) => `${t.mark} ${t.buy}/${t.sell}`)).toEqual([
      'exact 201/202',
      'exact 203/204',
      'missed 206/205',
      'extra 207/205',
      'different 209/208',
      'extra 209/205',
    ]);
    const diff = c.trades[4];
    expect([diff.nsePrice, diff.nseQty, diff.enginePrice, diff.engineQty]).toEqual([100400, 80, 100400, 60]);
    // 208 keeps 20 of its 80 in the engine; nothing is left on the bid.
    expect(c.book).toEqual({ bids: [], bidLevels: 0, asks: [{ price: 100400, totalQty: 20 }], askLevels: 1 });
    const missed = r.missedCauses.filter((x) => x.first > 0);
    expect(missed).toEqual([{ cause: 'one side is a stop-loss order (skipped)', first: 1, any: 1 }]);
    expect(r.extraCauses.find((x) => x.first > 0)?.first).toBe(2);
  });

  it('reports progress from 0 to 1, never going back', async () => {
    const messages = await run([ORDERS, TRADES]);
    const fractions = messages.flatMap((m) => (m.type === 'progress' ? [m.fraction] : []));
    expect(fractions[0]).toBe(0);
    expect(fractions[fractions.length - 1]).toBe(1);
    for (let i = 1; i < fractions.length; i++) expect(fractions[i]).toBeGreaterThanOrEqual(fractions[i - 1]);
  });

  it('takes a zip laid out like NSE\'s, and files in any order', async () => {
    const zip = zipSync({
      'FAO/FAO_Orders_DDMMYYYY_XX.txt': ORDERS.bytes,
      'FAO/FAO_Trades_DDMMYYYY_XX.txt': TRADES.bytes,
      'readme.pdf': new Uint8Array([1, 2, 3]),
    });
    const fromZip = done(await run([{ name: 'Sample_FOsegment.zip', bytes: zip }]));
    const swapped = done(await run([TRADES, ORDERS]));
    const plain = done(await run([ORDERS, TRADES]));
    expect(fromZip).toEqual(plain);
    expect(swapped).toEqual(plain);
  });

  it('tells the visitor what to pick when the files are wrong', async () => {
    const one = await run([ORDERS]);
    expect(one[one.length - 1]).toMatchObject({ type: 'error' });
    expect((one[one.length - 1] as { message: string }).message).toContain('1 order file(s) and 0 trade file(s)');
    const junk = await run([{ name: 'notes.txt', bytes: new TextEncoder().encode('hello\n') }]);
    expect((junk[junk.length - 1] as { message: string }).message).toContain('Sample_FOsegment.zip');
    expect(() => pickFiles([])).toThrow(/no \.txt files/);
  });

  it('passes a malformed record back as an error, not a crash', async () => {
    const text = new TextDecoder().decode(ORDERS.bytes).split('\n');
    text[3] = text[3].slice(0, 36) + 'X' + text[3].slice(37); // buy/sell must be B or S
    const bad: InputFile = { name: 'orders.txt', bytes: new TextEncoder().encode(text.join('\n')) };
    const out = await run([bad, TRADES]);
    const last = out[out.length - 1];
    expect(last.type).toBe('error');
    expect((last as { message: string }).message).toMatch(/^The orders file could not be read: line 4: /);
  });
});
