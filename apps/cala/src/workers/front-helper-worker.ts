/**
 * Front helper worker: Extract's second front worker. It opens its own `FrameSource` on the
 * recording the frame worker has open and, from stage A's calibrated state, runs the front half
 * of the process batches stage A hands it (every other one; `FrontReplay` in
 * `lib/pipeline-stages.ts`). It answers the frame worker, which keeps the jobs in frame order.
 * Messages are handled one at a time, in arrival order.
 */
// First: a relayed frame link (`?relay`) must reach its port before `onmessage` sees anything.
import '../lib/relay-port.ts';
import { initCalaWasm, type Preprocessor } from '../lib/cala-wasm.ts';
import { errMsg } from '../lib/errors.ts';
import { FrameSource } from '../lib/frame-source.ts';
import { restoreFrontReplay, type FrontReplay } from '../lib/pipeline-stages.ts';
import type { FrontHelperLink, FrontToHelper, HelperToFront } from './front-helper-types.ts';

const workerScope = globalThis as unknown as {
  onmessage: ((e: MessageEvent<FrontHelperLink>) => void) | null;
};

let port: MessagePort | null = null;
/** Epoch of the running Extract (messages of any other are stale and dropped). */
let epoch = -1;
let source: FrameSource | null = null;
let front: { replay: FrontReplay; pre: Preprocessor } | null = null;
/** Why the running Extract's open or init failed (its batches are answered with it), or null. */
let startError: string | null = null;
let queue: Promise<void> = Promise.resolve();

function post(msg: HelperToFront, transfer: Transferable[] = []): void {
  port?.postMessage(msg, transfer);
}

function close(): void {
  front?.pre.free();
  front = null;
  source?.dispose();
  source = null;
}

async function handle(msg: FrontToHelper): Promise<void> {
  switch (msg.type) {
    case 'open':
      close();
      epoch = msg.epoch;
      startError = null;
      await initCalaWasm();
      source =
        'entries' in msg.source
          ? await FrameSource.open(msg.source.entries)
          : await FrameSource.openSessions(msg.source.sessions);
      break;
    case 'init':
      if (msg.epoch !== epoch) return;
      if (!source) throw new Error('The front helper has no recording open.');
      front?.pre.free();
      front = restoreFrontReplay(source, msg);
      break;
    case 'batch': {
      if (msg.epoch !== epoch) return;
      if (!front) throw new Error(startError ?? 'The front helper was not started.');
      const t0 = performance.now();
      const r = await front.replay.run(msg.start, msg.count, msg.out);
      const busyMs = performance.now() - t0;
      post({ type: 'done', epoch: msg.epoch, id: msg.id, ...r, front: msg.out, busyMs }, [
        msg.out.buffer as ArrayBuffer,
        r.flickerOffset.buffer as ArrayBuffer,
        r.flickerGain.buffer as ArrayBuffer,
      ]);
      break;
    }
    case 'stop':
      if (msg.epoch !== epoch) return;
      close();
      epoch = -1;
      break;
  }
}

workerScope.onmessage = (e) => {
  if (e.data.type !== 'front-link') return;
  port?.close();
  port = e.data.port;
  port.onmessage = (ev: MessageEvent<FrontToHelper>) => {
    const msg = ev.data;
    queue = queue
      .then(() => handle(msg))
      .catch((err: unknown) => {
        // A failed open or init leaves no front half: the run's batches are answered with its error.
        if (msg.type === 'batch')
          post({ type: 'failed', epoch: msg.epoch, id: msg.id, message: errMsg(err) });
        else if (msg.type === 'open' || msg.type === 'init') {
          close();
          startError = errMsg(err);
        }
      });
  };
};
