/**
 * Solve worker: Extract's trace solve (`SolveStage` in `lib/pipeline-stages.ts`), so the trace
 * worker keeps only the back half and the FOV images. Batches come from the trace worker in
 * frame order and are solved one at a time by one fast loop; each step goes on to the main
 * thread as the `pipeline-step` response of its request, in the order it came, and a batch's
 * pooled frames go back to the trace worker once solved (the queue between the two workers is
 * bounded by the motion worker's pool).
 */
// First: a relayed trace link (`?relay`) must reach its port before `onmessage` sees anything.
import '../lib/relay-port.ts';
import { initCalaWasm } from '../lib/cala-wasm.ts';
import { errMsg } from '../lib/errors.ts';
import { FastLoop } from '../lib/fast-loop.ts';
import { transferablesOf } from '../lib/pipeline-types.ts';
import { SolveStage } from '../lib/pipeline-stages.ts';
import { traceBackend } from '../lib/trace-backend.ts';
import type { FrameResponse } from './frame-types.ts';
import type { SolveLink, TraceToSolve } from './solve-types.ts';
import type { StageFree } from './stage-types.ts';

const workerScope = globalThis as unknown as {
  postMessage(msg: FrameResponse, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<SolveLink>) => void) | null;
};

let trace: MessagePort | null = null;
let stage: SolveStage | null = null;
/** Epoch of the running Extract (steps of any other are stale and dropped). */
let epoch = -1;
/** Why the running Extract's start failed (its steps are answered with it), or null. */
let startError: string | null = null;
let queue: Promise<void> = Promise.resolve();

function handle(msg: TraceToSolve): void {
  switch (msg.type) {
    case 'start':
      stage?.dispose();
      stage = null;
      epoch = msg.epoch;
      startError = null;
      // A new fast loop each run: no warm start carries over from the last Extract.
      stage = new SolveStage(new FastLoop(msg.options, null, traceBackend));
      break;
    case 'step': {
      if (msg.epoch !== epoch) return;
      if (!stage) throw new Error(startError ?? 'The solve stage is not running.');
      const step = stage.handle(msg.step, msg.frames);
      workerScope.postMessage({ type: 'pipeline-step', id: msg.id, step }, transferablesOf(step));
      if (msg.frames)
        trace?.postMessage(
          { type: 'free', epoch: msg.epoch, buffer: msg.frames } satisfies StageFree,
          [msg.frames.buffer as ArrayBuffer],
        );
      break;
    }
    case 'stop':
      if (msg.epoch !== epoch) return;
      stage?.dispose();
      stage = null;
      epoch = -1;
      break;
  }
}

workerScope.onmessage = (e) => {
  if (e.data.type !== 'solve-link') return;
  trace?.close();
  trace = e.data.port;
  trace.onmessage = (ev: MessageEvent<TraceToSolve>) => {
    const msg = ev.data;
    queue = queue
      .then(() => (msg.type === 'start' ? initCalaWasm() : undefined))
      .then(() => handle(msg))
      .catch((err: unknown) => {
        if (msg.type === 'step')
          workerScope.postMessage({ type: 'error', id: msg.id, message: errMsg(err) });
        // A failed start leaves no stage: the run's steps are answered with its error.
        else if (msg.type === 'start') {
          stage = null;
          epoch = msg.epoch;
          startError = errMsg(err);
        }
      });
  };
};
