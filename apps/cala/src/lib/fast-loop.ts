/**
 * The fast loop, inside the trace worker (in Extract, the solve worker): solves every preprocessed,
 * motion-corrected frame for the traces of the current footprint library,
 * forwards frames to the slow worker (cell discovery), and swaps in the
 * libraries it publishes between batches.
 *
 * How it waits for the slow worker depends on the source (`ForwardPool`): a
 * recording runs on the frame-indexed schedule (`RunCells.repeatable`), where the
 * caller awaits `forwardRoom` before each batch, so every batch is forwarded and
 * each library is adopted at the frame it is stamped with (`adoptFrame`); a live
 * stream never waits, drops a batch when no buffer is free and adopts the newest
 * library as it arrives.
 *
 * `handleSlow` only records what arrived (a returned buffer, a library's
 * bytes); the library is read back and swapped at the start of the next
 * `process` call, so a swap always happens between frames, and warm starts
 * follow cell ids. The bytes carry the solver's precomputed terms, so the swap
 * is a copy, not a rebuild.
 */
import type { CompressToFast } from '../workers/compress-types.ts';
import type { FastToSlow, PortLike, SlowToFast } from '../workers/slow-types.ts';
import type { LookbackPins } from '../workers/lookback-types.ts';
import type { CompressFeedLike } from './compress-feed.ts';
import { ForwardPool } from './forward-pool.ts';
import { runParams } from './run-params.ts';
import type { QcWire } from './qc.ts';
import { normalizeRunCells, type RunCells } from './run-cells.ts';

/** What the fast loop needs of a `TraceLibrary`. */
export interface TraceLibraryLike {
  readonly version: number;
  ids(): Uint32Array;
  /** No functional of the library reads a pixel outside `keep` (1 = kept). */
  fovWithin(keep: Uint8Array): boolean;
  /**
   * The same cells cropped to keep region `keep` of version `keepVersion`, under the version every
   * worker gives this published library under that keep (`TraceLibrary.cropped`).
   */
  cropped(keep: Uint8Array, keepVersion: number): TraceLibraryLike;
  free(): void;
}

/** What the fast loop needs of a `TraceEngine`. */
export interface TraceEngineLike {
  setLibrary(lib: TraceLibraryLike): void;
  processFrames(frames: Float32Array, count: number): Float32Array;
  /**
   * Background coefficients of the last solved batch (also through a QC monitor), frame
   * after frame; the slow loop needs them with the traces. Absent in some test fakes.
   */
  lastBackground?(): Float32Array;
  /** Residual of the last solved frame (`frame` is that frame); empty when there is none. */
  residualOfLast?(frame: Float32Array): Float32Array;
  /** Also compute the signed (unclipped) traces of each batch (`lastSigned`). */
  setSigned?(on: boolean): void;
  /** Reassociated ring gradients, only for a replay with frozen footprints. */
  setConsolidatedRingGradient?(on: boolean): void;
  /** Frames solved with a non-finite pixel (the missing-sample path); absent in some test fakes. */
  readonly framesWithMissing?: number;
  /** Signed traces of the last solved batch, laid out as its traces; empty when off. */
  lastSigned?(): Float32Array;
  free(): void;
}

/** What the fast loop needs of a `QcMonitor` (online quality control). */
export interface QcMonitorLike {
  /** Solves the batch with `engine` (same result as `engine.processFrames`) and observes it. */
  processFrames(engine: TraceEngineLike, frames: Float32Array, count: number): Float32Array;
  /** As `processFrames`, with each frame's rigid shift (feeds `motion_r2`); absent: shifts are not used. */
  processFramesShifted?(
    engine: TraceEngineLike,
    frames: Float32Array,
    count: number,
    dy: Float32Array,
    dx: Float32Array,
  ): Float32Array;
  setNoise(noise: Float32Array): void;
  /** Replace the FOV mask with the keep region (1 = kept). */
  setKeep(keep: Uint8Array): void;
  cellMetrics(): Float64Array;
  globalMetrics(): Float64Array;
  neighbours(slot: number): Float64Array;
  residualMap(): Float32Array;
  residualMapDims(): Uint32Array;
  free(): void;
}

/** What a `QcMonitor` is built from. */
export interface QcSetup {
  width: number;
  height: number;
  fov: Uint8Array;
  noise: Float32Array;
  /** The run's resolved params (`run-params.ts`). */
  params: string;
}

/** Constructors of the WASM objects (the real ones, or fakes in tests). */
export interface TraceBackend {
  libraryFromBytes(bytes: Uint8Array): TraceLibraryLike;
  /** A trace engine on `lib`, with the solver settings of `params` (the run's resolved params). */
  newEngine(lib: TraceLibraryLike, params: string): TraceEngineLike;
  /** Online QC (absent: no QC). */
  newQc?(setup: QcSetup): QcMonitorLike;
  /** `QcMonitor.cellFields()` / `globalFields()`, comma-separated. */
  qcFields?(): { cell: string; global: string };
  /**
   * Back-process and solve using one full-batch copy into WASM, folding the
   * batch into `fov` (if any) from that copy: the mean from the frames as
   * passed in, the max from the frames after the back half.
   */
  backAndTrace?(
    pre: RegisteredPreprocessor,
    engine: TraceEngineLike,
    qc: QcMonitorLike | null,
    frames: Float32Array,
    count: number,
    dy: Float32Array,
    dx: Float32Array,
    refreshQcNoise: boolean,
    fov: FovImagesLike | null,
  ): Float32Array;
}

/**
 * The FOV images one batch goes into (`FovAccumulator`): `count` whole frames,
 * registered before the back half into the mean, after it into the max.
 */
export interface FovImagesLike {
  addMean(frames: Float32Array, count: number): void;
  addMax(frames: Float32Array, count: number): void;
}

/** What the fast loop reads from the preprocessor when the slow loop starts. */
export interface CalibrationSource {
  fovMask(): Uint8Array;
  noiseSigma(): Float32Array;
}

export interface RegisteredPreprocessor extends CalibrationSource {
  backFramesRegistered(
    frames: Float32Array,
    count: number,
    dy: Float32Array,
    dx: Float32Array,
  ): Float64Array;
}

/** The fast loop's settings; the slow loop's run options (`RunCells`) go to its `init`. */
export interface FastLoopOptions extends RunCells {
  width: number;
  height: number;
  /** Frames per batch: the size of the forwarded buffers. */
  batchSize: number;
  session: number;
  /** The run's resolved params (`run-params.ts`): its frame rate, QC and slow loop. */
  params: string;
  /** Run cell discovery (forward frames to the slow worker). */
  discover?: boolean;
  /**
   * A seeded run: the first forwarded batch carries the mean of the registered frames before the
   * back half from the run's first frame to its end (`FastToSlow` `seedMoving`). Needs the
   * registered path (`process`'s `registered`).
   */
  seedMoving?: boolean;
  /** Slow-loop work units per observed frame (default the params' `discover.budget`). */
  budget?: number;
  /** First frame the slow loop sees (the noise map needs a few frames). */
  startFrame?: number;
  /** Send a fresh noise map every this many frames. */
  noiseEvery?: number;
  /** Forward buffers (batches in flight to the slow worker). */
  poolSize?: number;
  /** Run online quality control on the traces (when the backend has it). */
  qc?: boolean;
  /** Stream time between QC snapshots sent to the main thread, s (paced by frames, not the wall clock). */
  qcEveryS?: number;
  /** Solve with this library (`TraceLibrary.toBytes()`) from the first frame (Extract: the final library). */
  initialLibrary?: Uint8Array;
  /**
   * Extract: the final keep region (1 = kept), fixed from frame 0. The initial library must read
   * nothing outside it, or the first batch fails (the library and the keep are of different runs).
   */
  keep?: Uint8Array;
  /** Return the model residual of each batch's last frame (the app's residual view). */
  residual?: boolean;
  /**
   * Also return each batch's signed (unclipped) traces (`CellsBatch.signed`):
   * Extract turns it on, the live stages do not need them.
   */
  signed?: boolean;
}

/** Defaults of `FastLoopOptions` (the params set the rest). */
export const FAST_LOOP_DEFAULTS = {
  startFrame: 50,
  noiseEvery: 200,
  // One batch being observed, one queued.
  poolSize: 2,
  qc: true,
  qcEveryS: 1,
  residual: false,
  signed: false,
  seedMoving: false,
} as const;

/** The fast loop's output for one batch. */
export interface CellsBatch {
  /** Library version that produced the traces (0 = none yet). */
  version: number;
  /** Cell ids in trace order. */
  ids: Uint32Array;
  /** `count * ids.length` traces, frame after frame. */
  traces: Float32Array;
  /**
   * The signed (unclipped) traces, laid out as `traces` (with `signed` on and
   * cells in the library): each trace plus the residual's projection on the
   * cell, so a quiet cell sits at 0 with symmetric noise instead of clipped.
   */
  signed?: Float32Array;
  /** Wall time of the library swap (0 without one), the solve and the forward copy, ms. */
  swapMs: number;
  solveMs: number;
  forwardMs: number;
  /** Discovery is running (frames are being forwarded or dropped). */
  discovering: boolean;
  /** Totals since the start: frames forwarded and dropped for the slow loop. */
  forwardedFrames: number;
  droppedFrames: number;
  /** Totals since the start: batches that waited for a free forward buffer, and the wait, ms. */
  forwardWaits: number;
  forwardWaitMs: number;
  /** Stream frame up to which the slow loop has consumed batches. */
  slowFrame: number;
  /** QC is observing the traces (its cost is part of `solveMs`). */
  qcOn: boolean;
  /** A QC snapshot, about once per `qcEveryS` of stream time. */
  qc?: QcWire;
  /** Wall time of copying and sending the batch to the compress worker, ms (compression on). */
  compressMs?: number;
  /** Frames the trace solve met with a non-finite pixel so far (`TraceEngine.framesWithMissing`; absent: not counted). */
  framesWithMissing?: number;
  /**
   * Full-frame model residual of the batch's last frame (with `residual` on
   * and cells in the library). The worker turns it into a preview and drops
   * it before the batch is posted.
   */
  residual?: Float32Array;
}

const now = (): number => performance.now();

export class FastLoop {
  private readonly o: Required<
    Omit<FastLoopOptions, 'initialLibrary' | 'budget' | 'keep' | keyof RunCells>
  >;
  /** The run's frame rate, Hz (the params' `fps`: the recording's or the declared fallback). */
  private readonly fps: number;
  /** Slow-loop work units per observed frame. */
  private readonly budget: number;
  /** The slow loop's run options, normalized; sent as they are in its `init`. */
  private readonly run: RunCells;
  private readonly frozenReplay: boolean;
  private readonly px: number;
  private readonly port: PortLike<FastToSlow> | null;
  private readonly backend: TraceBackend;
  private readonly pool: ForwardPool;
  private engine: TraceEngineLike | null = null;
  /** The library the engine solves with (cropped to keep when keep is set); owned here. */
  private lib: TraceLibraryLike | null = null;
  /** Published version of the library in hand (the slow loop's; 0 = none yet). */
  private version = 0;
  /** Version of the library the engine solves with (`lib.version`: the cropped copy's under keep). */
  private solveVersion = 0;
  /**
   * The keep region in force (null: the sensor FOV mask, until stage C sets one). `fixed`: Extract's
   * final keep, which every library must already be within.
   */
  private keep: { mask: Uint8Array; version: number; fixed: boolean } | null = null;
  private ids: Uint32Array = new Uint32Array(0);
  private qc: QcMonitorLike | null = null;
  private qcFields: { cell: string[]; global: string[] } | null = null;
  private qcNoise = 0;
  private qcLastFrame = -Infinity;
  private qcFrame = 0;
  private qcRefreshDeferred = false;
  private pendingLibrary: Uint8Array | null = null;
  /**
   * The frame-indexed schedule: stamped libraries waiting for their adoption frame (`adoptFrame`), oldest
   * first. An unstamped one goes to `pendingLibrary`.
   */
  private stamped: { version: number; bytes: Uint8Array; at: number }[] = [];
  /** Stream frame the next batch starts at (the end of the last one solved). */
  private nextStart = 0;
  /** Stamped libraries that came after their adoption frame had been solved. */
  private lateLibraries = 0;
  private initSent = false;
  /** The calibration of the last batch solved (null: none yet), for an init sent at the end. */
  private calibration: CalibrationSource | null = null;
  /**
   * `seedMoving`: the sum of every frame before the back half (non-finite as 0) and their
   * count, from the run's first frame until a batch is forwarded.
   */
  private seedSum: Float64Array | null = null;
  private seedCount = 0;
  private seedSent = false;
  private lastNoise = 0;
  private slowFrame = 0;
  /** Discovery was turned back on: frames skipped while it was off are not lag. */
  private resumed = false;
  private disposed = false;

  constructor(
    options: FastLoopOptions,
    port: PortLike<FastToSlow> | null,
    backend: TraceBackend,
    /** The feed to the compress worker (`null`: no compression). */
    private readonly feed: CompressFeedLike | null = null,
  ) {
    const { initialLibrary, budget, keep, ...rest } = options;
    this.run = normalizeRunCells(rest);
    this.o = { ...FAST_LOOP_DEFAULTS, discover: true, ...rest };
    const engine = runParams(options.params).engine;
    this.fps = engine.fps;
    this.budget = budget ?? engine.slow_loop.budget;
    this.pendingLibrary = initialLibrary ?? null;
    this.frozenReplay = initialLibrary !== undefined;
    this.px = options.width * options.height;
    this.port = port;
    this.backend = backend;
    this.pool = new ForwardPool(this.o.poolSize, this.o.batchSize * this.px);
    if (keep) this.keep = { mask: keep, version: 0, fixed: true };
  }

  /**
   * Keep region `mask` (1 = kept) of version `version` (`KeepRegion.version`) is in force from the
   * next batch (stage C: before that batch's solve). The library in hand is cropped to it, QC
   * takes it, and the slow loop gets it ahead of that batch's frames (the port keeps the order).
   * `sessionStart`: the change came with the start of that session (1-based) of a Joint run.
   */
  setKeep(mask: Uint8Array, version: number, sessionStart?: number): void {
    if (this.keep?.fixed) throw new Error("Extract's keep is fixed from frame 0.");
    this.keep = { mask, version, fixed: false };
    const lib = this.lib;
    if (this.engine && lib && !lib.fovWithin(mask)) {
      const c = lib.cropped(mask, version);
      this.engine.setLibrary(c);
      lib.free();
      this.lib = c;
      this.solveVersion = c.version;
    }
    this.qc?.setKeep(mask);
    if (this.initSent && this.port)
      this.port.postMessage({
        type: 'keep',
        session: this.o.session,
        version,
        mask: mask.slice(),
        ...(sessionStart !== undefined ? { sessionStart } : {}),
      });
  }

  /** Frames the trace solve met with a non-finite pixel so far (undefined: not counted). */
  get framesWithMissing(): number | undefined {
    return this.engine?.framesWithMissing;
  }

  get session(): number {
    return this.o.session;
  }

  get libraryVersion(): number {
    return this.version;
  }

  get discovering(): boolean {
    return this.o.discover && this.port !== null;
  }

  /** Turn discovery on or off (off: nothing is forwarded; the library stays). */
  setDiscovery(on: boolean): void {
    if (on && !this.o.discover) this.resumed = true;
    this.o.discover = on;
  }

  /** Return the residual of each batch's last frame (see `CellsBatch.residual`), or stop. */
  setResidual(on: boolean): void {
    this.o.residual = on;
  }

  /**
   * A GPU factor run: resolves when a batch of `count` frames from `start`
   * fits the GPU compressor's ring (null: no wait; see `CompressFeed.room`).
   */
  compressRoom(start: number, count: number): Promise<void> | null {
    return this.feed?.room?.(start, count) ?? null;
  }

  /** The compress worker's answer on the feed's port. */
  compressAnswer(msg: CompressToFast): void {
    this.feed?.answer?.(msg);
  }

  /**
   * The frame-indexed schedule: resolves when a forward buffer is free for the next batch (null: one
   * is, or no wait applies). Awaited before `process`, so no batch is dropped for the slow loop. A
   * live stream, a run without discovery and Extract never wait.
   */
  forwardRoom(): Promise<void> | null {
    if (this.run.repeatable !== true || !this.discovering || this.disposed) return null;
    return this.pool.room();
  }

  /**
   * The run is stopped or replaced: a batch waiting for the GPU's ring goes on, without the run's
   * factors, and one waiting for a forward buffer goes on (and is dropped for the slow loop).
   */
  releaseWaits(): void {
    this.feed?.release?.();
    this.pool.releaseWaits();
  }

  /** A message from the slow worker. Records it; never calls into WASM. */
  handleSlow(msg: SlowToFast): void {
    if (msg.session !== this.o.session || this.disposed) return;
    if (msg.type === 'ack') {
      this.pool.release(msg.frames);
      this.slowFrame = Math.max(this.slowFrame, msg.start + msg.count);
    } else if (msg.type === 'library') {
      if (msg.frame !== undefined) {
        const at = this.adoptFrame(msg.frame);
        // Too late for its frame: adopted at the next batch, and counted.
        if (at < this.nextStart) this.lateLibraries++;
        if (msg.version > this.version)
          this.stamped.push({ version: msg.version, bytes: msg.bytes, at });
      }
      // Only the newest matters: an older pending version is replaced.
      else if (msg.version > this.version) this.pendingLibrary = msg.bytes;
      // The compress worker back-fills with the newest library, also the
      // final one, which arrives after the last batch and is never applied here.
      this.feed?.library(msg.version, msg.bytes);
    }
  }

  /**
   * The frame-indexed schedule: the first stream frame solved with a library published at the batch
   * that ended at stream frame `frame`. One batch more than the forward buffers can hold: the fast
   * loop starts that batch only once a buffer is free (`forwardRoom`), which needs the ack of the
   * batch that published the library, and the slow worker sends the library before that ack on the
   * same port. So a library is never late.
   */
  adoptFrame(frame: number): number {
    return frame + (this.o.poolSize + 1) * this.o.batchSize;
  }

  /**
   * Solve `count` frames (`frames` holds at least `count * width * height`
   * values) that start at stream frame `start`, then forward them.
   * `fov`: the FOV images these frames go into, folded exactly once around
   * the back half (needs `shifts` and `registered`).
   */
  process(
    frames: Float32Array,
    start: number,
    count: number,
    calibration: CalibrationSource,
    shifts?: { dy: Float32Array; dx: Float32Array },
    registered?: RegisteredPreprocessor,
    fov: FovImagesLike | null = null,
  ): CellsBatch {
    if (fov && !(registered && shifts))
      throw new Error(
        'FOV images are folded around the back half: pass the shifts and preprocessor.',
      );
    const t0 = now();
    this.takeStamped(start);
    this.applyPendingLibrary();
    this.nextStart = start + count;
    this.calibration = calibration;
    const t1 = now();
    const n = count * this.px;
    const batch = frames.subarray(0, n);
    const fused = !!(
      registered &&
      shifts &&
      this.engine &&
      this.ids.length &&
      this.backend.backAndTrace
    );
    if (this.o.seedMoving && !this.seedSent && registered) this.addSeedFrames(batch, count);
    if (registered && shifts && !fused) {
      fov?.addMean(batch, count);
      registered.backFramesRegistered(batch, count, shifts.dy, shifts.dx);
      fov?.addMax(batch, count);
    }
    let traces: Float32Array = new Float32Array(0);
    let background: Float32Array | undefined;
    let signed: Float32Array | undefined;
    let qcOn = false;
    if (this.engine && this.ids.length > 0) {
      const qc = this.qcMonitor(start, calibration, fused);
      qcOn = qc !== null;
      traces = fused
        ? this.backend.backAndTrace!(
            registered!,
            this.engine,
            qc,
            batch,
            count,
            shifts!.dy,
            shifts!.dx,
            this.qcRefreshDeferred,
            fov,
          )
        : qc
          ? shifts && qc.processFramesShifted
            ? qc.processFramesShifted(this.engine, batch, count, shifts.dy, shifts.dx)
            : qc.processFrames(this.engine, batch, count)
          : this.engine.processFrames(batch, count);
      if (qc) this.qcFrame = start + count;
      background = this.engine.lastBackground?.();
      if (this.o.signed) signed = this.engine.lastSigned?.();
    }
    // One frame per batch, only while the residual view is shown.
    const residual =
      this.o.residual && this.engine?.residualOfLast && this.ids.length > 0 && count > 0
        ? this.engine.residualOfLast(batch.subarray((count - 1) * this.px, count * this.px))
        : null;
    const t2 = now();
    this.forward(batch, start, count, traces, background, calibration);
    const t3 = now();
    this.feed?.push(batch, start, count);
    const compressMs = this.feed ? now() - t3 : undefined;
    const qc = qcOn ? this.qcSnapshot() : undefined;
    return {
      version: this.version,
      ids: this.ids.slice(),
      traces,
      ...(signed && signed.length === traces.length ? { signed } : {}),
      swapMs: t1 - t0,
      solveMs: t2 - t1,
      forwardMs: t3 - t2,
      discovering: this.discovering,
      forwardedFrames: this.pool.forwardedFrames,
      droppedFrames: this.pool.droppedFrames,
      forwardWaits: this.pool.waits,
      forwardWaitMs: this.pool.waitMs,
      slowFrame: this.slowFrame,
      qcOn,
      ...(qc ? { qc } : {}),
      ...(compressMs === undefined ? {} : { compressMs }),
      ...(this.engine?.framesWithMissing === undefined
        ? {}
        : { framesWithMissing: this.engine.framesWithMissing }),
      ...(residual && residual.length === this.px ? { residual } : {}),
    };
  }

  /** The QC monitor, created on first use; refreshes its noise map now and then. */
  private qcMonitor(
    start: number,
    calibration: CalibrationSource,
    deferNoise = false,
  ): QcMonitorLike | null {
    this.qcRefreshDeferred = false;
    const b = this.backend;
    if (!this.o.qc || !b.newQc || !b.qcFields) return null;
    if (!this.qc) {
      const f = b.qcFields();
      this.qcFields = { cell: f.cell.split(','), global: f.global.split(',') };
      this.qc = b.newQc({
        width: this.o.width,
        height: this.o.height,
        fov: this.keep?.mask ?? calibration.fovMask(),
        noise: calibration.noiseSigma(),
        params: this.o.params,
      });
      this.qcNoise = start;
      this.qcRefreshDeferred = deferNoise;
    } else if (start - this.qcNoise >= this.o.noiseEvery) {
      if (deferNoise) this.qcRefreshDeferred = true;
      else this.qc.setNoise(calibration.noiseSigma());
      this.qcNoise = start;
    }
    return this.qc;
  }

  /**
   * Copy the QC metrics out, at most once per `qcEveryS` of stream time, so
   * the History view gets the same spacing at 52 fps from a file, 30 fps
   * live, or while the main thread is slow.
   */
  private qcSnapshot(): QcWire | undefined {
    const qc = this.qc;
    const fields = this.qcFields;
    if (!qc || !fields || this.qcFrame - this.qcLastFrame < this.o.qcEveryS * this.fps)
      return undefined;
    this.qcLastFrame = this.qcFrame;
    const t = now();
    const cells = qc.cellMetrics();
    const n = fields.cell.length > 0 ? Math.floor(cells.length / fields.cell.length) : 0;
    const nbStarts = new Uint32Array(n + 1);
    const lists: Float64Array[] = [];
    let total = 0;
    for (let s = 0; s < n; s++) {
      const l = qc.neighbours(s);
      lists.push(l);
      total += l.length / 3;
      nbStarts[s + 1] = total;
    }
    const nb = new Float32Array(total * 3);
    let o = 0;
    for (const l of lists) {
      nb.set(l, o);
      o += l.length;
    }
    return {
      frame: this.qcFrame,
      version: this.version,
      cellFields: fields.cell,
      globalFields: fields.global,
      cells,
      global: qc.globalMetrics(),
      nbStarts,
      nb,
      residualDims: qc.residualMapDims(),
      residual: qc.residualMap(),
      buildMs: now() - t,
    };
  }

  /**
   * The recording ended: let the slow loop publish what it has. A slow loop that was never sent a
   * batch (Find new cells off with no seed, or no frame past `startFrame`) is initialised now, so
   * it publishes its final library (no cells) like any other run.
   */
  end(): void {
    const port = this.port;
    if (port && !this.initSent && this.calibration) this.sendInit(port, this.calibration);
    if (this.initSent)
      port?.postMessage({ type: 'end', session: this.o.session, frames: this.nextStart });
    this.feed?.end();
  }

  /**
   * Free the loop and drop the slow loop. Extract never talks to the slow loop: it solves with
   * the library it is given, so the main thread ends the slow worker once that library is out
   * (`App.tsx`).
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pool.releaseWaits();
    this.port?.postMessage({ type: 'reset', session: this.o.session });
    this.feed?.reset();
    this.qc?.free();
    this.qc = null;
    this.engine?.free();
    this.engine = null;
    this.lib?.free();
    this.lib = null;
    this.pendingLibrary = null;
    this.stamped = [];
  }

  /** The newest stamped library due by the batch at `start` becomes the pending one (older ones go). */
  private takeStamped(start: number): void {
    let k = 0;
    while (k < this.stamped.length && this.stamped[k].at <= start) k++;
    if (k === 0) return;
    const newest = this.stamped.splice(0, k).pop()!;
    if (newest.version > this.version) this.pendingLibrary = newest.bytes;
  }

  private applyPendingLibrary(): void {
    const bytes = this.pendingLibrary;
    if (!bytes) return;
    this.pendingLibrary = null;
    let lib = this.backend.libraryFromBytes(bytes);
    const published = lib.version;
    try {
      const keep = this.keep;
      if (keep && !lib.fovWithin(keep.mask)) {
        if (keep.fixed)
          throw new Error(
            `Library ${published} reads pixels outside the keep region it is solved under.`,
          );
        // Built on an older keep (published before the slow loop took the newest).
        const c = lib.cropped(keep.mask, keep.version);
        lib.free();
        lib = c;
      }
      if (this.engine) this.engine.setLibrary(lib);
      else {
        this.engine = this.backend.newEngine(lib, this.o.params);
        if (this.frozenReplay) this.engine.setConsolidatedRingGradient?.(true);
        if (this.o.signed) this.engine.setSigned?.(true);
      }
    } catch (err) {
      lib.free();
      throw err;
    }
    this.lib?.free();
    this.lib = lib;
    this.version = published;
    this.solveVersion = lib.version;
    this.ids = lib.ids();
  }

  /**
   * Look-back runs: the flat-field map and back-state snapshot in force after the next batch
   * (stage C), sent with it to the slow worker (`FastToSlow` `pins`).
   */
  pins: LookbackPins | null = null;

  private addSeedFrames(batch: Float32Array, count: number): void {
    const px = this.px;
    const sum = (this.seedSum ??= new Float64Array(px));
    for (let f = 0; f < count; f++) {
      const o = f * px;
      for (let i = 0; i < px; i++) {
        const v = batch[o + i];
        if (Number.isFinite(v)) sum[i] += v;
      }
    }
    this.seedCount += count;
  }

  /**
   * The seed's moving image, once (the first forwarded batch of a seeded run): the mean of the
   * frames before the back half so far, as `motion::session::frames_mean` takes it.
   */
  private seedMean(): Float32Array | null {
    if (!this.seedSum || this.seedSent) return null;
    const k = 1 / this.seedCount;
    const mean = new Float32Array(this.px);
    for (let i = 0; i < this.px; i++) mean[i] = this.seedSum[i] * k;
    this.seedSum = null;
    this.seedSent = true;
    return mean;
  }

  /** Start the slow loop's session with this run's geometry, calibration and options. */
  private sendInit(port: PortLike<FastToSlow>, calibration: CalibrationSource): void {
    port.postMessage(
      {
        type: 'init',
        session: this.o.session,
        width: this.o.width,
        height: this.o.height,
        fov: this.keep?.mask.slice() ?? calibration.fovMask(),
        ...(this.keep ? { keepVersion: this.keep.version } : {}),
        noise: calibration.noiseSigma(),
        params: this.o.params,
        budget: this.budget,
        ...this.run,
      },
      [],
    );
    this.initSent = true;
  }

  private forward(
    batch: Float32Array,
    start: number,
    count: number,
    traces: Float32Array,
    background: Float32Array | undefined,
    calibration: CalibrationSource,
  ): void {
    const port = this.port;
    if (!port || !this.o.discover) return;
    const session = this.o.session;
    if (!this.initSent) {
      if (start + count < this.o.startFrame) return;
      this.sendInit(port, calibration);
      this.feed?.noise?.(start, calibration.noiseSigma());
      this.lastNoise = start;
    }
    const buf = this.pool.acquire(count);
    if (!buf) return;
    if (this.resumed) {
      this.resumed = false;
      this.slowFrame = Math.max(this.slowFrame, start);
    }
    buf.set(batch);
    const tr = traces.slice();
    const transfer: Transferable[] = [buf.buffer as ArrayBuffer, tr.buffer as ArrayBuffer];
    // A fresh copy from WASM each batch, so it can be transferred as is.
    if (background) transfer.push(background.buffer as ArrayBuffer);
    let noise: Float32Array | undefined;
    if (start - this.lastNoise >= this.o.noiseEvery) {
      noise = calibration.noiseSigma();
      transfer.push(noise.buffer as ArrayBuffer);
      this.lastNoise = start;
      this.feed?.noise?.(start, noise.slice());
    }
    const seedMoving = this.seedMean();
    if (seedMoving) transfer.push(seedMoving.buffer as ArrayBuffer);
    port.postMessage(
      {
        type: 'frames',
        session,
        start,
        count,
        version: this.solveVersion,
        cells: this.ids.length,
        frames: buf,
        traces: tr,
        ...(background ? { background } : {}),
        ...(noise ? { noise } : {}),
        ...(seedMoving ? { seedMoving } : {}),
        sentAt: performance.timeOrigin + performance.now(),
        ...(this.lateLibraries > 0 ? { lateLibraries: this.lateLibraries } : {}),
        ...(this.pins ? { pins: { ...this.pins } } : {}),
      },
      transfer,
    );
  }
}
