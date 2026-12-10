/**
 * The per-frame pipeline cut into three stages that can run in three workers,
 * so batch N+1's decode + preprocessing overlaps batch N's motion correction
 * and batch N-1's trace solve:
 *
 *   FrontStage (A)  read, calibration, motion warm-up front half, preprocess front half,
 *                   flat-field apply (the estimator itself runs in a worker of its own);
 *                   in Extract a `FrontHelper` reads and runs every other process batch
 *   MotionStage (B) the motion corrector (template, warm-up, per-batch registration)
 *   BackStage (C)   preprocess back half (background, noise), fast loop (traces, slow feed)
 *   SolveStage      Extract only: the fast loop, apart from C (C then runs the back half alone)
 *
 * Each piece of state lives in exactly one stage: the flicker reference in A,
 * the motion template in B, the background and noise map, the trace engine
 * and the library swaps in C. A and C hold separate `Preprocessor` objects,
 * which is safe because the front half only advances the flicker reference and
 * the back half everything else; C starts from A's calibrated state.
 *
 * Stages talk through `StageJob`s. Workers move them over `MessageChannel`s
 * (buffers transferred, a small credit-based pool per link); the stages
 * themselves are transport-free, so Node tests chain them directly.
 */
import {
  KeepRegion,
  MotionCorrector,
  Preprocessor,
  PreprocessWarmup,
  SessionAligner,
} from './cala-wasm.ts';
import type { CalibrationSource, FastLoop } from './fast-loop.ts';
import { type FlatFieldApplied, type FlatFieldMap, type FlatFieldSource } from './flat-field.ts';
import type { FlatFieldSink } from './flat-field-runner.ts';
import { newFramePixels, sessionBoundaries, type FramePixels } from './frame-source.ts';
import {
  boundariesInBatch,
  NO_SESSION_HOOKS,
  referenceSpan,
  SESSION_REFERENCE_FRAMES,
  sessionStart,
  type SessionHooks,
  type SessionStart,
  type SessionTransform,
} from './session-boundary.ts';
import {
  nextStep,
  type BatchPreviews,
  type FastLoopSetup,
  type FrameReader,
  type KeepChange,
  type LiveBatchInfo,
  type MotionBackend,
  type PipelineStepResult,
  type StageTimings,
} from './pipeline-types.ts';
import {
  makePlan,
  PipelineCursor,
  type PipelineOptions,
  type PipelinePlan,
  type PipelineStep,
} from './pipeline-plan.ts';
import { FLAT_APPLY_LAG } from './apply-barrier.ts';
import { GpuMotion } from './gpu-motion.ts';
import { median, MotionTrial, type MotionChoice } from './motion-choice.ts';
import {
  downsampleFrame,
  downsampleFrames,
  type FramePreviews,
  type FrameView,
  previewFactor,
  takeResidualPreview,
  type PreviewImage,
} from './preview.ts';
import { ImagingSampler } from './imaging-stats.ts';
import type { RunSpan } from './run-record.ts';
import type { FovProjector } from './fov-projection.ts';
import { paramsHandle, resolveRunParams } from './params-handle.ts';
import { binnedReader } from './spatial-binning.ts';
import { runParams, spatialBinningOf, type RunParams } from './run-params.ts';

const now = (): number => performance.now();

/** Numbers per frame returned by `Preprocessor.frontFrames`; the last two are the flicker offset and gain. */
const FRONT_RECORD_STRIDE = 6;

/** Calibration A hands to B and C when its calibration phase ends. */
export interface StageCalibration {
  /** FOV mask: B registers inside it. */
  fovMask: Uint8Array;
  /** `Preprocessor.state()` at frame 0: C rebuilds its own back half from it. */
  preState: Uint8Array;
}

/** One pipeline step on its way through the stages. */
export interface StageJob {
  step: PipelineStep;
  /** Frames of the step's phase in total (setup progress). */
  total: number;
  calib?: StageCalibration;
  /** Pooled buffer from A (motion-warm-up and process steps): preprocessed, sensor coordinates. */
  front?: Float32Array;
  flickerOffset?: Float32Array;
  flickerGain?: Float32Array;
  raw?: PreviewImage;
  preprocessed?: PreviewImage;
  /** The view to preview for every frame (set by A from its setting; absent: last frame only). */
  framePreview?: FrameView;
  /** Every frame's preview of `framePreview`, made by the stage that owns that view. */
  frames?: FramePreviews;
  /** Pooled buffer from B (process steps): registered frames. */
  corrected?: Float32Array;
  dy?: Float32Array;
  dx?: Float32Array;
  quality?: Float32Array;
  flags?: Uint32Array;
  /** Preview of the last registered frame, before the back half. */
  before?: PreviewImage;
  /** Wall time per stage so far (C completes it and reports it with the step result). */
  timings: StageTimings;
  /** Busy wall time of each stage (A, B, C) for this step, ms. */
  busyMs: number[];
  /** Where stage B ran motion correction (set on process steps). */
  motionBackend?: MotionBackend;
  /** The live source's counters after this batch (live runs only). */
  live?: LiveBatchInfo;
  /** A flat-field map that took effect at this batch (process steps; see `FrontStage`). */
  flatField?: FlatFieldApplied;
  /** This batch starts session `index` (1-based) of a Joint run, with the session fix on. */
  session?: { index: number; frame: number };
  /** Replay: the session's recorded re-registration transform (set by A on the session's first batch). */
  sessionReplay?: SessionTransform;
  /** The session warp B applied to this batch's frames (absent: identity). */
  sessionTransform?: SessionTransform;
  /** B's estimate on the session's first batch: `SessionAligner.beginSession`'s values. */
  sessionAlign?: number[];
  /** B: a within-session sample of the boundary correlation's null (`boundary-flags.ts`). */
  boundaryNull?: number;
}

/** Buffers a job carries, for `postMessage` (the pooled `front` / `corrected` included). */
export function jobTransferables(job: StageJob): ArrayBuffer[] {
  const arrays: (ArrayBufferView | undefined)[] = [
    job.front,
    job.corrected,
    job.flickerOffset,
    job.flickerGain,
    job.raw?.data,
    job.preprocessed?.data,
    job.dy,
    job.dx,
    job.quality,
    job.flags,
    job.before?.data,
    job.frames?.data,
    job.calib?.fovMask,
    job.calib?.preState,
  ];
  return arrays.filter((a) => a !== undefined).map((a) => a.buffer as ArrayBuffer);
}

/**
 * Extract: what Discover recorded about frames `[0, frameCount)`, so the stages
 * replay them instead of estimating (see `FrontStage` and `MotionStage`).
 */
export interface ReplayInput extends RunSpan {
  /** Frames to replay (the recorded ones, which may be fewer than the recording has). */
  frameCount: number;
  /**
   * The latest flat-field map of Discover: the whole recording is corrected with
   * it from frame 0 (no estimation in Extract). Absent: no flat field.
   */
  flatField?: FlatFieldMap;
}

/**
 * The flat field of one run. Discover: `sink` receives the raw batches (with
 * their shifts) for estimation; `initial` is a stored map in force from the
 * first processed frame (also the estimator's seed). Extract takes its map from
 * `ReplayInput.flatField` instead.
 */
export interface FlatFieldRun {
  sink?: FlatFieldSink;
  initial?: FlatFieldMap;
  /** Tags the estimator run (echoed by its answers). */
  session?: number;
  /**
   * The frame-indexed schedule (`RunCells.repeatable`): every batch goes to the estimator, and each
   * map takes effect at a frame fixed by the batch that made it (`FLAT_APPLY_LAG`), not when it
   * arrives.
   */
  repeatable?: boolean;
}

/** The frame-indexed schedule's batch on its way through the estimator (`FrontStage.flatLedger`). */
interface FlatLedgerEntry {
  end: number;
  /** Pushed, with the newest map's seq after it; or never fed (no sink, a rotated session). */
  done: boolean;
  seq: number;
}

/** A batch whose raw frames wait for the shifts stage B is still finding. */
interface PendingRaw {
  raw: FramePixels;
  count: number;
}

/** Raw batches held for the estimator at most (the pipeline has ~4 batches in flight). */
const MAX_PENDING_RAW = 8;

/** What a stage needs to know about the recording and the plan. */
export interface StageSetup {
  width: number;
  height: number;
  plan: PipelinePlan;
  /** The run's resolved params (`ResolvedParams.toJson`): every stage's engine objects are built from them. */
  params: string;
  /** Extract: motion shifts come with the jobs and are applied, not estimated. */
  replay?: boolean;
  /** First frames of sessions 1.. of a multi-session recording (absent or empty for one). */
  boundaries?: number[];
  /**
   * A repeatable run (`RunCells.repeatable`): motion correction never times WebGPU against the
   * CPU (`motion-choice.ts`), since the two differ by float round-off.
   */
  repeatable?: boolean;
}

/** Stage A: read, calibrate, and run the preprocessing front half. */
export class FrontStage {
  readonly plan: PipelinePlan;
  /** The run's resolved params: resolved here once, at the start (Discover), or Discover's (Extract). */
  readonly params: RunParams;
  /** What the fast loop in stage C is built from. */
  readonly fastSetup: FastLoopSetup;
  private readonly cursor: PipelineCursor;
  /** First frames of sessions 1.. of a multi-session recording (empty for one). */
  private readonly boundaries: number[];
  /** Called at each session boundary (see `session-boundary.ts`); does nothing by default. */
  sessionHooks: SessionHooks = NO_SESSION_HOOKS;
  private readonly width: number;
  private readonly height: number;
  private readonly px: number;
  private readonly factor: number;
  private warmup: PreprocessWarmup | null = null;
  private pre: Preprocessor | null = null;
  /** Feeds the motion warm-up so the flicker reference of `pre` starts at frame 0. */
  private warmupPre: Preprocessor | null = null;
  private raw: FramePixels;
  /** Flat field: off, or a stored map and/or an estimator sink (see `FlatFieldRun`). */
  private readonly flatOn: boolean;
  private readonly flatSink: FlatFieldSink | undefined;
  private readonly flatInitial: FlatFieldMap | null;
  /** Raw batches by start, held (copied) until stage B's shifts for them arrive. */
  private readonly pendingRaw = new Map<number, PendingRaw>();
  /** The newest map from the estimator, applied at the next batch boundary. */
  private offered: { seq: number; map: FlatFieldMap } | null = null;
  /** A map in force from the first processed frame, reported with that batch. */
  private initialEvent: FlatFieldApplied | null = null;
  private flatApplied = false;
  /** A repeatable run (`FlatFieldRun.repeatable`): maps follow `FLAT_APPLY_LAG`. */
  private readonly flatRepeatable: boolean;
  /** Repeatable: batches fed or to be fed, by start, until the schedule has passed them. */
  private readonly flatLedger = new Map<number, FlatLedgerEntry>();
  /** Repeatable: maps by seq, not yet in force; the seq in force (0: none from the estimator). */
  private readonly flatMaps = new Map<number, FlatFieldMap>();
  private flatSeq = 0;
  private flatDueSeq = 0;
  private flatWaiter: (() => void) | null = null;
  /** Repeatable: the estimator failed; maps apply as they arrive from then on. */
  private flatLost = false;
  /** The run is stopped or cut short (`truncate`): a wait for the estimator goes on, unrecorded. */
  private flatReleased = false;
  /** The first frame of the batch the next `flatSchedule` call is for (where a failure is recorded). */
  private flatAt = 0;
  /**
   * Repeatable: the first frame of the batch where the flat-field schedule was lost (null: kept).
   * The run is not repeatable from there; the frame worker reports it once (`repeatable-lost`).
   */
  flatLostAt: number | null = null;
  /** Repeatable: batches that waited for the estimator, and the wait, ms. */
  flatWaits = 0;
  flatWaitMs = 0;

  /**
   * `acquireFront` hands out a buffer of `plan.batchSize * width * height`
   * floats (waiting while stage B holds all of them: the backpressure).
   */
  /** The recording, binned by the run's `input.spatial_binning` (`binnedReader`). */
  private readonly reader: FrameReader;

  constructor(
    /** The recording as saved; params resolve against its size, every stage reads it binned. */
    rawReader: FrameReader,
    options: PipelineOptions,
    private readonly acquireFront: () => Promise<Float32Array>,
    /** Extract: replay the recorded flicker and motion over the first `replay.frameCount` frames. */
    private readonly replay?: ReplayInput,
    /** Discover: the sensor flat field (estimator sink, stored map). Extract uses `replay.flatField`. */
    private readonly flat?: FlatFieldRun,
  ) {
    this.params = runParams(
      options.resolvedParams ?? resolveRunParams(options.paramsLayer ?? {}, rawReader.info),
    );
    const reader = binnedReader(rawReader, spatialBinningOf(this.params.params));
    this.reader = reader;
    const { width, height, frameCount: recorded } = reader.info;
    const frameCount = replay ? replay.frameCount : recorded;
    if (replay && (replay.frameCount < 1 || replay.frameCount > recorded))
      throw new RangeError(
        `The replay (Extract) covers ${replay.frameCount} frames of a recording of ${recorded}.`,
      );
    for (const k of ['dy', 'dx', 'flags', 'flickerOffset', 'flickerGain'] as const)
      if (replay && replay[k].length < replay.frameCount)
        throw new RangeError(`Replay: the recorded ${k} has fewer values than frames.`);
    this.flatOn = options.flatField !== false && this.params.engine.flat_field.enabled;
    this.flatSink = this.flatOn && !replay ? flat?.sink : undefined;
    this.flatInitial = this.flatOn ? ((replay ? replay.flatField : flat?.initial) ?? null) : null;
    this.flatRepeatable = this.flatSink !== undefined && flat?.repeatable === true;
    this.boundaries = sessionBoundaries(reader.info);
    this.plan = makePlan(frameCount, this.params, options, this.boundaries);
    this.cursor = new PipelineCursor(this.plan);
    this.width = width;
    this.height = height;
    this.px = width * height;
    this.factor = previewFactor(width, height, this.plan.previewMaxSide);
    this.warmup = new PreprocessWarmup(width, height, paramsHandle(this.params.json));
    this.fastSetup = {
      width,
      height,
      batchSize: this.plan.batchSize,
      params: this.params.json,
      bitDepth: reader.info.bitDepth,
    };
    this.raw = newFramePixels(reader.info, 0);
  }

  /**
   * Preview this view of every frame of the batches from now on (null: the
   * last frame only). Display only: nothing else depends on it.
   */
  framePreview: FrameView | null = null;

  /** End the recording here: `next()` returns `null` from now on (Discover finished early). */
  truncate(): void {
    this.cursor.truncate();
    this.flatReleased = true;
    this.wakeFlat();
  }

  /**
   * The flat-field estimator failed (an error or a crash): a frame-indexed run loses its flat-field
   * schedule here, recorded (`flatLostAt`), and a batch waiting for the estimator goes on.
   */
  flatFailed(): void {
    if (!this.flatRepeatable || this.flatLost || this.flatReleased) return;
    this.loseFlatSchedule(this.flatAt);
    this.wakeFlat();
  }

  get setup(): StageSetup {
    return {
      width: this.width,
      height: this.height,
      plan: this.plan,
      params: this.params.json,
      ...(this.replay ? { replay: true } : {}),
      ...(this.boundaries.length > 0 ? { boundaries: this.boundaries } : {}),
    };
  }

  /**
   * Extract: a second front worker that takes every other process batch (null: stage A runs them
   * all). Set before the first step.
   */
  frontHelper: FrontHelper | null = null;
  /** Extract: the front half of stage A's own process batches (made when calibration ends). */
  private replayFront: FrontReplay | null = null;
  /** Extract: process batches handed out so far (the front helper takes the odd ones). */
  private replayBatches = 0;

  /** The next job, or `null` once every frame has been through. */
  async next(): Promise<StageJob | null> {
    const staged = await this.nextStaged();
    return staged ? staged.finish : null;
  }

  /**
   * The next job, or `null` once every frame has been through. Jobs finish in the order they are
   * handed out only if the caller awaits them in that order: a front helper's batch finishes when
   * the helper answers, and stage A goes on with the next step meanwhile.
   */
  async nextStaged(): Promise<StagedJob | null> {
    const s = await nextStep(this.cursor, this.reader);
    if (!s) return null;
    if (s.phase === 'process' && this.replay) return this.replayStep(s);
    return { finish: Promise.resolve(await this.step(s)) };
  }

  /** A calibration or motion warm-up step, or a Discover process step. */
  private async step(s: PipelineStep): Promise<StageJob> {
    const t0 = now();
    const raw = await this.readRaw(s.start, s.count);
    const t1 = now();
    const timings: StageTimings = {
      readMs: t1 - t0,
      preprocessMs: 0,
      motionMs: 0,
      otherMs: 0,
      traceMs: 0,
    };
    if (s.phase === 'calibrate') {
      const w = this.warmup!;
      if (raw instanceof Float32Array) w.pushFramesF32(raw, s.count);
      else if (raw instanceof Uint16Array) w.pushFrames16(raw, s.count);
      else w.pushFrames(raw, s.count);
      let calib: StageCalibration | undefined;
      if (s.last) calib = this.finishCalibration();
      const t2 = now();
      timings.preprocessMs = t2 - t1;
      return {
        step: s,
        total: this.plan.calibrationFrames,
        ...(calib ? { calib } : {}),
        timings,
        busyMs: [t2 - t0, 0, 0],
      };
    }

    // Waiting for a free buffer is backpressure, not work: it is not timed.
    const front = await this.acquireFront();
    const t1b = now();
    const frontView = front.subarray(0, s.count * this.px);
    if (s.phase === 'motion-warmup') {
      // A live stream bounded on a calibration step boundary: calibrate on the frames pushed.
      const calib = s.closes === 'calibrate' ? this.finishCalibration() : undefined;
      this.runFront(this.warmupPre ?? this.pre!, raw, s.count, frontView);
      if (s.last) this.freeWarmupPre();
      const t2 = now();
      timings.preprocessMs = t2 - t1b;
      return {
        step: s,
        total: this.plan.motionWarmupFrames,
        front,
        ...(calib ? { calib } : {}),
        timings,
        busyMs: [t2 - t0 - (t1b - t1), 0, 0],
      };
    }

    if (s.closes === 'motion-warmup') this.freeWarmupPre();
    const bs = boundariesInBatch(this.plan.boundaries, s.start, s.count);
    for (const b of bs) this.sessionHooks.onSessionBoundary(b.index, b.frame);
    // The plan starts every session with a batch (see `PipelinePlan.boundaries`).
    const session = this.plan.sessionFix ? bs.find((b) => b.frame === s.start) : undefined;
    // Discover re-seats the flicker reference on the new session (Extract replays the recorded flicker).
    if (session) this.pre!.beginSessionFront();
    // A new flat-field map takes effect here, between batches, never mid-batch.
    if (this.flatRepeatable) await this.flatSchedule(s.start);
    const flatField = this.takeFlatField(s.start);
    const frontRec = this.runFront(this.pre!, raw, s.count, frontView);
    const t2 = now();
    const last = s.count - 1;
    const flickerOffset = new Float32Array(s.count);
    const flickerGain = new Float32Array(s.count);
    for (let i = 0; i < s.count; i++) {
      flickerOffset[i] = frontRec[i * FRONT_RECORD_STRIDE + 4];
      flickerGain[i] = frontRec[i * FRONT_RECORD_STRIDE + 5];
    }
    // The estimator needs the raw frames with the shifts stage B will find: keep one copy
    // (a memcpy) until they come back, unless the estimator has fallen behind. A repeatable run
    // feeds every batch (the pipeline's buffers bound how many wait here).
    if (this.flatRepeatable && !this.flatLost) {
      this.flatLedger.set(s.start, { end: s.start + s.count, done: false, seq: 0 });
      this.pendingRaw.set(s.start, { raw: raw.slice(0, s.count * this.px), count: s.count });
    } else if (this.flatSink && this.flatSink.ready()) {
      if (this.pendingRaw.size >= MAX_PENDING_RAW) {
        const oldest = this.pendingRaw.keys().next().value;
        if (oldest !== undefined) this.pendingRaw.delete(oldest);
      }
      this.pendingRaw.set(s.start, { raw: raw.slice(0, s.count * this.px), count: s.count });
    }
    const rawPreview = downsampleFrame(raw, last, this.width, this.height, this.factor);
    const preprocessed = downsampleFrame(frontView, last, this.width, this.height, this.factor);
    const view = this.framePreview;
    const frames =
      view === 'raw' || view === 'preprocessed'
        ? downsampleFrames(
            view === 'raw' ? raw : frontView,
            s.count,
            this.width,
            this.height,
            this.factor,
            view,
            s.start,
          )
        : undefined;
    const t3 = now();
    timings.preprocessMs = t2 - t1b;
    timings.otherMs = t3 - t2;
    const live = this.reader.liveInfo?.();
    return {
      step: s,
      total: this.plan.frameCount,
      front,
      flickerOffset,
      flickerGain,
      raw: rawPreview,
      preprocessed,
      ...(view ? { framePreview: view } : {}),
      ...(frames ? { frames } : {}),
      timings,
      busyMs: [t3 - t0 - (t1b - t1), 0, 0],
      ...(live ? { live } : {}),
      ...(flatField ? { flatField } : {}),
      ...(session ? { session } : {}),
    };
  }

  /**
   * An Extract process batch. The bookkeeping (session boundaries, the flat-field event, the
   * recorded shifts) is done here in batch order; the frames are read and run through the front
   * half by stage A itself or, every other batch when there is a front helper, by the helper,
   * whose job finishes when it answers. Extract makes no previews (display work only).
   */
  private async replayStep(s: PipelineStep): Promise<StagedJob> {
    // Waiting for a free buffer is backpressure, not work: it is not timed.
    const front = await this.acquireFront();
    const t0 = now();
    if (s.closes === 'motion-warmup') this.freeWarmupPre();
    const rp = this.replay!;
    const bs = boundariesInBatch(this.plan.boundaries, s.start, s.count);
    for (const b of bs) this.sessionHooks.onSessionBoundary(b.index, b.frame);
    // The plan starts every session with a batch (see `PipelinePlan.boundaries`).
    const session = this.plan.sessionFix ? bs.find((b) => b.frame === s.start) : undefined;
    const sessionReplay = session ? rp.sessionTransforms?.[session.index] : undefined;
    const flatField = this.takeFlatField(s.start);
    const end = s.start + s.count;
    // The recorded shifts travel with the job (copies: the job's buffers are transferred).
    const job = {
      step: s,
      total: this.plan.frameCount,
      dy: rp.dy.slice(s.start, end),
      dx: rp.dx.slice(s.start, end),
      flags: Uint32Array.from(rp.flags.subarray(s.start, end)),
      ...(flatField ? { flatField } : {}),
      ...(session ? { session } : {}),
      ...(sessionReplay ? { sessionReplay: [...sessionReplay] as SessionTransform } : {}),
    };
    const helper = this.replayBatches++ % 2 === 1 ? this.frontHelper : null;
    // With a front helper every job has a fifth busy entry, the helper's (after the solve worker's).
    const busy = (own: number, helperMs: number): number[] =>
      this.frontHelper ? [own, 0, 0, 0, helperMs] : [own, 0, 0];
    const timings = (r: FrontReplayBatch, otherMs: number): StageTimings => ({
      readMs: r.readMs,
      preprocessMs: r.preprocessMs,
      motionMs: 0,
      otherMs,
      traceMs: 0,
    });
    if (!helper) {
      const t1 = now();
      const r = await this.replayFront!.run(s.start, s.count, front);
      const t2 = now();
      const finished: StageJob = {
        ...job,
        front,
        flickerOffset: r.flickerOffset,
        flickerGain: r.flickerGain,
        timings: timings(r, t1 - t0),
        busyMs: busy(t2 - t0, 0),
      };
      return { finish: Promise.resolve(finished) };
    }
    const own = now() - t0;
    const finish = helper.run(s.start, s.count, front).then((r): StageJob => ({
      ...job,
      front: r.front,
      flickerOffset: r.flickerOffset,
      flickerGain: r.flickerGain,
      timings: timings(r, own),
      busyMs: busy(own, r.busyMs),
    }));
    return { finish };
  }

  /**
   * Stage B found the rigid shifts of the batch that starts at `start`: hand
   * the batch's raw frames and the shifts to the estimator. Dropped (never
   * waited for) when the estimator's queue is full. `session`: the session
   * warp B applied first; its translation is part of each frame's shift
   * (the estimator maps raw frames to tissue by shifts), and a session with
   * a rotation is not fed to the estimator at all (the sensor map from the
   * frames before stays in force).
   */
  onShifts(start: number, dy: Float32Array, dx: Float32Array, session?: SessionTransform): void {
    const pending = this.pendingRaw.get(start);
    if (!pending) return;
    this.pendingRaw.delete(start);
    const sink = this.flatSink;
    const entry = this.flatLedger.get(start);
    // A repeatable run's batch never goes unfed for want of room (only for a rotated session).
    if (!sink || (!entry && !sink.ready()) || (session && session[0] !== 0)) {
      if (entry) this.flatPushed(start, -1);
      return;
    }
    if (session) {
      dy = dy.map((v) => v + session[1]);
      dx = dx.map((v) => v + session[2]);
    }
    sink.push({
      session: this.flat?.session ?? 0,
      start,
      count: pending.count,
      raw: pending.raw,
      dy,
      dx,
    });
  }

  /**
   * The estimator produced a map: applied at the next batch boundary (the newest wins), or in a
   * repeatable run kept until its frame (`flatSchedule`).
   */
  offerFlatField(seq: number, map: FlatFieldMap): void {
    if (!this.flatOn || this.replay || !this.pre) return;
    if (this.flatRepeatable && !this.flatLost) this.flatMaps.set(seq, map);
    else this.offered = { seq, map };
  }

  /** The estimator took the batch that starts at `start` (`seq`: its newest map then). */
  onFlatPushed(start: number, seq: number): void {
    this.flatPushed(start, seq);
  }

  /** Batch `start` is through the estimator with `seq` its newest map (-1: never fed). */
  private flatPushed(start: number, seq: number): void {
    const e = this.flatLedger.get(start);
    if (!e) return;
    e.done = true;
    e.seq = Math.max(0, seq);
    this.wakeFlat();
  }

  private wakeFlat(): void {
    const w = this.flatWaiter;
    this.flatWaiter = null;
    w?.();
  }

  /**
   * The frame-indexed schedule, before the batch that starts at `start`: the map in force is the
   * newest made by a batch that ended at least `FLAT_APPLY_LAG` frames before it. Waits until every
   * such batch is through the estimator, with no timeout; an estimator that fails ends the schedule
   * (`flatFailed`: maps apply as they arrive from then on), and a stop ends the wait.
   */
  private async flatSchedule(start: number): Promise<void> {
    this.flatAt = start;
    if (this.flatLost || this.flatReleased) return;
    const upTo = start - FLAT_APPLY_LAG;
    const late = () => [...this.flatLedger.values()].some((e) => e.end <= upTo && !e.done);
    if (late()) {
      const t0 = now();
      this.flatWaits++;
      while (late() && !this.flatLost && !this.flatReleased)
        await new Promise<void>((resolve) => {
          this.flatWaiter = resolve;
        });
      this.flatWaitMs += now() - t0;
      if (this.flatLost || this.flatReleased) return;
    }
    for (const [k, e] of this.flatLedger)
      if (e.end <= upTo) {
        this.flatDueSeq = Math.max(this.flatDueSeq, e.seq);
        this.flatLedger.delete(k);
      }
    if (this.flatDueSeq > this.flatSeq) {
      const map = this.flatMaps.get(this.flatDueSeq);
      if (!map) throw new Error(`flat field: map ${this.flatDueSeq} is due but never came`);
      this.flatSeq = this.flatDueSeq;
      this.offered = { seq: this.flatSeq, map };
      for (const k of [...this.flatMaps.keys()]) if (k <= this.flatSeq) this.flatMaps.delete(k);
    }
  }

  /** The estimator failed: maps from now on apply as they arrive (the newest kept). */
  private loseFlatSchedule(start: number): void {
    this.flatLost = true;
    this.flatLostAt = start;
    const newest = Math.max(0, ...this.flatMaps.keys());
    if (newest > this.flatSeq) this.offered = { seq: newest, map: this.flatMaps.get(newest)! };
    this.flatMaps.clear();
    this.flatLedger.clear();
    console.warn('cala flat field: the estimator failed; maps apply as they arrive');
  }

  private takeFlatField(start: number): FlatFieldApplied | undefined {
    const initial = this.initialEvent;
    if (initial) {
      this.initialEvent = null;
      return { ...initial, frame: start };
    }
    const o = this.offered;
    if (!o) return undefined;
    this.offered = null;
    this.setFlatField(this.pre!, o.map);
    const first = !this.flatApplied;
    this.flatApplied = true;
    return { frame: start, seq: o.seq, source: 'estimate', first };
  }

  private setFlatField(pre: Preprocessor, map: FlatFieldMap): void {
    pre.setFlatField(map.gain, map.offset.length > 0 ? map.offset : undefined, map.dark);
  }

  dispose(): void {
    this.flatSink?.stop();
    this.pendingRaw.clear();
    this.offered = null;
    // A batch waiting for the estimator goes on (and finds nothing late).
    this.flatLedger.clear();
    this.flatMaps.clear();
    const w = this.flatWaiter;
    this.flatWaiter = null;
    w?.();
    this.warmup?.free();
    this.pre?.free();
    this.warmupPre?.free();
    this.warmup = this.pre = this.warmupPre = null;
  }

  /** The motion warm-up is over: its front-half preprocessor is not used again. */
  private freeWarmupPre(): void {
    this.warmupPre?.free();
    this.warmupPre = null;
  }

  private finishCalibration(): StageCalibration {
    const pre = this.warmup!.finish();
    this.warmupPre = this.warmup!.finish();
    this.warmup!.free();
    this.warmup = null;
    this.pre = pre;
    // A stored (or, in Extract, the final) map is in force from the first processed frame:
    // on the motion warm-up's front half too, so the template is built from corrected frames.
    const initial = this.flatInitial;
    if (initial) {
      this.setFlatField(pre, initial);
      this.setFlatField(this.warmupPre, initial);
      this.flatApplied = true;
      const source: FlatFieldSource = this.replay ? 'replay' : 'cache';
      this.initialEvent = { frame: 0, seq: 0, source, first: true };
    }
    const rp = this.replay;
    if (rp) {
      this.replayFront = new FrontReplay(this.reader, pre, rp);
      this.frontHelper?.init({
        preState: pre.state(),
        ...(initial ? { flatField: initial } : {}),
        params: this.params.json,
        flickerOffset: rp.flickerOffset.slice(0, this.plan.frameCount),
        flickerGain: rp.flickerGain.slice(0, this.plan.frameCount),
      });
    }
    this.flatSink?.start({
      session: this.flat?.session ?? 0,
      width: this.width,
      height: this.height,
      fovMask: pre.fovMask(),
      params: this.params.json,
      ...(this.flat?.initial ? { seed: this.flat.initial } : {}),
    });
    return { fovMask: pre.fovMask(), preState: pre.state() };
  }

  private runFront(
    pre: Preprocessor,
    raw: FramePixels,
    count: number,
    out: Float32Array,
  ): Float64Array {
    if (raw instanceof Float32Array) return pre.frontFramesF32(raw, count, out);
    if (raw instanceof Uint16Array) return pre.frontFrames16(raw, count, out);
    return pre.frontFrames(raw, count, out);
  }

  private async readRaw(start: number, count: number): Promise<FramePixels> {
    const n = count * this.px;
    if (this.raw.length < n) this.raw = newFramePixels(this.reader.info, n);
    return this.reader.readFrames(start, count, this.raw.subarray(0, n));
  }
}

/**
 * The preprocessing front half of `count` raw frames with the flicker
 * recorded for frames `start..` in `rec` (`Preprocessor.frontFramesReplay`:
 * no estimate, no state): a replay's stage A, and look-back's.
 */
export function frontReplay(
  pre: Preprocessor,
  raw: FramePixels,
  count: number,
  out: Float32Array,
  rec: Pick<RunSpan, 'flickerOffset' | 'flickerGain'>,
  start: number,
): Float64Array {
  const offset = rec.flickerOffset.subarray(start, start + count);
  const gain = rec.flickerGain.subarray(start, start + count);
  if (raw instanceof Float32Array) return pre.frontFramesReplayF32(raw, count, offset, gain, out);
  if (raw instanceof Uint16Array) return pre.frontFramesReplay16(raw, count, offset, gain, out);
  return pre.frontFramesReplay(raw, count, offset, gain, out);
}

/** One Extract batch through `FrontReplay.run`: its flicker record and where the time went, ms. */
export interface FrontReplayBatch {
  flickerOffset: Float32Array;
  flickerGain: Float32Array;
  /** Reading and decoding the raw frames (waiting on the file included). */
  readMs: number;
  /** The front half. */
  preprocessMs: number;
}

/**
 * Extract's front half of one batch: read the frames (binned as the run's), then the front half
 * with the recorded flicker (`frontReplay`). Nothing carries from one batch to the next, so any
 * batch, in any order, on any instance whose preprocessor has the same calibrated state and flat
 * field, gives the same values bit for bit: what lets two front workers share an Extract.
 * Does not own `pre`.
 */
export class FrontReplay {
  private raw: FramePixels;
  private readonly px: number;

  constructor(
    /** The recording, binned as the run's (`binnedReader`). */
    private readonly reader: FrameReader,
    private readonly pre: Preprocessor,
    private readonly rec: Pick<RunSpan, 'flickerOffset' | 'flickerGain'>,
  ) {
    const { width, height } = reader.info;
    this.px = width * height;
    this.raw = newFramePixels(reader.info, 0);
  }

  /** Frames `[start, start + count)` into the first `count` frames of `out`. */
  async run(start: number, count: number, out: Float32Array): Promise<FrontReplayBatch> {
    const t0 = now();
    const n = count * this.px;
    if (this.raw.length < n) this.raw = newFramePixels(this.reader.info, n);
    const raw = await this.reader.readFrames(start, count, this.raw.subarray(0, n));
    const t1 = now();
    const rec = frontReplay(this.pre, raw, count, out.subarray(0, n), this.rec, start);
    const flickerOffset = new Float32Array(count);
    const flickerGain = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      flickerOffset[i] = rec[i * FRONT_RECORD_STRIDE + 4];
      flickerGain[i] = rec[i * FRONT_RECORD_STRIDE + 5];
    }
    return { flickerOffset, flickerGain, readMs: t1 - t0, preprocessMs: now() - t1 };
  }
}

/**
 * What a second front worker builds its `FrontReplay` from (`FrontHelper.init`): the calibrated
 * front half of this Extract, its flat field and recorded flicker, and the run's params (binning).
 */
export interface FrontHelperInit {
  /** `Preprocessor.state()` of stage A's preprocessor after calibration (the flat field not included). */
  preState: Uint8Array;
  /** The flat field stage A's preprocessor applies (absent: none). */
  flatField?: FlatFieldMap;
  /** The run's resolved params (`StageSetup.params`). */
  params: string;
  flickerOffset: Float32Array;
  flickerGain: Float32Array;
}

/** `FrontReplayBatch` from a second front worker, with the frames it filled and its busy time. */
export interface FrontHelperBatch extends FrontReplayBatch {
  /** The `out` buffer `run` was given, filled. */
  front: Float32Array;
  /** Busy time of the second front worker on this batch, ms. */
  busyMs: number;
}

/**
 * Extract: a second front worker that takes every other process batch of stage A
 * (`FrontStage.frontHelper`; `workers/front-helper-worker.ts`). Stage A keeps the cursor, the
 * per-batch bookkeeping and the order of the jobs; the helper only reads and runs the front half.
 */
export interface FrontHelper {
  /** Calibration has ended: what the helper builds its front half from. Called once, before `run`. */
  init(init: FrontHelperInit): void;
  /** `FrontReplay.run` of frames `[start, start + count)` into `out` (handed over, and returned filled). */
  run(start: number, count: number, out: Float32Array): Promise<FrontHelperBatch>;
}

/**
 * `FrontHelper.init` on the helper's side: the `FrontReplay` of `rawReader` (binned by the run's
 * params) over a preprocessor restored from `init`, which the caller owns and frees.
 */
export function restoreFrontReplay(
  rawReader: FrameReader,
  init: FrontHelperInit,
): { replay: FrontReplay; pre: Preprocessor } {
  const reader = binnedReader(rawReader, spatialBinningOf(runParams(init.params).params));
  const pre = Preprocessor.fromState(init.preState);
  const map = init.flatField;
  if (map) pre.setFlatField(map.gain, map.offset.length > 0 ? map.offset : undefined, map.dark);
  return { replay: new FrontReplay(reader, pre, init), pre };
}

/**
 * Motion records (`MotionCorrector.applyF32`) of `count` frames from their
 * recorded rigid shifts and flags: what a replay's stage B, and look-back,
 * warp by. Rigid only (a corrector with a residual field cannot replay).
 */
export function rigidRecords(
  motion: Pick<MotionCorrector, 'recordLen'>,
  dy: ArrayLike<number>,
  dx: ArrayLike<number>,
  flags: ArrayLike<number>,
  count: number,
): Float32Array {
  const len = motion.recordLen;
  if (len !== 4) throw new Error('The replay (Extract) uses rigid shifts only.');
  const records = new Float32Array(count * len);
  for (let i = 0; i < count; i++) {
    records[i * len] = dy[i];
    records[i * len + 1] = dx[i];
    records[i * len + 3] = flags[i];
  }
  return records;
}

/** What `MotionStage.handleStaged` returns: the stage is free again, the job completes later. */
export interface StagedJob {
  /** Resolves with the finished job (corrected frames filled in). */
  finish: Promise<StageJob>;
}

/** Stage B: the motion corrector. */
export class MotionStage {
  private motion: MotionCorrector | null = null;
  private records: Float32Array | null = null;
  private readonly px: number;
  private readonly factor: number;
  private gpu: GpuMotion | null = null;
  private gpuReady = false;
  private gpuFailed = false;
  private filtered: Float32Array | null = null;
  /** Session re-registration (Joint runs with boundaries and the session fix on). */
  private aligner: SessionAligner | null = null;
  private fovMask: Uint8Array | null = null;
  private readonly gpuMotion: boolean;
  /** Choosing: the shared choice, and this run's trial while it lasts. */
  private readonly choice: MotionChoice | null;
  private trial: MotionTrial | null = null;
  /** The CPU timed faster than the GPU (this run's trial or an earlier one). */
  private cpuFaster = false;

  /**
   * `acquireOut` hands out a buffer of `batchSize * width * height` floats (waits while C holds them all).
   * `gpuMotion`: use WebGPU for the prefilter and warp when available (falls back to WASM). A
   * `MotionChoice`: WebGPU unless the CPU timed faster (`motion-choice.ts`); a Discover run with no
   * choice yet for this frame size times both and records it there. A repeatable run ignores the
   * choice and runs on WebGPU.
   */
  constructor(
    private readonly setup: StageSetup,
    private readonly acquireOut: () => Promise<Float32Array>,
    gpuMotion: boolean | MotionChoice = false,
  ) {
    this.px = setup.width * setup.height;
    this.factor = previewFactor(setup.width, setup.height, setup.plan.previewMaxSide);
    if (typeof gpuMotion === 'boolean' || setup.repeatable) {
      this.gpuMotion = gpuMotion !== false;
      this.choice = null;
      return;
    }
    this.choice = gpuMotion;
    if (gpuMotion.px !== this.px) {
      gpuMotion.decided = null;
      gpuMotion.px = this.px;
    }
    this.cpuFaster = gpuMotion.decided === 'cpu';
    this.gpuMotion = !this.cpuFaster;
    if (gpuMotion.decided === null && !setup.replay) this.trial = new MotionTrial(gpuMotion.trial);
  }

  /** True when the process steps run on the GPU (after the first one has started). */
  get usingGpu(): boolean {
    return this.gpuReady;
  }

  /** Where the process steps run (meaningful once the first one has started). */
  get motionBackend(): MotionBackend {
    if (this.gpuReady) return 'webgpu';
    if (this.cpuFaster) return 'wasm-faster';
    if (!this.gpuMotion) return 'wasm-off';
    return this.gpuFailed ? 'wasm-failed' : 'wasm-unavailable';
  }

  /** Run the job's motion step to completion (in place on the job). The `front` buffer is free afterwards. */
  async handle(job: StageJob): Promise<StageJob> {
    const staged = await this.handleStaged(job);
    return staged.finish;
  }

  /**
   * Run the step up to the point where the next job may start: on the GPU
   * path that is after the shifts are estimated and the warp is queued (the
   * `front` buffer is free then); the warp readback finishes in `finish`.
   * On the CPU path `finish` is already resolved.
   */
  async handleStaged(job: StageJob): Promise<StagedJob> {
    if (job.calib) await this.initMotion(job.calib.fovMask);
    const s = job.step;
    if (s.phase === 'calibrate') return { finish: Promise.resolve(job) };
    const motion = this.motion;
    if (!motion) throw new Error('The motion stage was not calibrated.');
    const n = s.count * this.px;
    const front = job.front!.subarray(0, n);
    // A live stream bounded on a warm-up batch boundary: the template is built from the frames
    // pushed, before the first processed batch.
    if (s.closes === 'motion-warmup') motion.warmupFinish();
    if (s.phase === 'motion-warmup') {
      const t0 = now();
      if (s.start === 0) motion.warmupBegin();
      motion.warmupPushF32(front);
      if (s.last) motion.warmupFinish();
      const dt = now() - t0;
      job.timings.motionMs = dt;
      job.busyMs[1] = dt;
      return { finish: Promise.resolve(job) };
    }
    if (this.gpu && !this.gpuReady && motion.recordLen === 4) {
      try {
        this.gpuReady = await this.gpu.setup(motion.prefilterParams());
      } catch (err) {
        this.gpuFail(err);
      }
    }
    // The trial's CPU batches still read `webgpu`: the run is on the GPU until the choice.
    const turn = this.gpu && this.gpuReady ? this.trialTurn() : null;
    job.motionBackend = this.motionBackend;
    this.sessionWarp(job, front);
    if (this.setup.replay) return this.replayShifts(job, motion, front);
    if (turn?.on === 'cpu') {
      const done = await this.processCpu(job, motion, front);
      this.trial?.record('cpu', done.busyMs[1] / s.count);
      return { finish: Promise.resolve(done) };
    }
    if (this.gpu && this.gpuReady) {
      const staged = await this.processGpu(job, motion, front);
      if (!turn?.timed) return staged;
      const trial = this.trial;
      return {
        finish: staged.finish.then((done) => {
          if (done.motionBackend === 'webgpu') trial?.record('gpu', done.busyMs[1] / s.count);
          return done;
        }),
      };
    }
    return { finish: Promise.resolve(await this.processCpu(job, motion, front)) };
  }

  /**
   * Choosing on the GPU: where this batch runs in the trial (null: no trial,
   * the GPU). After the last trial batch, the choice is made and recorded:
   * the CPU leaves the GPU for good.
   */
  private trialTurn(): { on: 'gpu' | 'cpu'; timed: boolean } | null {
    const trial = this.trial;
    if (!trial) return null;
    const turn = trial.next();
    if (turn) return turn;
    this.trial = null;
    const pick = trial.pick();
    if (this.choice) {
      this.choice.decided = pick;
      this.choice.gpuMs = median(trial.gpuMs);
      this.choice.cpuMs = median(trial.cpuMs);
      this.choice.onDecide?.(this.choice);
    }
    if (pick === 'cpu') {
      this.cpuFaster = true;
      this.gpu?.destroy();
      this.gpu = null;
      this.gpuReady = false;
    }
    console.info(
      `Motion correction: ${pick === 'cpu' ? 'the CPU' : 'WebGPU'} (ms a frame, GPU ${trial.gpuMs
        .map((v) => v.toFixed(1))
        .join(' ')}; CPU ${trial.cpuMs.map((v) => v.toFixed(1)).join(' ')}).`,
    );
    return null;
  }

  /**
   * Session re-registration, before the per-frame corrector: on a session's
   * first batch, estimate its transform (Discover) or install the recorded one
   * (a replay; none recorded: identity), then warp every frame of the
   * session by it in place.
   */
  private sessionWarp(job: StageJob, front: Float32Array): void {
    const a = this.aligner;
    if (!a) return;
    if (job.session) {
      const t = job.sessionReplay;
      if (t) a.setTransform(t[0], t[1], t[2]);
      else if (this.setup.replay) a.setTransform(0, 0, 0);
      else job.sessionAlign = Array.from(a.beginSession(front, this.fovMask!));
    }
    if (!a.isIdentity) {
      a.warpF32(front);
      const t = a.transform();
      job.sessionTransform = [t[0], t[1], t[2]];
    }
    // The boundary flags' null (an observer): this batch against the
    // session's last block of registered frames, as `beginSession` scores a
    // session's first batch.
    if (!this.setup.replay && !job.session && a.nullFrames >= SESSION_REFERENCE_FRAMES) {
      const v = a.nullSample(front.subarray(0, job.step.count * this.px), this.fovMask!);
      if (Number.isFinite(v)) job.boundaryNull = v;
    }
  }

  /**
   * Extract: warp the frames by the shifts Discover recorded (`job.dy`, `job.dx`,
   * `job.flags`), without estimating them. Same warp as Discover (the GPU one
   * when it ran there), so the registered frames are the same.
   */
  private async replayShifts(
    job: StageJob,
    motion: MotionCorrector,
    front: Float32Array,
  ): Promise<StagedJob> {
    const s = job.step;
    const n = s.count * this.px;
    if (!job.dy || !job.dx || !job.flags)
      throw new Error('The replay (Extract) uses rigid shifts only.');
    const records = rigidRecords(motion, job.dy, job.dx, job.flags, s.count);
    const corrected = await this.acquireOut();
    const t0 = now();
    const out = corrected.subarray(0, n);
    if (this.gpu && this.gpuReady) {
      try {
        // The frames, kept in `out` for a CPU redo: `front` is handed back before the readback.
        out.set(front);
        const { done } = await this.gpu.warpFrames(front, job.dy, job.dx, s.count, out);
        const t1 = now();
        const finish = done.then(
          () => {
            this.finishJob(job, corrected, records, t0, now());
            job.busyMs[1] = t1 - t0 + (now() - t1);
            this.stampBackend(job);
            return job;
          },
          (err: unknown) => this.redoOnCpu(err, job, motion, corrected, records, t0),
        );
        return { finish };
      } catch (err) {
        this.gpuFail(err);
        job.motionBackend = this.motionBackend;
      }
    }
    motion.applyF32(front, records, out);
    this.finishJob(job, corrected, records, t0, now());
    return { finish: Promise.resolve(job) };
  }

  private async processCpu(
    job: StageJob,
    motion: MotionCorrector,
    front: Float32Array,
    pooled?: Float32Array,
  ): Promise<StageJob> {
    const s = job.step;
    const n = s.count * this.px;
    const corrected = pooled ?? (await this.acquireOut());
    const t0 = now();
    const len = motion.recordLen;
    if (!this.records || this.records.length < s.count * len)
      this.records = new Float32Array(this.setup.plan.batchSize * len);
    const records = this.records.subarray(0, s.count * len);
    const out = corrected.subarray(0, n);
    motion.processF32(front, out, records);
    const t1 = now();
    this.finishJob(job, corrected, records, t0, t1);
    return job;
  }

  private async processGpu(
    job: StageJob,
    motion: MotionCorrector,
    front: Float32Array,
  ): Promise<StagedJob> {
    const gpu = this.gpu!;
    const s = job.step;
    const n = s.count * this.px;
    const len = motion.recordLen;
    const corrected = await this.acquireOut();
    const t0 = now();
    const geo = motion.prefilterParams();
    const fpx = geo[2] * geo[3];
    if (!this.filtered || this.filtered.length < s.count * fpx)
      this.filtered = new Float32Array(this.setup.plan.batchSize * fpx);
    const filtered = this.filtered.subarray(0, s.count * fpx);
    let slot;
    try {
      ({ slot } = await gpu.prefilter(front, s.count, filtered));
    } catch (err) {
      // A GPU error or a lost device before the corrector's state changed: CPU from here on.
      this.gpuFail(err);
      job.motionBackend = this.motionBackend;
      return { finish: this.processCpu(job, motion, front, corrected) };
    }
    const records = new Float32Array(s.count * len);
    motion.estimateF32Prefiltered(front, filtered, records);
    const dy = new Float32Array(s.count);
    const dx = new Float32Array(s.count);
    for (let i = 0; i < s.count; i++) {
      dy[i] = records[i * len];
      dx[i] = records[i * len + 1];
    }
    const out = corrected.subarray(0, n);
    // The frames, kept in `out` for a CPU redo: `front` is handed back before the readback.
    out.set(front);
    const warped = gpu.warp(slot, dy, dx, s.count, out);
    const t1 = now();
    const finish = warped.then(
      () => {
        const t2 = now();
        this.finishJob(job, corrected, records, t0, t2);
        job.busyMs[1] = t1 - t0 + (now() - t2);
        this.stampBackend(job);
        return job;
      },
      (err: unknown) => this.redoOnCpu(err, job, motion, corrected, records, t0),
    );
    return { finish };
  }

  /**
   * Leave the GPU for the rest of the run (idempotent): a setup error, a
   * failed batch or a lost device. The backend reads `wasm-failed` from here on.
   */
  private gpuFail(err: unknown): void {
    if (this.gpuFailed && !this.gpu) return;
    console.warn('WebGPU motion failed; continuing on the CPU (WASM).', err);
    this.gpu?.destroy();
    this.gpu = null;
    this.gpuReady = false;
    this.gpuFailed = true;
  }

  /** A batch finished on the GPU after another one failed is still part of a `wasm-failed` run. */
  private stampBackend(job: StageJob): void {
    if (this.gpuFailed) job.motionBackend = this.motionBackend;
  }

  /**
   * A batch whose GPU warp readback failed: warp it again on the CPU from
   * its records. Requires the batch's input frames in `corrected` (a failed
   * readback leaves them there). `apply` keeps no state, so this is safe
   * after later batches were estimated.
   */
  private redoOnCpu(
    err: unknown,
    job: StageJob,
    motion: MotionCorrector,
    corrected: Float32Array,
    records: Float32Array,
    t0: number,
  ): StageJob {
    this.gpuFail(err);
    job.motionBackend = this.motionBackend;
    const out = corrected.subarray(0, job.step.count * this.px);
    motion.applyF32(out.slice(), records, out);
    this.finishJob(job, corrected, records, t0, now());
    return job;
  }

  /** Fill the job's motion results from `records` (and downsample the preview). */
  private finishJob(
    job: StageJob,
    corrected: Float32Array,
    records: Float32Array,
    t0: number,
    t1: number,
  ): void {
    const s = job.step;
    const n = s.count * this.px;
    const len = records.length / s.count;
    const out = corrected.subarray(0, n);
    // Extract shows no frames: no previews.
    const before = this.setup.replay
      ? undefined
      : downsampleFrame(out, s.count - 1, this.setup.width, this.setup.height, this.factor);
    if (job.framePreview === 'corrected')
      job.frames = downsampleFrames(
        out,
        s.count,
        this.setup.width,
        this.setup.height,
        this.factor,
        'corrected',
        s.start,
      );
    const dy = new Float32Array(s.count);
    const dx = new Float32Array(s.count);
    const quality = new Float32Array(s.count);
    const flags = new Uint32Array(s.count);
    for (let i = 0; i < s.count; i++) {
      dy[i] = records[i * len];
      dx[i] = records[i * len + 1];
      quality[i] = records[i * len + 2];
      flags[i] = records[i * len + 3];
    }
    // The reference of an upcoming session boundary: this session's last registered frames.
    const ref =
      this.aligner && !this.setup.replay
        ? referenceSpan(this.setup.plan.boundaries, s.start, s.count)
        : null;
    if (ref) this.aligner!.pushReference(out.subarray(ref.from * this.px, ref.to * this.px));
    if (this.aligner && !this.setup.replay) this.aligner.pushNull(out);
    const t2 = now();
    job.corrected = corrected;
    job.dy = dy;
    job.dx = dx;
    job.quality = quality;
    job.flags = flags;
    if (before) job.before = before;
    job.timings.motionMs = t1 - t0;
    job.timings.otherMs += t2 - t1;
    job.busyMs[1] = t2 - t0;
  }

  dispose(): void {
    this.motion?.free();
    this.motion = null;
    this.aligner?.free();
    this.aligner = null;
    this.gpu?.destroy();
    this.gpu = null;
    this.gpuReady = false;
  }

  private async initMotion(fovMask: Uint8Array): Promise<void> {
    this.motion?.free();
    this.motion = new MotionCorrector(
      this.setup.width,
      this.setup.height,
      paramsHandle(this.setup.params),
    );
    this.motion.setFovMask(fovMask);
    this.aligner?.free();
    const plan = this.setup.plan;
    this.aligner =
      plan.sessionFix && plan.boundaries.length > 0
        ? new SessionAligner(this.setup.width, this.setup.height, paramsHandle(this.setup.params))
        : null;
    // A copy: the job's `calib.fovMask` is transferred on to stage C with the job.
    this.fovMask = fovMask.slice();
    this.gpuReady = false;
    // A failure is for the rest of the stage's life: no new device after one failed.
    if (this.gpuMotion && !this.gpu && !this.gpuFailed) {
      this.gpu = await GpuMotion.create(
        this.setup.width,
        this.setup.height,
        this.setup.plan.batchSize,
      );
      const gpu = this.gpu;
      void gpu?.lost.then((reason) => {
        if (this.gpu === gpu) this.gpuFail(new Error(reason));
      });
    }
  }
}

/**
 * Stage C: the preprocessing back half and the fast loop.
 *
 * Stage C owns the keep region (`KeepRegion`): the pixels of the registered frame that held data
 * in every frame so far. Discover extends it with every batch's shifts before that batch's back
 * half; on a change the back half, the fast loop (its library, QC, the slow loop) and the imaging
 * stats take the new keep before the batch is solved. Extract takes Discover's final keep from
 * frame 0 and never extends it.
 */
export class BackStage {
  private pre: Preprocessor | null = null;
  private fovMask: Uint8Array | null = null;
  /** Discover's keep region (null before calibration and in Extract). */
  private keep: KeepRegion | null = null;
  /** The keep mask in force (1 = kept; null before calibration). */
  private keepMask: Uint8Array | null = null;
  /** Discover: the keep in force was reported with a batch (the first batch reports it). */
  private keepReported = false;
  private readonly imaging = new ImagingSampler(() => this.keepMask ?? this.fovMask);
  private readonly px: number;
  private readonly factor: number;

  /** Stream frame after the last state snapshot (-Infinity: none yet), and after the last batch. */
  private snapshotAt = -Infinity;
  private lastEnd = 0;
  /** The flat-field map in force (its seq, from stage A's `flatField` events; 0: none or the stored one). */
  private flatSeq = 0;

  /**
   * `fast`: the trace solver and slow-loop feed (none: no traces). It is owned (disposed) here.
   * `projector`: mean and max projections of every frame (see `fov-projection.ts`).
   * `snapshotEvery`: a look-back run (Discover with look-back): every this many
   * frames (and after the first batch, and after the first and last batch of
   * every session of a Joint run) the batch result carries the back half's
   * state, which look-back blocks start from (0: never).
   * `fixedKeep`: Extract, Discover's final keep region (1 = kept), in force from frame 0.
   */
  constructor(
    private readonly setup: StageSetup,
    readonly fast: FastLoop | null,
    readonly projector: FovProjector | null = null,
    private readonly snapshotEvery = 0,
    private readonly fixedKeep: Uint8Array | null = null,
  ) {
    this.px = setup.width * setup.height;
    this.factor = previewFactor(setup.width, setup.height, setup.plan.previewMaxSide);
  }

  /** Finish the job into the step result. Its `corrected` buffer is free afterwards. */
  handle(job: StageJob): PipelineStepResult {
    if (job.calib) {
      this.pre?.free();
      this.pre = Preprocessor.fromState(job.calib.preState);
      this.fovMask = job.calib.fovMask;
      this.keep?.free();
      this.keep = null;
      this.keepReported = false;
      // Extract never extends keep: it takes Discover's final keep (none: the masked back half).
      if (this.setup.replay) this.keepMask = this.fixedKeep;
      else {
        this.keep = new KeepRegion(this.setup.width, this.setup.height, this.fovMask);
        this.keepMask = this.keep.mask();
      }
      if (this.keepMask) this.pre.setKeep(this.keepMask);
    }
    const s = job.step;
    const t = job.timings;
    if (s.phase !== 'process') {
      return {
        kind: 'setup',
        phase: s.phase,
        done: s.start + s.count,
        total: job.total,
        timings: t,
      };
    }
    const pre = this.pre;
    if (!pre) throw new Error('The back stage was not calibrated.');
    const t0 = now();
    const n = s.count * this.px;
    const corrected = job.corrected!.subarray(0, n);
    const sessionMask = job.session ? this.sessionSourceMask(job) : null;
    const keep = this.extendKeep(pre, job, sessionMask);
    const session = job.session ? this.beginSession(pre, job, corrected, sessionMask) : undefined;
    // The FOV images of the batch's session are folded around the back half, inside the fast
    // loop's WASM call when it makes one. A batch across a session boundary (the plan never
    // cuts one) is split by the projector itself.
    const fov = this.projector?.imagesFor(s.start, s.count) ?? null;
    const split = fov ? null : this.projector;
    split?.addRegistered(corrected, s.start, s.count);
    // With a library, the fast loop can back-process and solve in one WASM
    // call. Without one, it still runs the back half exactly once.
    // Decided before the solve, so the batch sent to the slow worker names the snapshot taken
    // after it (look-back requests issued at its end are pinned to it, `LookbackPins`).
    if (job.flatField) this.flatSeq = job.flatField.seq;
    const end = s.start + s.count;
    const bounds = this.setup.plan.boundaries;
    const joins = this.snapshotEvery > 0 && (bounds.includes(s.start) || bounds.includes(end));
    const snapshot =
      this.snapshotEvery > 0 && (joins || end - this.snapshotAt >= this.snapshotEvery);
    if (this.fast && this.snapshotEvery > 0)
      this.fast.pins = {
        flat: this.flatSeq,
        state: snapshot ? end : Math.max(0, this.snapshotAt),
      };
    let cells;
    if (this.fast)
      cells = this.fast.process(
        corrected,
        s.start,
        s.count,
        pre,
        { dy: job.dy!, dx: job.dx! },
        pre,
        fov,
      );
    else {
      fov?.addMean(corrected, s.count);
      pre.backFramesRegistered(corrected, s.count, job.dy!, job.dx!);
      fov?.addMax(corrected, s.count);
    }
    split?.addOutput(corrected, s.start, s.count);
    const t1 = now();
    const imaging = this.imaging.sample(pre, s.start, s.count);
    // Extract shows no frames: no previews.
    const replay = this.setup.replay === true;
    const output = replay
      ? undefined
      : downsampleFrame(corrected, s.count - 1, this.setup.width, this.setup.height, this.factor);
    const frames =
      job.framePreview === 'output'
        ? downsampleFrames(
            corrected,
            s.count,
            this.setup.width,
            this.setup.height,
            this.factor,
            'output',
            s.start,
          )
        : job.frames;
    this.lastEnd = end;
    // A Joint run also snapshots the first batch of every session (look-back serves the new
    // session from its own state at once) and the last (the Final settle's state for it).
    const backState = snapshot ? { frame: end, state: pre.state() } : undefined;
    if (backState) this.snapshotAt = end;
    const t3 = now();
    // The fused WASM call spans both operations, so attribute it to Stage C
    // as a whole rather than presenting an artificial split.
    t.traceMs = t1 - t0;
    t.otherMs += t3 - t1;
    job.busyMs[2] = t3 - t0;
    const previews: BatchPreviews | undefined = output
      ? {
          frame: s.start + s.count - 1,
          raw: job.raw!,
          preprocessed: job.preprocessed!,
          corrected: job.before!,
          output,
          ...(frames ? { frames } : {}),
        }
      : undefined;
    const residual = takeResidualPreview(cells, this.setup.width, this.setup.height, this.factor);
    if (residual && previews) previews.residual = residual;
    return {
      kind: 'batch',
      start: s.start,
      count: s.count,
      dy: job.dy!,
      dx: job.dx!,
      quality: job.quality!,
      flags: job.flags!,
      flickerOffset: job.flickerOffset!,
      flickerGain: job.flickerGain!,
      ...(previews ? { previews } : {}),
      timings: t,
      stageBusyMs: job.busyMs,
      ...(job.motionBackend ? { motionBackend: job.motionBackend } : {}),
      ...(cells ? { cells } : {}),
      ...(job.live ? { live: job.live } : {}),
      ...(job.flatField ? { flatField: job.flatField } : {}),
      ...(imaging ? { imaging } : {}),
      ...(session ? { session } : {}),
      ...(job.boundaryNull !== undefined ? { boundaryNull: job.boundaryNull } : {}),
      ...(backState ? { backState } : {}),
      ...(keep ? { keep } : {}),
    };
  }

  /**
   * Discover: extend the keep region with the batch's shifts (after a session start's source
   * mask, `sessionMask`), and hand a changed keep to the back half and the fast loop before the
   * batch is processed. Returns the keep to report (a change, the first batch, a session start),
   * or undefined.
   */
  private extendKeep(
    pre: Preprocessor,
    job: StageJob,
    sessionMask: Uint8Array | null,
  ): KeepChange | undefined {
    const k = this.keep;
    if (!k) return undefined;
    let changed = sessionMask ? k.beginSession(sessionMask) : false;
    changed = k.extend(job.dy!, job.dx!) || changed;
    if (!changed && !job.session && this.keepReported) return undefined;
    this.keepReported = true;
    if (changed) {
      const mask = k.mask();
      this.keepMask = mask;
      pre.setKeep(mask);
      this.fast?.setKeep(mask, k.version, job.session?.index);
    }
    const b = k.bounds();
    let fovPx = 0;
    for (const v of this.fovMask!) if (v !== 0) fovPx++;
    return {
      version: k.version,
      frame: job.step.start,
      areaPx: k.area,
      fovPx,
      bounds: [b[0], b[1], b[2], b[3]],
      mask: this.keepMask!.slice(),
      ...(job.session ? { session: job.session.index } : {}),
    };
  }

  /**
   * The back half's state now (`Preprocessor.state()`; null before
   * calibration), with the stream frame after the last batch: a look-back
   * run's last snapshot.
   */
  backState(): Uint8Array | null {
    return this.pre?.state() ?? null;
  }

  /** Look-back run: the final snapshot (after the last batch), if snapshots are on. */
  finalBackState(): { frame: number; state: Uint8Array } | undefined {
    if (this.snapshotEvery <= 0 || !this.pre || this.lastEnd <= this.snapshotAt) return undefined;
    return { frame: this.lastEnd, state: this.pre.state() };
  }

  /** The FOV mask as B's session warp moved it (the FOV mask itself without a warp). */
  private sessionSourceMask(job: StageJob): Uint8Array {
    const t = job.sessionTransform;
    if (!t) return this.fovMask!;
    const a = new SessionAligner(
      this.setup.width,
      this.setup.height,
      paramsHandle(this.setup.params),
    );
    try {
      a.setTransform(t[0], t[1], t[2]);
      return a.sourceMask(this.fovMask!);
    } finally {
      a.free();
    }
  }

  /**
   * A session starts with this batch: validate its pixels against `sessionMask` (the FOV mask
   * as B's session warp moved it), and carry the background floor and noise map into the new
   * session (fitted on this batch, over the keep region when one is set).
   */
  private beginSession(
    pre: Preprocessor,
    job: StageJob,
    corrected: Float32Array,
    sessionMask: Uint8Array | null,
  ): SessionStart {
    const t = job.sessionTransform ?? [0, 0, 0];
    pre.setSourceMask(job.sessionTransform && sessionMask ? sessionMask : new Uint8Array(0));
    return sessionStart(
      job,
      t,
      pre.beginSessionBack(corrected, job.step.count, job.dy!, job.dx!, true, true),
    );
  }

  /** The recording ended: let the slow loop publish what it has. */
  end(): void {
    this.fast?.end();
  }

  dispose(): void {
    this.fast?.dispose();
    this.projector?.free();
    this.pre?.free();
    this.pre = null;
    this.keep?.free();
    this.keep = null;
  }
}

/**
 * Extract's solve has no QC and no slow loop, the only readers of the calibration: a read is a
 * wiring error.
 */
const NO_CALIBRATION: CalibrationSource = {
  fovMask: () => {
    throw new Error("Extract's solve reads no calibration (no QC, no slow loop).");
  },
  noiseSigma: () => {
    throw new Error("Extract's solve reads no calibration (no QC, no slow loop).");
  },
};

/**
 * Extract's trace solve, apart from stage C (the solve worker, `workers/solve-worker.ts`):
 * stage C runs the back half without a fast loop and hands every batch's frames here in frame
 * order. One `FastLoop` solves them in turn, so its warm start carries from batch to batch as it
 * does in stage C's fused call, and the traces are the same bit for bit.
 */
export class SolveStage {
  /** `fast`: an Extract fast loop (frozen library, no QC, no slow loop); owned here. */
  constructor(private readonly fast: FastLoop) {}

  /**
   * Solve `frames` (at least `count * width * height` values, after the back half) of stage C's
   * batch result `step`, and return the step with its traces, the solve's time added to
   * `traceMs` and as the fourth `stageBusyMs` entry. Other steps pass through.
   */
  handle(step: PipelineStepResult, frames?: Float32Array): PipelineStepResult {
    if (step.kind !== 'batch') return step;
    if (!frames) throw new Error('The solve stage got a batch without its frames.');
    const t0 = now();
    const cells = this.fast.process(frames, step.start, step.count, NO_CALIBRATION);
    const ms = now() - t0;
    const stageBusyMs = [...(step.stageBusyMs ?? [0, 0, 0])];
    stageBusyMs[3] = ms;
    return {
      ...step,
      cells,
      timings: { ...step.timings, traceMs: step.timings.traceMs + ms },
      stageBusyMs,
    };
  }

  dispose(): void {
    this.fast.dispose();
  }
}
