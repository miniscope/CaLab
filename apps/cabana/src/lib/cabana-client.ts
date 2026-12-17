/**
 * Main-thread side of the CaBaNA worker: one request at a time per call, answered by id. One worker
 * per page, started on first use.
 */
import type { PlaceResults } from './place-results.ts';
import type { AurocResults } from './auroc-results.ts';
import type { PethResults } from './peth-results.ts';
import type {
  CabanaMessage,
  CabanaReply,
  CabanaReplies,
  AurocRequest,
  CabanaRequest,
  PethEventCount,
  PethEventsRequest,
  PethRequest,
  PlaceProgress,
  PlaceRequest,
  PositionQcResult,
  PositionSeries,
  PreprocessedArrays,
  CleanedBouts,
  TimingChecks,
  BehaviorQcRequest,
  BehaviorQcResult,
} from '../workers/cabana-types.ts';

/** The slice of a Worker the client uses (tests pass a fake). */
export type CabanaWorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;

/** A client of the CaBaNA worker. */
export interface CabanaClient {
  /** Behavior onto the neural frames; `params` is a (partial) `preprocess` block. */
  preprocess(
    neuralT: Float64Array,
    series: PositionSeries,
    params: object,
  ): Promise<PreprocessedArrays>;
  /** The position checks of a series on the camera's clock; `params` holds `preprocess` and `qc`. */
  qc(series: PositionSeries, params: object): Promise<PositionQcResult>;
  /** Camera times on the neural clock (`preprocess.clock` of `params`). */
  toNeural(cameraT: Float64Array, params: object): Promise<Float64Array>;
  /** Bouts merged and shortened as `preprocess.bouts` of `params` asks. */
  cleanBouts(
    labels: string[],
    starts: Float64Array,
    stops: Float64Array,
    params: object,
  ): Promise<CleanedBouts>;
  /** The behavior checks: epochs per file, markers outside the recording, frame labels. */
  behaviorQc(q: BehaviorQcRequest): Promise<BehaviorQcResult>;
  /** The timing checks: neural and camera frame times, and the camera's cover on the neural clock. */
  timing(
    neuralT: Float64Array,
    cameraT: Float64Array | null,
    cameraOnNeural: Float64Array | null,
  ): Promise<TimingChecks>;
  /**
   * The place-cell analysis of one session; `onProgress` gets the shuffles done between batches.
   * Rejects when the client is disposed (the way a run is cancelled: the worker stops at once).
   */
  place(q: PlaceRequest, onProgress?: (p: PlaceProgress) => void): Promise<PlaceResults>;
  /** The auROC analysis of one session; progress and cancel as for {@link CabanaClient.place}. */
  auroc(q: AurocRequest, onProgress?: (p: PlaceProgress) => void): Promise<AurocResults>;
  /** The PETH analysis of one event set; progress and cancel as for {@link CabanaClient.place}. */
  peth(q: PethRequest, onProgress?: (p: PlaceProgress) => void): Promise<PethResults>;
  /** The events a PETH run would keep, per event choice of `q` (no statistic). */
  pethEvents(q: PethEventsRequest): Promise<PethEventCount[]>;
  version(): Promise<string>;
  dispose(): void;
}

/** Start a client over `makeWorker` (default: the CaBaNA worker module). */
export function createCabanaClient(
  makeWorker: () => CabanaWorkerLike = () =>
    new Worker(new URL('../workers/cabana-worker.ts', import.meta.url), { type: 'module' }),
): CabanaClient {
  const worker = makeWorker();
  let next = 1;
  const pending = new Map<
    number,
    { resolve(v: never): void; reject(e: Error): void; onProgress?: (p: PlaceProgress) => void }
  >();
  worker.onmessage = (e: MessageEvent<CabanaReply>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    if ('progress' in e.data) {
      p.onProgress?.(e.data.progress);
      return;
    }
    pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data.result as never);
    else p.reject(new Error(e.data.error));
  };
  worker.onerror = (e) => {
    const err = new Error(e.message || 'The CaBaNA worker crashed.');
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  };
  const call = <T extends CabanaRequest['type']>(
    req: Extract<CabanaRequest, { type: T }>,
    onProgress?: (p: PlaceProgress) => void,
  ): Promise<CabanaReplies[T]> =>
    new Promise((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve, reject, onProgress });
      const msg: CabanaMessage = { ...req, id };
      worker.postMessage(msg);
    });
  return {
    preprocess: (neuralT, series, params) =>
      call({ type: 'preprocess', neuralT, series, params: JSON.stringify(params) }),
    qc: (series, params) => call({ type: 'qc', series, params: JSON.stringify(params) }),
    cleanBouts: (labels, starts, stops, params) =>
      call({ type: 'cleanBouts', labels, starts, stops, params: JSON.stringify(params) }),
    behaviorQc: (q) => call({ type: 'behaviorQc', ...q }),
    timing: (neuralT, cameraT, cameraOnNeural) =>
      call({ type: 'timing', neuralT, cameraT, cameraOnNeural }),
    toNeural: (cameraT, params) =>
      call({ type: 'toNeural', cameraT, params: JSON.stringify(params) }),
    place: (q, onProgress) => call({ type: 'place', ...q }, onProgress),
    auroc: (q, onProgress) => call({ type: 'auroc', ...q }, onProgress),
    peth: (q, onProgress) => call({ type: 'peth', ...q }, onProgress),
    pethEvents: (q) => call({ type: 'pethEvents', ...q }),
    version: () => call({ type: 'version' }),
    dispose() {
      worker.terminate();
      for (const p of pending.values()) p.reject(new Error('The CaBaNA worker was stopped.'));
      pending.clear();
    },
  };
}

let shared: CabanaClient | null = null;

/** Stop the page's worker (a running place analysis ends) and start a fresh one on next use. */
export function resetCabanaClient(): void {
  shared?.dispose();
  shared = null;
}

/** The page's client, created on first use. */
export function cabanaClient(): CabanaClient {
  shared ??= createCabanaClient();
  return shared;
}
