/**
 * Review band worker: one band of the final history review (`BandRunner`),
 * started by the main thread at Discover's end and ended after its band.
 */
import { HistoryReview, initCalaWasm } from '../lib/cala-wasm.ts';
import { paramsHandle } from '../lib/params-handle.ts';
import { BandRunner, type BandToMain, type MainToBand } from '../lib/review-band.ts';
import { factorFiles } from '../lib/window-store.ts';
import { errMsg } from '../lib/errors.ts';

const workerScope = globalThis as unknown as {
  postMessage(msg: BandToMain, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<MainToBand>) => void) | null;
};

const runner = new BandRunner({
  create: (width, height, params) => new HistoryReview(width, height, paramsHandle(params)),
  files: (folder) => factorFiles(folder),
  toMain: { postMessage: (m, t) => workerScope.postMessage(m, t) },
});

// Messages are handled in arrival order, after the WASM module is ready.
let queue: Promise<void> = Promise.resolve();

workerScope.onmessage = (e) => {
  queue = queue
    .then(() => initCalaWasm())
    .then(() => runner.handle(e.data))
    .catch((err: unknown) => {
      workerScope.postMessage({ type: 'error', session: e.data.session, message: errMsg(err) });
    });
};
