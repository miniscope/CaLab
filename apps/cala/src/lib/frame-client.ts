/**
 * Main-thread handle on the pipeline workers: promise-based `open` / `readFrame`
 * and the pipeline calls, over the message protocol in
 * `workers/frame-types.ts`. The per-frame work is split across three workers
 * (frame -> motion -> trace, see `lib/pipeline-stages.ts`), with the flat-field
 * estimator in a fourth and, during Extract, the trace solve in a fifth (the solve worker) and every
 * other batch's read and front half in a sixth (the front helper).
 */
import type { FolderEntry, RecordedPixels, FrameSourceInfo, SessionInput } from './frame-source.ts';
import type { PipelineStepResult } from './pipeline-types.ts';
import type { PipelineOptions, PipelinePlan } from './pipeline-plan.ts';
import type { FlatFieldEvent, FlatFieldMap } from './flat-field.ts';
import type { ReplayInput } from './pipeline-stages.ts';
import type { FrameView } from './preview.ts';
import type { PaceStats } from './frame-pacer.ts';
import { channelsCopy, type PortLike, RelayRouter, realPorts, wirePort } from './relay-port.ts';
import type { CellsSettings } from '../workers/frame-types.ts';
import type { SolveLink } from '../workers/solve-types.ts';
import type { FrontHelperLink } from '../workers/front-helper-types.ts';
import type {
  FrameRequest,
  FrameRequestBody,
  FrameResponse,
  ProbeProgress,
  SessionProbeResult,
} from '../workers/frame-types.ts';

/** The preprocess + motion pipeline, as the UI drives it. */
/** A repeatable run's guarantee lost in the frame worker: why, and from which stream frame. */
export interface RepeatableLost {
  /** The run (`CellsSettings.session`). */
  session: number;
  cause: 'flat-field';
  frame: number;
}

export interface PipelineClient {
  /** Set up the pipeline over the open recording (replacing a running one). */
  startPipeline(
    options?: PipelineOptions,
    cells?: CellsSettings,
    /** Extract: replay the recorded flicker and motion over the first `replay.frameCount` frames. */
    replay?: ReplayInput,
    /** Discover flat field: a stored map of this sensor to start from. */
    flat?: { seed?: FlatFieldMap },
  ): Promise<PipelinePlan>;
  /** End the running pipeline's recording at the current position (finish Discover early). */
  truncatePipeline?(): Promise<void>;
  /** Run one step in the worker. Calls are answered in order. */
  stepPipeline(): Promise<PipelineStepResult>;
  /** Free the worker-side pipeline. */
  stopPipeline(): Promise<void>;
  /** Pace the running pipeline (`fps`, 0 = unpaced) or hold and resume its gate (`paused`). */
  setPace?(pace: { fps?: number; paused?: boolean }): Promise<void>;
  /** The pace gate's readouts (wait, lateness, re-anchors), pushed by the frame worker. Returns an unsubscribe. */
  readonly subscribePaceStats?: (listener: (s: PaceStats) => void) => () => void;
  /** A repeatable run lost its guarantee in the frame worker (`repeatable-lost`). Returns an unsubscribe. */
  readonly subscribeRepeatableLost?: (listener: (e: RepeatableLost) => void) => () => void;
  /** Turn cell discovery on or off in the running pipeline. */
  setDiscovery?(on: boolean): Promise<void>;
  /** Return (or stop returning) the residual preview in the running pipeline. */
  setResidual?(on: boolean): Promise<void>;
  /** Preview this view of every frame of the next batches (null: the last frame only); smooth playback. */
  setFramePreview?(view: FrameView | null): Promise<void>;
  /**
   * The flat-field estimator's status events (absent: no estimator worker, so no
   * online flat field). Returns an unsubscribe.
   */
  readonly subscribeFlatField?: (listener: (e: FlatFieldEvent) => void) => () => void;
  /**
   * End the flat-field estimator's worker (its run is over: no map follows), so it holds no
   * memory; the next Discover start with the flat field on starts and links another.
   */
  releaseFlatField?(): void;
  /**
   * Step requests the caller may keep outstanding (default 2; `createFrameClient` sets
   * `PIPELINED_IN_FLIGHT`, and `EXTRACT_IN_FLIGHT` while an Extract runs).
   */
  readonly maxInFlight?: number;
}

/** What the UI needs from a frame source; the tests substitute a fake. */
export interface FrameClient extends PipelineClient {
  open(entries: FolderEntry[]): Promise<FrameSourceInfo>;
  /** Open sessions as one recording, in order (a Joint run). */
  openSessions?(sessions: SessionInput[]): Promise<FrameSourceInfo>;
  /** Each session's info (or error) for the project's table; nothing stays open. */
  probe?(
    sessions: SessionInput[],
    onProgress?: (p: ProbeProgress) => void,
  ): Promise<SessionProbeResult[]>;
  /** Connect to a live source at a WebSocket URL (the worker owns the socket). */
  openLive?(url: string): Promise<FrameSourceInfo>;
  readFrame(index: number): Promise<RecordedPixels>;
  /** `count` consecutive frames in one buffer of `count * width * height` samples. */
  readFrames(start: number, count: number): Promise<RecordedPixels>;
  /** Hand the trace worker its port to the slow worker (cell discovery). */
  connectSlow?(port: PortLike): Promise<void>;
  /** Hand the trace worker its port to the compress worker. */
  connectCompress?(port: PortLike): Promise<void>;
  /**
   * With the relay on: a link between the trace worker and `other`, relayed through the page
   * (`lib/relay-port.ts`); null without the relay (use a `MessageChannel`).
   */
  relayChannel?(other: Worker): { trace: PortLike; other: PortLike } | null;
  /** `other` is being terminated: drop its relayed links (no-op without the relay). */
  relayRelease?(other: Worker): void;
  /** What decides where motion correction runs, and a trial's outcome (`lib/motion-choice.ts`). */
  motionChoice?(): MotionChoiceInfo;
  dispose(): void;
}

type Pending = {
  resolve: (msg: FrameResponse) => void;
  reject: (err: Error) => void;
};

/** The subset of `Worker` the client uses (so tests can pass a fake). */
export type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;

function expectType<T extends FrameResponse['type']>(
  res: FrameResponse,
  type: T,
): Extract<FrameResponse, { type: T }> {
  if (res.type !== type) throw new Error('Unexpected worker response.');
  return res as Extract<FrameResponse, { type: T }>;
}

/** Step requests outstanding on the client: one per stage plus one in transit. */
export const PIPELINED_IN_FLIGHT = 4;

/**
 * What decides where motion correction runs (`runtime.motion_choice` of the run record): the
 * URL (`?gpu=`), the browser (WebGPU outside Firefox), or a trial in Firefox (`timed`; `pick`
 * and the medians once one ran in this page, ms a frame).
 */
export interface MotionChoiceInfo {
  by: 'url' | 'browser' | 'timed';
  pick: 'gpu' | 'cpu' | null;
  gpuMs: number | null;
  cpuMs: number | null;
}

/**
 * Extract's step requests outstanding: its stages are the two front workers, motion, the back half
 * and the solve, one batch each, plus one in transit.
 */
export const EXTRACT_IN_FLIGHT = 6;

/** Worker factories (tests pass fakes) and the motion backend. */
export interface FrameClientOptions {
  /**
   * WebGPU motion correction (default true; falls back to WASM when unavailable); `auto`: in
   * Firefox, unless the CPU times faster (`lib/motion-choice.ts`); elsewhere WebGPU.
   */
  gpu?: boolean | 'auto';
  makeMotionWorker?: () => WorkerLike;
  makeTraceWorker?: () => WorkerLike;
  /** Extract's solve worker, started at the first Extract (`false`: none; Extract solves in the trace worker). */
  makeSolveWorker?: (() => WorkerLike) | false;
  /** The flat-field estimator's worker (`false`: none, so no online flat field). */
  makeFlatFieldWorker?: (() => WorkerLike) | false;
  /**
   * The frame links (frame -> motion -> trace, frame <-> front helper, and trace -> compress, slow
   * and solve workers) go through the page (`lib/relay-port.ts`) instead of a `MessageChannel`,
   * which copies transferred buffers in Firefox. `auto`: where a `MessageChannel` copies (`channelsCopy`). Default false.
   */
  relay?: boolean | 'auto';
  /**
   * Extract's front helper worker, started at the first Extract (`false`: none; the frame worker
   * runs every batch).
   */
  makeFrontWorker?: (() => WorkerLike) | false;
}

/** Create the pipeline workers, wire their stage and flat-field links, and return the client. */
export function createFrameClient(
  makeWorker: () => WorkerLike = () =>
    new Worker(new URL('../workers/frame-worker.ts', import.meta.url), { type: 'module' }),
  options: FrameClientOptions = {},
): FrameClient {
  const worker = makeWorker();
  const stageWorkers: WorkerLike[] = [
    (
      options.makeMotionWorker ??
      (() =>
        new Worker(new URL('../workers/motion-worker.ts', import.meta.url), { type: 'module' }))
    )(),
    (
      options.makeTraceWorker ??
      (() => new Worker(new URL('../workers/trace-worker.ts', import.meta.url), { type: 'module' }))
    )(),
  ];
  // Firefox: its `MessageChannel`s copy, and its WebGPU motion can be slower than the CPU's.
  const firefoxLike = typeof navigator !== 'undefined' && channelsCopy(navigator.userAgent);
  // With the relay on, the page forwards the frame links; its listeners go on before the client's own `onmessage`.
  const relayOn = options.relay === 'auto' ? firefoxLike : options.relay === true;
  // The GPU/CPU trial only there: elsewhere WebGPU motion was the faster, and Chrome's Discover was
  // no faster with the trial (tools/cala-eval/results/2026-12-02-firefox-stage-messages.md).
  const gpu = options.gpu === 'auto' && !firefoxLike ? true : options.gpu;
  const motionBy: MotionChoiceInfo['by'] =
    options.gpu === 'auto' ? (firefoxLike ? 'timed' : 'browser') : 'url';
  let motionTrial: { pick: 'gpu' | 'cpu'; gpuMs: number; cpuMs: number } | null = null;
  const relay = relayOn ? new RelayRouter() : null;
  const asTarget = (w: WorkerLike) => w as unknown as Worker;
  for (const w of [worker, ...stageWorkers]) relay?.attach(asTarget(w));
  const makeFlatWorker: (() => WorkerLike) | null =
    options.makeFlatFieldWorker !== false
      ? (options.makeFlatFieldWorker ??
        (() =>
          new Worker(new URL('../workers/flat-field-worker.ts', import.meta.url), {
            type: 'module',
          })))
      : null;
  const makeSolveWorker: (() => WorkerLike) | null =
    options.makeSolveWorker !== false
      ? (options.makeSolveWorker ??
        (() =>
          new Worker(new URL('../workers/solve-worker.ts', import.meta.url), { type: 'module' })))
      : null;
  const makeFrontWorker: (() => WorkerLike) | null =
    options.makeFrontWorker !== false
      ? (options.makeFrontWorker ??
        (() =>
          new Worker(new URL('../workers/front-helper-worker.ts', import.meta.url), {
            type: 'module',
          })))
      : null;
  /**
   * The solve worker (null: none yet, or ended): started by an Extract start and ended by any
   * other start, so Discover never holds its memory.
   */
  let solveWorker: WorkerLike | null = null;
  /** The front helper worker (null: none yet, or ended), with the solve worker's lifetime. */
  let frontWorker: WorkerLike | null = null;
  /** The running pipeline is an Extract (`EXTRACT_IN_FLIGHT` step requests). */
  let extractRun = false;
  /** The flat-field worker (null: none on this page, or ended by `releaseFlatField`). */
  let flatWorker: WorkerLike | null = null;
  const flatListeners = new Set<(e: FlatFieldEvent) => void>();
  /** The worker that owns the slow-worker port and the discovery switch. */
  const traceTarget = stageWorkers[1];
  const pending = new Map<number, Pending>();
  /** Progress callbacks of outstanding requests, by id (removed when the request settles). */
  const progressListeners = new Map<number, (p: ProbeProgress) => void>();
  let nextId = 1;
  let terminalError: Error | null = null;
  /**
   * The running pipeline's Discover may wait in the trace worker: for the GPU compressor's ring
   * (`cells.compressGpu`) or for a forward buffer (a recording's frame-indexed schedule,
   * `cells.repeatable`).
   */
  let waitRun = false;
  /**
   * The run is stopped or replaced: a batch waiting in the trace worker (answered at once, outside
   * its queue) must not hold it up.
   */
  function releaseWaits(): void {
    if (waitRun) void call({ type: 'release-waits' }, [], traceTarget).catch(() => {});
    waitRun = false;
  }

  function fail(err: Error): void {
    terminalError ??= err;
    for (const p of pending.values()) p.reject(terminalError);
    pending.clear();
  }

  const paceListeners = new Set<(s: PaceStats) => void>();
  const lostListeners = new Set<(e: RepeatableLost) => void>();
  const onmessage = (e: MessageEvent<FrameResponse>) => {
    if (e.data.type === 'pace-stats') {
      for (const l of paceListeners) l(e.data.stats);
      return;
    }
    if (e.data.type === 'probe-progress') {
      const { id, type: _type, ...p } = e.data;
      progressListeners.get(id)?.(p);
      return;
    }
    if (e.data.type === 'motion-choice') {
      const { pick, gpuMs, cpuMs } = e.data;
      motionTrial = { pick, gpuMs, cpuMs };
      return;
    }
    if (e.data.type === 'repeatable-lost') {
      const { session, cause, frame } = e.data;
      for (const l of lostListeners) l({ session, cause, frame });
      return;
    }
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.type === 'error') p.reject(new Error(e.data.message));
    else p.resolve(e.data);
  };
  const onerror = (e: ErrorEvent) => {
    fail(new Error(e.message || 'A pipeline worker crashed.'));
  };
  for (const w of [worker, ...stageWorkers]) {
    w.onmessage = onmessage;
    w.onerror = onerror;
  }
  /** Start the flat-field worker and link it to the frame worker. */
  function startFlatWorker(make: () => WorkerLike): void {
    const w = make();
    flatWorker = w;
    // The estimator failing must never stop the pipeline: it is reported, not fatal, and a
    // frame-indexed run's stage A stops waiting for it (`flat-failed`).
    const failed = (session: number): void =>
      void call({ type: 'flat-failed', session }).catch(() => {});
    w.onmessage = (e: MessageEvent<FlatFieldEvent>) => {
      if (e.data.type === 'error') failed(e.data.session);
      for (const l of flatListeners) l(e.data);
    };
    w.onerror = (e: ErrorEvent) => {
      failed(-1);
      for (const l of flatListeners)
        l({ type: 'error', session: -1, message: e.message || 'The flat-field worker crashed.' });
    };
    // frame (A) <-> flat-field worker: raw batches with shifts go out, maps and acks come back.
    const af = new MessageChannel();
    w.postMessage({ type: 'flat-link', port: af.port2 }, [af.port2]);
    // The frame worker handles `link-flat` at once, so a request sent after it sees the link.
    void call({ type: 'link-flat', port: af.port1 }, [af.port1]).catch(() => {});
  }
  /**
   * Before a pipeline start: an Extract (`replay`) gets a solve worker linked to the trace worker
   * (started if none is running); any other run ends it and unlinks it.
   */
  async function linkSolveWorker(replay: boolean): Promise<void> {
    if (!makeSolveWorker || replay === (solveWorker !== null)) return;
    if (!replay) {
      relay?.release(asTarget(solveWorker!));
      solveWorker!.terminate();
      solveWorker = null;
      expectType(await call({ type: 'connect-solve' }, [], traceTarget), 'ok');
      return;
    }
    const w = makeSolveWorker();
    // trace (C) <-> solve worker: steps go out, solved batches' frames come back. A relayed
    // channel attaches its listener to `w` before the client's `onmessage` below.
    const cs = relay ? relay.channel(asTarget(traceTarget), asTarget(w)) : new MessageChannel();
    w.onmessage = onmessage;
    w.onerror = onerror;
    solveWorker = w;
    w.postMessage(
      { type: 'solve-link', port: wirePort(cs.port2) } satisfies SolveLink,
      realPorts([cs.port2]),
    );
    expectType(
      await call(
        { type: 'connect-solve', port: wirePort(cs.port1) },
        realPorts([cs.port1]),
        traceTarget,
      ),
      'ok',
    );
  }
  /**
   * Before a pipeline start: an Extract gets a front helper linked to the frame worker (started
   * if none is running); any other run ends it and unlinks it.
   */
  async function linkFrontWorker(replay: boolean): Promise<void> {
    if (!makeFrontWorker || replay === (frontWorker !== null)) return;
    if (!replay) {
      relay?.release(asTarget(frontWorker!));
      frontWorker!.terminate();
      frontWorker = null;
      expectType(await call({ type: 'link-front' }), 'ok');
      return;
    }
    const w = makeFrontWorker();
    // frame (A) <-> front helper: batches go out, filled frames come back. A relayed channel
    // attaches its listener to `w` before the client's `onmessage` below.
    const af = relay ? relay.channel(asTarget(worker), asTarget(w)) : new MessageChannel();
    w.onmessage = onmessage;
    w.onerror = onerror;
    frontWorker = w;
    w.postMessage(
      { type: 'front-link', port: wirePort(af.port2) } satisfies FrontHelperLink,
      realPorts([af.port2]),
    );
    expectType(
      await call({ type: 'link-front', port: wirePort(af.port1) }, realPorts([af.port1])),
      'ok',
    );
  }
  // frame (A) -> motion (B) -> trace (C): jobs go down, freed buffers come back up.
  const ab = relay
    ? relay.channel(asTarget(worker), asTarget(stageWorkers[0]))
    : new MessageChannel();
  const bc = relay
    ? relay.channel(asTarget(stageWorkers[0]), asTarget(stageWorkers[1]))
    : new MessageChannel();
  stageWorkers[0].postMessage(
    { type: 'stage-link', up: ab.port2, down: bc.port1, gpu },
    realPorts([ab.port2, bc.port1]),
  );
  stageWorkers[1].postMessage({ type: 'stage-link', up: bc.port2 }, realPorts([bc.port2]));
  void call({ type: 'link', down: wirePort(ab.port1) }, realPorts([ab.port1])).catch(() => {});
  if (makeFlatWorker) startFlatWorker(makeFlatWorker);

  function call(
    req: FrameRequestBody,
    transfer: Transferable[] = [],
    target: WorkerLike = worker,
    onProgress?: (p: ProbeProgress) => void,
  ): Promise<FrameResponse> {
    if (terminalError) return Promise.reject(terminalError);
    const id = nextId++;
    if (onProgress) progressListeners.set(id, onProgress);
    const settled = new Promise<FrameResponse>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        target.postMessage({ ...req, id } as FrameRequest, transfer);
      } catch (err) {
        // A cloning/transfer failure belongs to this request; the worker can
        // still handle later calls. Do not retain this rejected request.
        pending.delete(id);
        reject(err);
      }
    });
    if (!onProgress) return settled;
    return settled.finally(() => progressListeners.delete(id));
  }

  return {
    get maxInFlight() {
      return extractRun ? EXTRACT_IN_FLIGHT : PIPELINED_IN_FLIGHT;
    },
    subscribePaceStats(listener: (s: PaceStats) => void) {
      paceListeners.add(listener);
      return () => void paceListeners.delete(listener);
    },
    subscribeRepeatableLost(listener: (e: RepeatableLost) => void) {
      lostListeners.add(listener);
      return () => void lostListeners.delete(listener);
    },
    ...(makeFlatWorker
      ? {
          subscribeFlatField(listener: (e: FlatFieldEvent) => void) {
            flatListeners.add(listener);
            return () => void flatListeners.delete(listener);
          },
          releaseFlatField() {
            flatWorker?.terminate();
            flatWorker = null;
          },
        }
      : {}),
    async open(entries) {
      releaseWaits();
      return expectType(await call({ type: 'open', entries }), 'opened').info;
    },
    async openSessions(sessions) {
      releaseWaits();
      return expectType(await call({ type: 'open-sessions', sessions }), 'opened').info;
    },
    async probe(sessions, onProgress) {
      const res = await call({ type: 'probe', sessions }, [], worker, onProgress);
      return expectType(res, 'probed').results;
    },
    async openLive(url) {
      releaseWaits();
      return expectType(await call({ type: 'open-live', url }), 'opened').info;
    },
    async readFrames(start, count) {
      return expectType(await call({ type: 'read', start, count }), 'frames').pixels;
    },
    readFrame(index) {
      return this.readFrames(index, 1);
    },
    async startPipeline(options = {}, cells, replay, flat) {
      releaseWaits();
      // A Discover run with the flat field on needs its estimator: started again if it was ended.
      if (makeFlatWorker && !flatWorker && !replay && options.flatField !== false)
        startFlatWorker(makeFlatWorker);
      waitRun = cells?.compressGpu === true || (cells?.repeatable === true && !replay);
      await linkSolveWorker(replay !== undefined);
      await linkFrontWorker(replay !== undefined);
      extractRun = replay !== undefined;
      return expectType(
        await call({
          type: 'pipeline-start',
          options,
          cells,
          ...(replay ? { replay } : {}),
          ...(flat ? { flat } : {}),
        }),
        'pipeline-ready',
      ).plan;
    },
    async truncatePipeline() {
      expectType(await call({ type: 'pipeline-truncate' }), 'ok');
    },
    async setPace(pace) {
      expectType(await call({ type: 'pace', ...pace }), 'ok');
    },
    async setDiscovery(on) {
      expectType(await call({ type: 'set-discovery', on }, [], traceTarget), 'ok');
    },
    async setResidual(on) {
      expectType(await call({ type: 'set-residual', on }, [], traceTarget), 'ok');
    },
    async setFramePreview(view) {
      expectType(await call({ type: 'set-frame-preview', view }), 'ok');
    },
    async connectSlow(port) {
      expectType(
        await call({ type: 'connect-slow', port: wirePort(port) }, realPorts([port]), traceTarget),
        'ok',
      );
    },
    async connectCompress(port) {
      expectType(
        await call(
          { type: 'connect-compress', port: wirePort(port) },
          realPorts([port]),
          traceTarget,
        ),
        'ok',
      );
    },
    relayChannel(other) {
      if (!relay) return null;
      const ch = relay.channel(asTarget(traceTarget), other);
      return { trace: ch.port1, other: ch.port2 };
    },
    relayRelease(other) {
      relay?.release(other);
    },
    motionChoice() {
      return {
        by: motionBy,
        pick: motionTrial?.pick ?? null,
        gpuMs: motionTrial && Number.isFinite(motionTrial.gpuMs) ? motionTrial.gpuMs : null,
        cpuMs: motionTrial && Number.isFinite(motionTrial.cpuMs) ? motionTrial.cpuMs : null,
      };
    },
    async stepPipeline() {
      return expectType(await call({ type: 'pipeline-step' }), 'pipeline-step').step;
    },
    async stopPipeline() {
      releaseWaits();
      expectType(await call({ type: 'pipeline-stop' }), 'pipeline-stopped');
    },
    dispose() {
      // Terminating drops the worker's wasm memory along with its tables.
      worker.terminate();
      for (const w of stageWorkers) w.terminate();
      flatWorker?.terminate();
      if (solveWorker) relay?.release(asTarget(solveWorker));
      solveWorker?.terminate();
      if (frontWorker) relay?.release(asTarget(frontWorker));
      frontWorker?.terminate();
      fail(new Error('The frame client was disposed.'));
    },
  };
}
