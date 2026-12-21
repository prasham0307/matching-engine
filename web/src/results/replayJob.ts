import { unzipSync } from 'fflate';
import type { LobModule, NseCompareResult } from '../lob';

// The NSE replay job the Web Worker runs: unzip if needed, tell the order file from the trade file,
// then run nse_compare's comparison in WebAssembly. Kept apart from the worker's message plumbing so
// a test can run it in Node.
//
// Unzipping uses fflate: a small (about 8 KB for unzip), dependency-free inflate in plain
// JavaScript that runs synchronously inside the worker. The browser's own DecompressionStream
// would also inflate, but it does not read zip files, so the zip directory would need a hand-written
// parser; fflate does both and is widely used.

export interface InputFile {
  name: string;
  bytes: Uint8Array;
}

export interface ToWorker {
  files: InputFile[];
}

export type FromWorker =
  | { type: 'progress'; stage: string; fraction: number }
  | { type: 'done'; result: Extract<NseCompareResult, { ok: true }>; seconds: number }
  | { type: 'error'; message: string };

const ORDER_RECORD = 112;
const TRADE_RECORD = 124;

export const PICK_HELP =
  "Pick NSE's Sample_FOsegment.zip, or the two .txt files inside it: the order file and the trade file.";

// Length of the first line, without its line ending.
function firstLineLength(bytes: Uint8Array): number {
  let n = bytes.indexOf(10);
  if (n < 0) n = bytes.length;
  return n > 0 && bytes[n - 1] === 13 ? n - 1 : n;
}

const isZip = (f: InputFile) =>
  f.bytes.length >= 4 && f.bytes[0] === 0x50 && f.bytes[1] === 0x4b && f.bytes[2] === 0x03 && f.bytes[3] === 0x04;

// The order file and the trade file, told apart by record length (112 and 124 bytes), not by name.
export function pickFiles(files: InputFile[]): { orders: Uint8Array; trades: Uint8Array } {
  const texts: InputFile[] = [];
  for (const f of files) {
    if (isZip(f)) {
      const entries = unzipSync(f.bytes, {
        filter: (e) => /\.txt$/i.test(e.name) && !e.name.includes('__MACOSX'),
      });
      for (const [name, bytes] of Object.entries(entries)) texts.push({ name, bytes });
    } else {
      texts.push(f);
    }
  }
  const orders = texts.filter((t) => firstLineLength(t.bytes) === ORDER_RECORD);
  const trades = texts.filter((t) => firstLineLength(t.bytes) === TRADE_RECORD);
  if (orders.length !== 1 || trades.length !== 1) {
    const found = texts.length === 0 ? 'no .txt files' : `${orders.length} order file(s) and ${trades.length} trade file(s)`;
    throw new Error(`Found ${found}. ${PICK_HELP}`);
  }
  return { orders: orders[0].bytes, trades: trades[0].bytes };
}

export async function runJob(load: () => Promise<LobModule>, msg: ToWorker, post: (m: FromWorker) => void) {
  const start = performance.now();
  let shown = -1;
  const progress = (stage: string, fraction: number) => {
    if (fraction - shown < 0.01 && fraction < 1) return;
    shown = fraction;
    post({ type: 'progress', stage, fraction });
  };
  try {
    progress('Reading the files', 0);
    const { orders, trades } = pickFiles(msg.files);
    progress('Loading the engine', 0.08);
    const lob = await load();
    let stage = 'Parsing and converting orders';
    const result = lob.nseCompare(orders, trades, (f: number) => {
      // The bindings report 0 to 0.55 for the orders, 0.75 once the replay is done, then the trades.
      if (f >= 0.55) stage = f < 0.75 ? 'Replaying through the engine' : 'Reading NSE trades and comparing';
      progress(stage, 0.1 + 0.9 * f);
    });
    if (!result.ok) {
      post({ type: 'error', message: `The ${result.file} file could not be read: ${result.error}. ${PICK_HELP}` });
      return;
    }
    post({ type: 'done', result, seconds: (performance.now() - start) / 1000 });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    post({ type: 'error', message: /memory|allocation/i.test(message) ? `The browser ran out of memory: ${message}` : message });
  }
}
