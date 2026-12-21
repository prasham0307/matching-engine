import { loadEngine } from '../engine';
import { runJob, type FromWorker, type ToWorker } from './replayJob';

// Runs the NSE replay off the main thread, so the page stays responsive. The files never leave
// the browser: they arrive here from the page and go straight into WebAssembly memory.
const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(m: FromWorker): void;
};

ctx.onmessage = (e) => {
  void runJob(loadEngine, e.data, (m) => ctx.postMessage(m));
};
