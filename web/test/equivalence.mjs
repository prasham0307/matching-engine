// Proves the WebAssembly build is the same engine as the native one. Run by ctest in build-wasm:
//
//   node web/test/equivalence.mjs build-wasm/web/lob.mjs tests/data
//
// 1. The lob_latency workload (seed 1, 200,000 warm-up plus 5,000,000 measured operations on one
//    OrderBook) must fold to lob_latency's checksum, 002f8ec71a31eeb9, with its 2,811,186 trades.
// 2. The golden replay input must replay to exactly tests/data/golden_trades.csv, with the trade
//    log hash native lob_replay prints for it.
// 3. lob_replay's synthetic file (--generate, 1,000,000 events, 3 symbols, seed 1) must replay to
//    the native hash 0xde0a019985dd119f and 550,871 trades.
// 4. The bindings agree with each other: Engine and NaiveMatcher give the same trades and depth.
// Exit status 0 when everything matches, 1 otherwise.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [modulePath, dataDir] = process.argv.slice(2);
if (!modulePath || !dataDir) {
  console.error('usage: node equivalence.mjs LOB_MJS TEST_DATA_DIR');
  process.exit(2);
}
const { default: createLob } = await import(pathToFileURL(resolve(modulePath)).href);
const lob = await createLob();

let failures = 0;
function check(name, got, want) {
  const ok = got === want;
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`);
}

// 1. lob_latency's default workload.
const work = lob.runWorkload(5_000_000, 200_000, 1);
check('lob_latency checksum, seed 1, 5M ops', work.checksum, '002f8ec71a31eeb9');
check('lob_latency trades', work.trades, 2811186);
check('lob_latency resting at end', work.resting, 81137);
console.log(`     5M measured ops took ${work.ms.toFixed(0)} ms in this runtime`);

// 2. The golden replay.
const golden = lob.replayText(readFileSync(join(dataDir, 'golden_events.csv'), 'utf8'), true);
check('golden replay ok', golden.ok, true);
check('golden trade log equals golden_trades.csv', golden.log,
  readFileSync(join(dataDir, 'golden_trades.csv'), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => `${l}\n`).join(''));
check('golden trade log hash (native lob_replay)', golden.hash, '0xd55e14484b9e35f5');

// 3. The synthetic replay.
const synthetic = lob.replayText(lob.generateEvents(1_000_000, 3, 1), false);
check('synthetic replay hash', synthetic.hash, '0xde0a019985dd119f');
check('synthetic replay trades', synthetic.trades, 550871);

// 4. Engine against NaiveMatcher on one symbol, through the bindings.
const engine = new lob.Engine();
const naive = new lob.NaiveMatcher();
const gen = new lob.Generator(7);
const key = (trades) => trades.map((t) => `${t.maker}/${t.taker}/${t.price}/${t.qty}`).join(',');
const depthKey = (levels) => JSON.stringify(levels);
let mismatch = '';
for (let i = 0; i < 20_000 && !mismatch; i++) {
  const op = gen.next();
  let a, b;
  if (op.kind === 'limit') {
    a = engine.submitLimit(1, op.id, op.side, op.price, op.qty);
    b = naive.submitLimit(op.id, op.side, op.price, op.qty);
  } else if (op.kind === 'market') {
    a = engine.submitMarket(1, op.id, op.side, op.qty);
    b = naive.submitMarket(op.id, op.side, op.qty);
  } else if (op.kind === 'cancel') {
    if (engine.cancel(op.id) !== naive.cancel(op.id)) mismatch = `cancel found differs at op ${i}`;
    a = engine.lastTrades();
    b = naive.lastTrades();
  } else {
    if (engine.modify(op.id, op.price, op.qty) !== naive.modify(op.id, op.price, op.qty)) mismatch = `modify found differs at op ${i}`;
    a = engine.lastTrades();
    b = naive.lastTrades();
  }
  if (!mismatch && key(a) !== key(b)) mismatch = `trades differ at op ${i}`;
  if (!mismatch && i % 500 === 0) {
    for (const side of ['buy', 'sell']) {
      // seq numbers are each matcher's own counter, so compare levels and queue order by id.
      const strip = (levels) => levels.map((l) => [l.price, l.totalQty, l.orders.map((o) => [o.id, o.remaining])]);
      if (depthKey(strip(engine.depth(1, side))) !== depthKey(strip(naive.depth(side)))) mismatch = `${side} depth differs at op ${i}`;
    }
  }
}
check('Engine and NaiveMatcher agree over 20,000 generated ops', mismatch || 'same', 'same');
engine.delete();
naive.delete();
gen.delete();

process.exit(failures === 0 ? 0 : 1);
