/**
 * Trace worker (pipeline stage C): the preprocessing back half (background,
 * noise map), the fast loop (library swaps, trace solve, QC) and the feed to
 * the slow worker. It answers the main thread with the `pipeline-step`
 * response of each request, so it owns the slow-worker port and discovery
 * switch in a pipelined run. On the frame-indexed schedule (a recording) it waits before a batch
 * for a free forward buffer (`FastLoop.forwardRoom`); a live stream never waits for the slow
 * worker. A recording on the GPU route (the default) also waits before a batch while the GPU
 * compressor's ring is full (`CompressFeed.room`); holding the job holds its
 * pooled buffer, so the stages before this one wait too. See
 * `lib/pipeline-stages.ts`.
 *
 * Extract, when a solve worker is linked (`connect-solve`): this worker runs the back half and
 * the FOV images only and passes every step on to the solve worker, in order, with each batch's
 * pooled frames; the solve worker solves the traces and answers the main thread, and the frames
 * come back from it to be freed upstream.
 */
// First: relayed stage links (`?relay`) must reach their ports before `onmessage` sees anything.
import '../lib/relay-port.ts';
import { initCalaWasm } from '../lib/cala-wasm.ts';
import { errMsg } from '../lib/errors.ts';
import { CompressFeed } from '../lib/compress-feed.ts';
import { FastLoop } from '../lib/fast-loop.ts';
import { FovProjector } from '../lib/fov-projection.ts';
import { compressFeedOptions, fastLoopOptions } from '../lib/run-cells.ts';
import { transferablesOf, type PipelineStepResult } from '../lib/pipeline-types.ts';
import { BackStage } from '../lib/pipeline-stages.ts';
import { traceBackend } from '../lib/trace-backend.ts';
import type { CompressToFast, FastToCompress } from './compress-types.ts';
import type { FrameRequest, FrameResponse } from './frame-types.ts';
import type { FastToSlow, SlowToFast } from './slow-types.ts';
import type { TraceToSolve } from './solve-types.ts';
import type { StageFree, StageLink, StageMsg } from './stage-types.ts';

const workerScope = globalThis as unknown as {
  postMessage(msg: FrameResponse, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<FrameRequest | StageLink>) => void) | null;
};

let up: MessagePort | null = null;
let slowPort: MessagePort | null = null;
let compressPort: MessagePort | null = null;
let solvePort: MessagePort | null = null;
/** Epoch of the running Extract whose steps go to the solve worker (-1: steps are answered here). */
let solveEpoch = -1;
let stage: BackStage | null = null;
let queue: Promise<void> = Promise.resolve();
/** Look-back runs: frames between snapshots of the back half's state (look-back blocks start from the newest). */
const LOOKBACK_SNAPSHOT_EVERY = 256;
/** Session of the slow loop the last Discover run started (-1: none). */
let slowSession = -1;

/**
 * Stop the running stage and drop the slow loop, also when the stage was an Extract run, which
 * never talks to it (the slow worker may be ended by then: see `FastLoop.dispose`).
 */
function stopStage(): void {
  stage?.dispose();
  stage = null;
  if (solveEpoch >= 0) {
    solvePort?.postMessage({ type: 'stop', epoch: solveEpoch } satisfies TraceToSolve);
    solveEpoch = -1;
  }
  if (slowSession >= 0) {
    slowPort?.postMessage({ type: 'reset', session: slowSession } satisfies FastToSlow);
    slowSession = -1;
  }
}

async function handle(msg: StageMsg): Promise<void> {
  switch (msg.type) {
    case 'start': {
      const cells = msg.cells;
      stopStage();
      const port = cells?.library ? null : slowPort;
      if (port && !cells?.library && (cells?.discover ?? true)) slowSession = cells?.session ?? 0;
      const options = fastLoopOptions(msg.fast, cells, msg.setup.boundaries, port !== null);
      const projector = cells?.projection
        ? new FovProjector(msg.setup.width, msg.setup.height, msg.setup.boundaries ?? [])
        : null;
      if (msg.setup.replay && cells?.library && solvePort) {
        solveEpoch = msg.epoch;
        solvePort.postMessage({ type: 'start', epoch: msg.epoch, options } satisfies TraceToSolve);
        stage = new BackStage(msg.setup, null, projector, 0, cells.keep ?? null);
        break;
      }
      const fast = new FastLoop(
        options,
        port as { postMessage(m: FastToSlow, t?: Transferable[]): void } | null,
        traceBackend,
        cells?.compress && compressPort
          ? new CompressFeed(
              compressFeedOptions(cells, msg.fast, msg.setup.plan),
              compressPort as { postMessage(m: FastToCompress, t?: Transferable[]): void },
            )
          : null,
      );
      stage = new BackStage(
        msg.setup,
        fast,
        projector,
        options.lookback ? LOOKBACK_SNAPSHOT_EVERY : 0,
        cells?.library ? (cells.keep ?? null) : null,
      );
      break;
    }
    case 'job': {
      if (!stage) throw new Error('The trace stage is not running.');
      const s = msg.job.step;
      if (s.phase === 'process') {
        const room = stage.fast?.compressRoom(s.start, s.count);
        if (room) await room;
        // The frame-indexed schedule (a recording): a forward buffer for this batch, or wait.
        const forward = stage.fast?.forwardRoom();
        if (forward) await forward;
      }
      const step = stage.handle(msg.job);
      const corrected = msg.job.corrected;
      if (solveEpoch >= 0) {
        const frames = step.kind === 'batch' ? corrected : undefined;
        solvePort!.postMessage(
          {
            type: 'step',
            epoch: solveEpoch,
            id: msg.id,
            step,
            ...(frames ? { frames } : {}),
          } satisfies TraceToSolve,
          [...transferablesOf(step), ...(frames ? [frames.buffer as ArrayBuffer] : [])],
        );
        // The solve worker sends the frames back once solved (relayed upstream as they come).
        if (frames) break;
      } else
        workerScope.postMessage({ type: 'pipeline-step', id: msg.id, step }, transferablesOf(step));
      if (corrected) {
        up?.postMessage({ type: 'free', epoch: msg.epoch, buffer: corrected } satisfies StageFree, [
          corrected.buffer as ArrayBuffer,
        ]);
      }
      break;
    }
    case 'end': {
      stage?.end();
      const projection = stage?.projector?.result();
      const backState = stage?.finalBackState();
      const step: PipelineStepResult = {
        kind: 'done',
        ...(projection ? { projection } : {}),
        ...(backState ? { backState } : {}),
      };
      if (solveEpoch >= 0)
        solvePort!.postMessage(
          { type: 'step', epoch: solveEpoch, id: msg.id, step } satisfies TraceToSolve,
          transferablesOf(step),
        );
      else
        workerScope.postMessage({ type: 'pipeline-step', id: msg.id, step }, transferablesOf(step));
      break;
    }
    case 'stop':
      stopStage();
      break;
  }
}

workerScope.onmessage = (e) => {
  const data = e.data;
  if (data.type === 'stage-link') {
    up?.close();
    up = data.up;
    up.onmessage = (ev: MessageEvent<StageMsg>) => {
      const msg = ev.data;
      queue = queue
        .then(() => (msg.type === 'start' ? initCalaWasm() : undefined))
        .then(() => handle(msg))
        .catch((err: unknown) => {
          if (msg.type === 'start' || msg.type === 'job' || msg.type === 'end') {
            workerScope.postMessage({
              type: 'error',
              id: msg.id,
              message: errMsg(err),
            });
          }
        });
    };
  } else if (data.type === 'connect-slow') {
    slowPort?.close();
    slowPort = data.port;
    // Slow-worker answers only record state; they are applied between batches.
    slowPort.onmessage = (ev: MessageEvent<SlowToFast>) => stage?.fast?.handleSlow(ev.data);
    workerScope.postMessage({ type: 'ok', id: data.id });
  } else if (data.type === 'connect-compress') {
    compressPort?.close();
    compressPort = data.port;
    // Room in the GPU compressor's ring: recorded at once (a batch may be waiting for it).
    compressPort.onmessage = (ev: MessageEvent<CompressToFast>) =>
      stage?.fast?.compressAnswer(ev.data);
    workerScope.postMessage({ type: 'ok', id: data.id });
  } else if (data.type === 'connect-solve') {
    // Sent between runs (before a pipeline start): used from the next start on.
    solvePort?.close();
    solvePort = data.port ?? null;
    if (solvePort)
      // Solved batches' frames: free upstream, in the motion worker's pool.
      solvePort.onmessage = (ev: MessageEvent<StageFree>) =>
        up?.postMessage(ev.data, [ev.data.buffer.buffer as ArrayBuffer]);
    workerScope.postMessage({ type: 'ok', id: data.id });
  } else if (data.type === 'release-waits') {
    // Stop or a new run: answered at once, not in the queue (a batch may be waiting there for the
    // GPU's ring or for a forward buffer).
    stage?.fast?.releaseWaits();
    workerScope.postMessage({ type: 'ok', id: data.id });
  } else if (data.type === 'set-discovery') {
    stage?.fast?.setDiscovery(data.on && slowPort !== null);
    workerScope.postMessage({ type: 'ok', id: data.id });
  } else if (data.type === 'set-residual') {
    stage?.fast?.setResidual(data.on);
    workerScope.postMessage({ type: 'ok', id: data.id });
  }
};
