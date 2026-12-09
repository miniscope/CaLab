/**
 * Main-thread state of the live preprocess + motion pipeline.
 *
 * Backpressure: at most `MAX_IN_FLIGHT` step requests are outstanding. The
 * worker runs one step per request, so it never gets more than one batch
 * ahead of the UI, and only the latest previews are kept (a slow renderer
 * drops frames instead of queueing them). Pausing simply stops requesting.
 *
 * Its parts: playback (`playback-controller.ts`), the flat field (`flat-field-store.ts`), the
 * Speed control (`speed-control-store.ts`), the settle pool (`settle-pool-store.ts`) and the work
 * readout (`work-readout-store.ts`). This store owns the run's lifecycle and wires them.
 */
import type { FovProjections } from './fov-projection.ts';
import {
  runParams as parseRunParams,
  mergeLayers,
  repeatableAsked,
  runParamsLayer,
  spatialBinningOf,
  binnedSize,
  type ParamsLayer,
} from './run-params.ts';
import { createMemo, createSignal, untrack } from 'solid-js';
import type { CellStore } from './cell-store.ts';
import type { CompressStore } from './compress-store.ts';
import { factorRunPlan, factorStorageReason, fileFromStart } from './factor-run.ts';
import { poolForRun, type PoolWidth } from './compress-pool.ts';
import type { FlatFieldMap } from './flat-field.ts';
import type { RunReplayInputs } from './replay-frames.ts';
import { createFlatFieldStore, type FlatFieldStoreOptions } from './flat-field-store.ts';
import type { PipelineClient, RepeatableLost } from './frame-client.ts';
import { errMsg } from './errors.ts';
import { normalizeRunCells } from './run-cells.ts';
import type {
  LiveBatchInfo,
  BackStateSnapshot,
  MotionBackend,
  PipelineStepResult,
  StageTimings,
} from './pipeline-types.ts';
import type { PipelineOptions, PipelinePhase, PipelinePlan } from './pipeline-plan.ts';
import { createPlaybackController } from './playback-controller.ts';
import { RunRecord } from './run-record.ts';
import { createParamLayers } from './param-layers.ts';
import { schemaDefaults } from '../params/schema.ts';
import { detectScope } from './scope-detect.ts';
import { seedGridRefusal, seedRequest, type PreparedSeed, type SeedProvider } from './seed.ts';
import { deleteAt } from '@calab/core';
import type { RequestSource } from './config-file.ts';
import { extractAfterDiscover, setExtractAfterDiscover } from './run-stages.ts';
import { BoundaryMonitor, severityLabel, type BoundaryFlag } from './boundary-flags.ts';
import type { SessionStart } from './session-boundary.ts';
import type { RunHistory } from './run-history.ts';
import { MaxSoFar } from './max-so-far.ts';
import type { PreviewImage } from './preview.ts';
import type { LookbackFeed } from './lookback-client.ts';
import {
  FINAL_SETTLE_LEVEL_DEFAULT,
  FINAL_SETTLE_LEVELS,
  finalSettleLevel,
  SETTLE,
} from './settle.ts';
import {
  LOOKBACK_LEVELS,
  lookbackLevel,
  lookbackLevelDefault,
  lookbackLevelOf,
  lookbackRateUsed,
  lookbackLevelParams,
  type LookbackLevelOrCustom,
} from './lookback-level.ts';
import { createSettlePoolControl } from './settle-pool-store.ts';
import { createSpeedControl, SPEED_PARAM_KEYS, type SpeedParams } from './speed-control-store.ts';
import { createWorkReadout } from './work-readout-store.ts';
import { visitRateCap, visitRateMode } from './visit-rate.ts';

/** Step requests kept outstanding: one running, one queued so the worker never idles. */
export const MAX_IN_FLIGHT = 2;

/** The "Max so far" image is republished at most this often, ms (live figures update at 2 Hz). */
const MAX_SHOW_MS = 500;

export type PipelineStatus = 'idle' | 'starting' | 'running' | 'paused' | 'done' | 'error';

/** A live source's counters after one batch, against the frames processed and the time. */
export interface LivePoint extends LiveBatchInfo {
  /** Frames processed (the batch's end) and the fast loop's lag behind the stream, frames. */
  frame: number;
  lagFrames: number;
  t: number;
}

/**
 * Live points kept for measurement scripts (`?debug`): the newest
 * `MAX_LIVE_POINTS` batches, oldest dropped first. The History view does not
 * use them; it reads the bounded `RunHistory` store, which covers the whole run.
 */
const MAX_LIVE_POINTS = 8192;

/** Frames per second over a sliding window of batch arrivals. */
export class ThroughputMeter {
  private readonly events: { t: number; frames: number }[] = [];
  private readonly windowMs: number;

  constructor(windowMs = 3000) {
    this.windowMs = windowMs;
  }

  /** Record `frames` finished at time `t` (ms); returns the current rate. */
  record(t: number, frames: number): number {
    this.events.push({ t, frames });
    while (this.events.length > 2 && t - this.events[0].t > this.windowMs) this.events.shift();
    return this.rate();
  }

  /** Frames after the first event divided by the time they took (0 until two events). */
  rate(): number {
    if (this.events.length < 2) return 0;
    const span = this.events[this.events.length - 1].t - this.events[0].t;
    if (span <= 0) return 0;
    let frames = 0;
    for (let i = 1; i < this.events.length; i++) frames += this.events[i].frames;
    return (frames * 1000) / span;
  }
}

export interface SetupProgress {
  phase: Exclude<PipelinePhase, 'process'>;
  done: number;
  total: number;
}

const ZERO_TIMINGS: StageTimings = {
  readMs: 0,
  preprocessMs: 0,
  motionMs: 0,
  otherMs: 0,
  traceMs: 0,
};

/** Pipeline sessions, so late messages of a stopped run are told apart. */
let nextSession = 1;

export function createPipelineStore(
  client: PipelineClient,
  options: PipelineOptions = {},
  clock: () => number = () => performance.now(),
  cells?: CellStore,
  /** Online quality control in the fast loop (default on; off to measure its cost). */
  qc = true,
  /** Batches in flight to the slow worker (default: the fast loop's). */
  forwardBuffers?: number,
  /** The per-device flat-field cache and the recording's identity (optional). */
  flat: FlatFieldStoreOptions = {},
  /** The run's history over stream time (the History view, the export). */
  runHistory?: RunHistory,
  /** Feed the compress worker; its store is reset with each run. */
  compress?: Pick<CompressStore, 'reset' | 'skip' | 'heldBytes'>,
  /** Look-back: the look-back worker's feed (absent: look-back is not offered). */
  lookbackFeed?: LookbackFeed,
  /**
   * Starts the workers a Discover run needs that were ended once the previous run had no more
   * use for them; resolves when they are wired (absent: they are never ended).
   */
  workersReady?: () => Promise<void>,
  /** Seeded and Apply runs: reads the seed's source and sends it to the slow worker. */
  seeds?: SeedProvider,
  /** The open recording is read from a web host (`UrlFile`s): its GPU run keeps its factors on a slow GPU. */
  streamed: () => boolean = () => false,
) {
  const [status, setStatus] = createSignal<PipelineStatus>('idle');
  const [plan, setPlan] = createSignal<PipelinePlan | null>(null);
  const runParams = createMemo(() => {
    const p = plan();
    return p ? parseRunParams(p.params) : null;
  });
  const [setup, setSetup] = createSignal<SetupProgress | null>(null);
  const [processed, setProcessed] = createSignal(0);
  const [fps, setFps] = createSignal(0);
  const playbackCtl = createPlaybackController({
    client,
    clock,
    paused: () => status() === 'paused',
    paceRun: () => speed.paceRun(),
    paceFps: () => speed.paceFps(),
    rate: () => meter.rate(),
  });
  const { previews, offerPreviews, syncFramePreview } = playbackCtl;
  /** The run's "Max so far" image (`max-so-far.ts`), published at most every `MAX_SHOW_MS`. */
  const maxAcc = new MaxSoFar();
  const [maxSoFar, setMaxSoFar] = createSignal<PreviewImage | null>(null);
  /** Discover's keep region so far (stage C's last `KeepChange` mask; null: none reported). */
  const [keepMask, setKeepMask] = createSignal<Uint8Array | null>(null);
  let maxShownAt = -Infinity;
  const showMax = (): void => {
    maxShownAt = clock();
    setMaxSoFar(maxAcc.image());
  };
  /** Mean wall time per processed frame and stage, ms. */
  const [stageMs, setStageMs] = createSignal<StageTimings>(ZERO_TIMINGS);
  /** Mean busy time per processed frame of each pipeline stage (A, B, C), ms; empty before the first batch. */
  const [stageBusy, setStageBusy] = createSignal<number[]>([]);
  /** Where motion correction runs (`null` before the first batch). */
  const [motionBackend, setMotionBackend] = createSignal<MotionBackend | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  /** Cell discovery (the slow loop) on or off. */
  const [discover, setDiscoverSignal] = createSignal(true);
  /** The current run's seed (null: it starts from an empty library). */
  const [seedRun, setSeedRun] = createSignal<PreparedSeed | null>(null);
  /** Mean and max projections of the last Discover's frames (null: none kept, or a run is under way). */
  const [discoverProjection, setDiscoverProjection] = createSignal<FovProjections | null>(null);
  const [residual, setResidualSignal] = createSignal(false);
  /**
   * `lookback.enabled` for the next Discover start (the setting), and whether the current run has
   * look-back (its workers and the Final settle). Off, Discover's look-back runs at rate 0
   * (`lookbackRateUsed`); the run still has look-back and its Final settle. A live stream has
   * look-back on the factor route only; a source that cannot be re-read has none
   * (`lookbackBlocked`). With `lookbackRate` it makes the Look-back level (`lookbackLevelOf`).
   */
  const [lookback, setLookbackSig] = createSignal(true);
  const [lookbackRun, setLookbackRun] = createSignal(false);
  /**
   * Look-back frames per Discover frame set for the next Discover start (`lookback.rate`; null:
   * none set, the source kind's default level applies).
   */
  const [lookbackRateSet, setLookbackRateSig] = createSignal<number | null>(null);
  /**
   * The open project is a live stream (`setStreamOpened`), for the source kind before its source
   * has connected (a live stream's setup page).
   */
  const [streamOpened, setStreamOpened] = createSignal(false);
  /**
   * The open source's default rate: its kind's default level (`lookbackLevelDefault`). The kind is
   * the source's identity once there is one, else the open project's.
   */
  const lookbackRateDefault = (): number => {
    const id = flat.identity?.();
    return LOOKBACK_LEVELS[lookbackLevelDefault(id ? id.live === true : streamOpened())].rate;
  };
  /** The rate of the next Discover start: the one set, else the source kind's default. */
  const lookbackRate = (): number => lookbackRateSet() ?? lookbackRateDefault();
  /**
   * Why the Look-back level is Off whatever the setting says (`?lookback=0`; null: nothing forces
   * it). While set, `lookback.enabled` stays off.
   */
  const [lookbackForcedOff, setLookbackForcedOff] = createSignal<string | null>(null);
  const setLookback = (on: boolean): void => {
    setLookbackSig(on && lookbackForcedOff() === null);
  };
  /** Set a rate the schema allows (`lookback.rate`, in [0, 64]); anything else unsets it. */
  const setLookbackRate = (v: unknown): void => {
    setLookbackRateSig(typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 64 ? v : null);
  };
  /**
   * Repeatable runs come from the run's params (`compute.repeatable`, off by default; the setup
   * page's Repeatable field, a config file or a project layer): at a target speed, the slow worker
   * applies results at batch barriers and the fast loop adopts libraries at stamped frames
   * (`RunCells.repeatable`). A live stream never is. `?debug&repeatable=0|1` overrides the params
   * for every start (measurement; null: no override).
   */
  let repeatableDebug: boolean | null = null;
  /** The current run is repeatable (a recording with `compute.repeatable` on at its start). */
  const [repeatableRun, setRepeatableRun] = createSignal(false);
  /** The current run (its `session`); a frame worker's `repeatable-lost` of another run is ignored. */
  let runSession = -1;
  /** Where the current repeatable run lost its guarantee in the frame worker (the run record). */
  const [repeatableLost, setRepeatableLost] = createSignal<readonly RepeatableLost[]>([]);
  client.subscribeRepeatableLost?.((e) => {
    if (e.session === runSession) setRepeatableLost((l) => [...l, e]);
  });
  const [factors, setFactors] = createSignal(false);
  const [factorRun, setFactorRun] = createSignal(false);
  const [factorsFile, setFactorsFile] = createSignal(false);
  const [factorFileRun, setFactorFileRun] = createSignal(false);
  const [gpuFactorRun, setGpuFactorRun] = createSignal(false);
  // A recording's factor file run compresses on the GPU (the default, `?factors=gpu`).
  const [factorsGpu, setFactorsGpu] = createSignal(false);
  // A stream is a factor run without a switch (`factorsFromPage`); `?compress` asked on the page
  // (by default: a compress store was given); the current run compresses.
  const [factorsDefault, setFactorsDefault] = createSignal(false);
  const [compressAsked, setCompressAsked] = createSignal(compress !== undefined);
  const [compressRun, setCompressRun] = createSignal(false);
  // The page's compress pool widths (`compressPoolSize`), and the current run's (`poolForRun`).
  const [compressPool, setCompressPool] = createSignal<PoolWidth | null>(null);
  const [runPool, setRunPool] = createSignal<PoolWidth | null>(null);
  // `?debug&cbacklog=GB`: the cap on window files waiting for compression (measurement).
  let backlogCap: number | undefined;
  // `?debug&fextract=0`: Extract on factors on rebuilt frames (measurement).
  let frameExtract = false;
  // `?debug&gpucheck=N`: a GPU run's first N windows are compressed on the CPU too (measurement).
  let gpuCheck = 0;
  /** The open source's sessions when it is a Joint run of several (null: one recording or a stream). */
  let jointOf: () => { sessionStarts: readonly number[]; frameCount: number } | null = () => null;
  /** Final settle level (under look-back; the setting for the next Discover start). */
  const [finalSettleLevelSig, setFinalSettleLevelSig] = createSignal(FINAL_SETTLE_LEVEL_DEFAULT);
  /**
   * The params the user asked for on the setup page or a config file. The fields with a
   * setting of their own here write through to it.
   */
  const params = createParamLayers(
    {
      '/lookback/enabled': { get: () => lookback(), set: (v) => setLookback(v === true) },
      '/lookback/rate': {
        get: () => lookbackRate(),
        set: setLookbackRate,
        own: {
          default: lookbackRateDefault,
          isSet: () => lookbackRateSet() !== null,
          unset: () => setLookbackRateSig(null),
        },
      },
      '/settle/final/level': {
        get: () => finalSettleLevelSig(),
        set: (v) => setFinalSettleLevelSig(finalSettleLevel(v)),
      },
      '/stages/find_new_cells': { get: () => discover(), set: (v) => setDiscover(v === true) },
      '/stages/extract': {
        get: () => extractAfterDiscover(),
        set: (v) => setExtractAfterDiscover(v === true),
      },
      // The Speed block (`speed`, created below; the bindings are read only after the store is).
      ...Object.fromEntries(
        SPEED_PARAM_KEYS.map((k) => [
          `/compute/speed/${k}`,
          { get: () => speed.speedParams()[k], set: (v: unknown) => speed.setSpeedParam(k, v) },
        ]),
      ),
    },
    { groups: ['/compute/speed/'] },
  );
  /** What the current run asked for (null: no run yet): the requested values and their sources. */
  const [runRequest, setRunRequest] = createSignal<{
    requested: Record<string, unknown>;
    sources: Record<string, RequestSource>;
    /** Asked for but set by the app's own settings at this start: pointer → asked and used. */
    overridden: Record<string, { asked: unknown; used: unknown }>;
    /** Keys of the loaded config file that are not params fields (never resolved), as pointers. */
    ignored: string[];
  } | null>(null);
  /**
   * Awaited after the run's params are resolved and before the first frame is sent (the run file
   * is written here). A rejection fails the start.
   */
  let beforeFrames: (() => Promise<void>) | null = null;
  /** The Final settle level the current run started with (null: no run yet), so the run record names what ran. */
  let runLevel: ReturnType<typeof finalSettleLevel> | null = null;
  /**
   * The Look-back level the current run started with, as set, and the rate Discover's look-back
   * ran at (null: no run yet). A run may still have no look-back at all (`lookbackRun`).
   */
  let runLookback: { level: LookbackLevelOrCustom; rate: number } | null = null;
  /** Session of the current run with look-back (0: none). */
  let lookbackSession = 0;
  /**
   * What the Final settle waits for (`LookbackFeed.final`): Discover's last
   * back state sent (`back`), and the flat field's last map (`flat`: its
   * estimator finished, failed, or does not run this session).
   */
  let finalInputs = { back: false, flat: false, sent: false };
  function noteFinalInputs(p: Partial<typeof finalInputs>): void {
    finalInputs = { ...finalInputs, ...p };
    if (!lookbackSession || finalInputs.sent || !finalInputs.back || !finalInputs.flat) return;
    finalInputs.sent = true;
    lookbackFeed?.final?.(lookbackSession);
  }
  /** The live source's counters after the newest batch (null on a file source). */
  const [live, setLive] = createSignal<LivePoint | null>(null);
  let livePoints: LivePoint[] = [];
  // Online sensor flat field: the setting, the estimator's status, the maps.
  const flatStore = createFlatFieldStore({
    client,
    enabled: options.flatField !== false,
    flat,
    runHistory,
    record: () => record,
    processed,
    onFinal: () => noteFinalInputs({ flat: true }),
    onMap: (map: FlatFieldMap, seq: number) => {
      if (lookbackSession) lookbackFeed?.flatField(lookbackSession, map, seq);
    },
  });
  const { flatEnabled, flushFlatField } = flatStore;

  /** Frames processed this run (the denominator of the per-frame timing means). */
  let framesDone = 0;
  /** Frames Discover's trace solve met with a non-finite pixel (null: none counted yet). */
  let framesWithMissing: number | null = null;
  /** Discover's per-frame motion and flicker, kept in full for Extract and the export. */
  let record = new RunRecord();
  /**
   * A look-back run: the newest back-half state of each session (copies of what look-back is
   * sent), so the factors inspector can replay frames after look-back is released.
   */
  let backStates = new Map<number, BackStateSnapshot>();
  /** The session index (`SessionStart.index`; 0: the first) of the batches arriving now. */
  let batchSession = 0;
  function keepBackState(snap: BackStateSnapshot): void {
    backStates.set(batchSession, { frame: snap.frame, state: snap.state.slice() });
  }
  /** What the current run leaves for replaying its frames (null: no run started yet). */
  function currentReplay(): RunReplayInputs | null {
    const p = plan();
    if (!p) return null;
    return {
      params: p.params,
      record: record.snapshot(),
      complete: record.complete,
      flat: flatStore.flatFieldMap(),
      states: [...backStates].sort(([a], [b]) => a - b).map(([, v]) => v),
    };
  }
  /** The stopped run's `currentReplay`, kept by `stop` until the next start. */
  let stoppedReplay: RunReplayInputs | null = null;
  let meter = new ThroughputMeter();
  let totals: StageTimings = { ...ZERO_TIMINGS };
  let busyTotals: number[] = [];
  let inFlight = 0;
  let exhausted = false;
  let generation = 0; // bumps on start/stop, so late answers are dropped

  /** Discover of a Joint run: the session-boundary health flags (`boundary-flags.ts`). */
  let boundaryMonitor: BoundaryMonitor | null = null;
  const [boundaryFlags, setBoundaryFlags] = createSignal<BoundaryFlag[]>([]);
  /** What History was last told about each boundary (severity, pending), by session index. */
  let boundaryLogged = new Map<number, string>();
  /**
   * A slow-worker error ends the run: Discover cannot finish without the final library, so the
   * run takes status `error` with the worker's message and one History line. Ignored when no run
   * is under way, when the run already failed, and once the final library is in (Discover's
   * result is complete and the slow worker has no further part in the run).
   */
  cells?.onError((message) =>
    untrack(() => {
      const st = status();
      if (st === 'idle' || st === 'error') return;
      if (st === 'done' && cells.status()?.final === true) return;
      // Late step answers and a start still under way must not move the status off `error`.
      generation++;
      const detail = `Cell discovery failed: ${message}`;
      setError(detail);
      setStatus('error');
      runHistory?.log({ frame: processed(), kind: 'error', detail });
    }),
  );
  cells?.onStatus((st) => {
    if (!boundaryMonitor) return;
    boundaryMonitor.onAdds(st.frame, st.counters.adds);
    refreshBoundaryFlags();
  });

  /**
   * Re-judge the boundaries when something they wait for arrived (a session
   * start, a window that finished playing, the end of Discover), publish the
   * flags and log each change of verdict in History.
   */
  function refreshBoundaryFlags(force = false): void {
    const m = boundaryMonitor;
    if (!m || (!force && !m.changed())) return;
    const flags = m.flags();
    setBoundaryFlags(flags);
    for (const f of flags) {
      const key = `${f.severity}/${f.pending}`;
      if (boundaryLogged.get(f.index) === key) continue;
      boundaryLogged.set(f.index, key);
      runHistory?.log({
        frame: f.frame,
        kind: f.severity === 'ok' ? 'setting' : 'warning',
        key: 'boundary check',
        to: f.severity,
        detail: `Session ${f.index + 1} boundary: ${severityLabel(f.severity, f.pending).replace(/^Boundary /, '')}. ${f.reason}${f.suggestion ? ` ${f.suggestion}` : ''}`,
        replay: false,
        data: { session: f.index, severity: f.severity, pending: f.pending },
      });
    }
  }

  /** A session of a Joint run started: record its re-registration (look-back and Extract replay it) and log it. */
  function noteSessionStart(st: SessionStart): void {
    record.noteSession(st.index, st.transform);
    // Look-back warps the session's frames by it too (before this batch's rows reach it).
    if (lookbackSession) lookbackFeed?.session?.(lookbackSession, st.index, st.transform);
    const [rot, dy, dx] = st.transform;
    const moved =
      rot === 0 && dy === 0 && dx === 0
        ? 'no re-registration'
        : `re-registered ${rot.toFixed(2)}°, (${dy.toFixed(1)}, ${dx.toFixed(1)}) px`;
    // App.tsx logs the boundary itself (a 'session' event); this is what the stages did there.
    runHistory?.log({
      frame: st.frame,
      kind: 'setting',
      key: 'session boundary',
      to: st.index,
      detail: `Session ${st.index + 1} start: ${moved}; background floor ×${st.floorGain.toFixed(3)}, noise ×${st.noiseRatio.toFixed(3)}`,
      data: {
        rotation: rot,
        dy,
        dx,
        floorGain: st.floorGain,
        floorOffset: st.floorOffset,
        noiseRatio: st.noiseRatio,
      },
    });
  }

  function handle(step: PipelineStepResult): void {
    switch (step.kind) {
      case 'setup':
        setSetup({ phase: step.phase, done: step.done, total: step.total });
        return;
      case 'batch': {
        if (step.flatField) flatStore.noteApplied(step.flatField);
        if (step.session) {
          batchSession = step.session.index;
          noteSessionStart(step.session);
        }
        if (boundaryMonitor) {
          const m = boundaryMonitor;
          if (step.session) m.onSessionStart(step.session);
          if (step.boundaryNull !== undefined) m.onNull(step.start + step.count, step.boundaryNull);
          if (step.imaging)
            m.onImaging(step.imaging.frame, step.imaging.noiseSigma, step.imaging.background);
          if (step.cells) m.onTraces(step.start, step.count, step.cells.ids, step.cells.traces);
          refreshBoundaryFlags();
        }
        if (step.keep) {
          record.noteKeep(step.keep);
          setKeepMask(step.keep.mask);
        }
        if (step.cells?.framesWithMissing !== undefined)
          framesWithMissing = step.cells.framesWithMissing;
        const wasComplete = record.complete;
        record.push(step.start, step.dy, step.dx, step.flags, step.flickerOffset, step.flickerGain);
        if (lookbackSession) {
          lookbackFeed?.rows(
            lookbackSession,
            step.start,
            step.dy,
            step.dx,
            step.flags,
            step.flickerOffset,
            step.flickerGain,
          );
          if (step.backState) {
            keepBackState(step.backState);
            lookbackFeed?.backState(lookbackSession, step.backState);
          }
        }
        if (wasComplete && !record.complete)
          runHistory?.log({
            frame: step.start,
            kind: 'gap',
            detail: 'A batch arrived out of order: the run record is incomplete',
          });
        setProcessed(step.start + step.count);
        speed.driveCurve(step.start + step.count);
        const rate = meter.record(clock(), step.count);
        if (step.previews) {
          offerPreviews(step.previews, rate);
          maxAcc.add(step.previews.output, step.flags[step.count - 1]);
        }
        if (clock() - maxShownAt >= MAX_SHOW_MS) showMax();
        setFps(rate);
        const t = step.timings;
        framesDone += step.count;
        if (runHistory) {
          const end = step.start + step.count;
          const lag =
            step.cells && step.cells.discovering ? Math.max(0, end - step.cells.slowFrame) : null;
          const perFrame =
            (t.readMs + t.preprocessMs + t.motionMs + t.otherMs + t.traceMs) / step.count;
          runHistory.batch(step, rate, perFrame, lag);
        }
        if (step.cells) workReadout.noteForwardDrops(step.cells.droppedFrames);
        if (step.cells && cells) cells.onBatch(step.start, step.count, step.cells, t);
        totals = {
          readMs: totals.readMs + t.readMs,
          preprocessMs: totals.preprocessMs + t.preprocessMs,
          motionMs: totals.motionMs + t.motionMs,
          otherMs: totals.otherMs + t.otherMs,
          traceMs: totals.traceMs + t.traceMs,
        };
        const n = framesDone;
        setMotionBackend(step.motionBackend ?? null);
        workReadout.noteBatch(step.count, step.stageBusyMs, t);
        if (step.stageBusyMs) {
          busyTotals = step.stageBusyMs.map((v, i) => (busyTotals[i] ?? 0) + v);
          setStageBusy(busyTotals.map((v) => v / n));
        }
        setStageMs({
          readMs: totals.readMs / n,
          preprocessMs: totals.preprocessMs / n,
          motionMs: totals.motionMs / n,
          otherMs: totals.otherMs / n,
          traceMs: totals.traceMs / n,
        });
        if (step.live) {
          const end = step.start + step.count;
          const point: LivePoint = {
            ...step.live,
            frame: end,
            lagFrames: Math.max(0, step.live.received - step.live.dropped - end),
            t: clock(),
          };
          livePoints.push(point);
          if (livePoints.length >= 2 * MAX_LIVE_POINTS)
            livePoints.splice(0, livePoints.length - MAX_LIVE_POINTS);
          runHistory?.liveCounters(point);
          setLive(point);
        }
        return;
      }
      case 'done':
        showMax();
        if (step.projection) setDiscoverProjection({ ...step.projection, pass: 'discover' });
        if (lookbackSession && step.backState) {
          keepBackState(step.backState);
          lookbackFeed?.backState(lookbackSession, step.backState);
        }
        noteFinalInputs({ back: true });
        speed.endCurve();
        if (!exhausted) {
          exhausted = true;
          speed.endVisitHold();
          boundaryMonitor?.end();
          refreshBoundaryFlags(true);
          flushFlatField();
          setStatus('done');
        }
        return;
    }
  }

  /**
   * The frame engine's Final settle visit rate, visits per settle frame (`SETTLE.visitRate`; 0: none, visits
   * whenever a visit worker is free): `?debug&settlevisits=` sets it (measurement).
   */
  let settleVisits: number = SETTLE.visitRate;
  const settlePool = createSettlePoolControl({
    lookbackFeed,
    lookbackSession: () => lookbackSession,
    status,
    processed,
    paceRun: () => speed.paceRun(),
    paceFps: () => speed.paceFps(),
  });
  const { tellSettlePace } = settlePool;
  const speed = createSpeedControl({
    client,
    clock,
    status,
    processed,
    runHistory,
    identity: () => flat.identity?.(),
    lookbackFeed,
    tellSettlePace,
    floor: () => workReadout.floor(),
    runMaxFps: () => workReadout.runMaxFps(),
  });
  /**
   * The Speed block as a start paces it (`compute.speed` of the run's params): the Speed block's,
   * or Max on a live stream, whose input rate paces it (`paceRun`).
   */
  function ranSpeed(live: boolean): SpeedParams {
    const asked = untrack(speed.speedParams);
    return live ? { ...schemaDefaults().compute.speed } : asked;
  }
  const workReadout = createWorkReadout({
    clock,
    status,
    processed,
    runHistory,
    gatePace: speed.gatePace,
    paceStats: speed.paceStats,
    visitMaxFps: speed.visitMaxFps,
    needRate: () => runLookback?.rate ?? lookbackRateUsed(lookback(), lookbackRate()),
  });
  // Registration order is evaluation order within one status: the floor and the work readout
  // read the visit hold before the visit governor updates it.
  cells?.onStatus(workReadout.onStatus);
  cells?.onStatus(workReadout.onBirths);
  cells?.onStatus(speed.onVisitStatus);

  function pump(): void {
    while (
      status() === 'running' &&
      !exhausted &&
      inFlight < (client.maxInFlight ?? MAX_IN_FLIGHT)
    ) {
      const gen = generation;
      inFlight++;
      client
        .stepPipeline()
        .then((step) => {
          if (gen === generation) handle(step);
        })
        .catch((err: unknown) => {
          if (gen !== generation) return;
          const message = errMsg(err);
          setError(message);
          setStatus('error');
          runHistory?.log({ frame: processed(), kind: 'error', detail: message });
        })
        .finally(() => {
          if (gen !== generation) return;
          inFlight--;
          pump();
        });
    }
  }

  function reset(): void {
    // Before the flat field and the record go.
    stoppedReplay = currentReplay() ?? stoppedReplay;
    flatStore.reset();
    generation++;
    inFlight = 0;
    exhausted = false;
    framesDone = 0;
    speed.reset();
    if (lookbackSession) lookbackFeed?.reset(lookbackSession);
    lookbackSession = 0;
    setLookbackRun(false);
    setRepeatableRun(false);
    setRepeatableLost([]);
    setFactorRun(false);
    setFactorFileRun(false);
    setGpuFactorRun(false);
    record = new RunRecord();
    framesWithMissing = null;
    backStates = new Map();
    batchSession = 0;
    meter = new ThroughputMeter();
    totals = { ...ZERO_TIMINGS };
    workReadout.reset();
    setPlan(null);
    setSetup(null);
    setProcessed(0);
    playbackCtl.reset();
    maxAcc.reset();
    maxShownAt = -Infinity;
    setMaxSoFar(null);
    setKeepMask(null);
    setFps(0);
    setStageMs(ZERO_TIMINGS);
    busyTotals = [];
    setStageBusy([]);
    setMotionBackend(null);
    setError(null);
    livePoints = [];
    setLive(null);
    boundaryMonitor = null;
    boundaryLogged = new Map();
    setBoundaryFlags([]);
    cells?.reset(-1);
  }

  /** Start (or restart) the pipeline from frame 0. */
  async function start(): Promise<void> {
    reset();
    stoppedReplay = null;
    const gen = generation;
    setStatus('starting');
    setDiscoverProjection(null);
    // A curve's first step is the run's first target (the run record's "run start" row).
    speed.armCurve(0);
    const session = nextSession++;
    runSession = session;
    speed.beginRun(session);
    cells?.reset(session);
    compress?.reset(session);
    try {
      if (workersReady) {
        await workersReady();
        if (gen !== generation) return;
      }
      // Flat field: a stored map of this device (if any) is in force from the first processed frame.
      const spatial = spatialBinningOf(mergeLayers(options.paramsLayer ?? {}, params.requested()));
      const { useFlat, read } = flatStore.begin(session, spatial);
      const rec = read ? await read : null;
      if (gen !== generation) return;
      const seed = flatStore.seed(rec);
      const live = flat.identity?.()?.live === true;
      // The microscope this session's recording names (the lowest settings layer, `detected:<id>`).
      const id = flat.identity?.();
      params.setDetected(
        detectScope(
          id
            ? {
                ...(id.device ? { device: id.device } : {}),
                ...(id.liveName ? { liveName: id.liveName } : {}),
                ...(id.live ? { live: true } : {}),
              }
            : null,
        ),
      );
      // The layers under this start's settings: the caller's, then the project's, preset, file, edits.
      let baseLayer = mergeLayers(options.paramsLayer ?? {}, params.requested());
      // A seeded or Apply run (`seed.from`): its source is read now, before anything starts.
      const seedAsk = live ? null : seedRequest(baseLayer as Record<string, unknown>);
      let seedPlan: PreparedSeed | null = null;
      /** The source's cell diameter, taken because none was asked for (null: not taken). */
      let seedDiameter: number | null = null;
      if (seedAsk) {
        if (!seeds) throw new Error('Seed footprints cannot be read here.');
        seedPlan = await seeds.prepare(seedAsk);
        if (gen !== generation) return;
        // The recording's size (the flat field's identity of it), binned as this run's frames.
        const recording = flat.identity?.();
        if (recording) {
          const [w, h] = binnedSize(recording.width, recording.height, spatial);
          const refusal = seedGridRefusal(seedPlan.wire, w, h, spatial);
          if (refusal) throw new Error(refusal);
        }
        // The seed's expected cell diameter, unless one was asked for.
        const sc = (baseLayer as { scales?: Record<string, unknown> }).scales ?? {};
        const d = seedPlan.origin.sourceDiameterPx;
        if (d !== null && sc.cell_diameter_px == null && sc.cell_body_diameter_um == null) {
          // `cell_diameter_px` counts pixels of the recording as saved; the seed's are binned as
          // this run's (a seed on another grid is refused).
          baseLayer = mergeLayers(baseLayer, {
            scales: { cell_diameter_px: d * spatial },
          } as ParamsLayer);
          seedDiameter = d;
        }
      }
      setSeedRun(seedPlan);
      const applyRun = seedPlan?.request.apply === true;
      const rep = repeatableAsked(baseLayer, repeatableDebug) && !live;
      setRepeatableRun(rep);
      const joint = jointOf();
      let runPlan = factorRunPlan({
        live,
        factors: factors(),
        factorsFile: factorsFile(),
        factorsGpu: factorsGpu(),
        factorsDefault: factorsDefault() && compress !== undefined,
        compress: compressAsked() && compress !== undefined,
        discover: discover(),
        ...(joint ? { joint } : {}),
        streamed: streamed(),
      });
      // The storage check: a factor file run whose factors would not fit reads the file from
      // its start, every session of it.
      const shape = flat.identity?.();
      if (runPlan.compress !== null && runPlan.factorFile && shape) {
        const frames = joint?.frameCount ?? shape.frames;
        const reason =
          frames !== undefined && typeof navigator !== 'undefined' && navigator.storage?.estimate
            ? await factorStorageReason(
                { frames, width: shape.width, height: shape.height },
                () => navigator.storage.estimate(),
                compress?.heldBytes() ?? 0,
              )
            : null;
        if (gen !== generation) return;
        if (reason) runPlan = fileFromStart(reason);
      }
      if (runPlan.fileReason) compress?.skip(runPlan.fileReason);
      setFactorRun(runPlan.factorSettle);
      setFactorFileRun(runPlan.factorFile);
      setGpuFactorRun(runPlan.gpu === true);
      setCompressRun(runPlan.compress !== null);
      const pool = runPlan.compress
        ? poolForRun(flat.identity?.()?.live === true, compressPool())
        : null;
      setRunPool(pool);
      // Look-back (its workers and the Final settle): from this start on, if the source allows it,
      // whatever the Look-back level (`lookback.enabled` off is rate 0). An Apply run changes no
      // cell, so it has none. A live stream re-reads only the factors it compresses, so it has
      // look-back on the factor route only (`?factors=0`: none).
      const streamFactors = runPlan.factorSettle && runPlan.compress !== null;
      const lb =
        discover() &&
        !applyRun &&
        (!live || streamFactors) &&
        lookbackFeed?.begin(session, spatial) === true;
      runLevel = lb || runPlan.factorSettle ? finalSettleLevelSig() : FINAL_SETTLE_LEVEL_DEFAULT;
      const rate = lookbackRateUsed(lookback(), lookbackRate());
      runLookback = { level: lookbackLevelOf(lookback(), lookbackRate()), rate };
      // The run's params: the settings of this start over the caller's layer. The frame worker
      // resolves them against the recording; every worker is built from the result.
      const paramsLayer = runParamsLayer({
        lookback: lb,
        lookbackEnabled: lookback(),
        lookbackRate: lookbackRate(),
        factorSettle: runPlan.factorSettle,
        visitMode: untrack(speed.visitRateSetting) === 'auto' ? 'auto' : 'fixed',
        flatField: useFlat,
        finalSettleLevel: runLevel,
        findNewCells: discover(),
        // A live stream's Extract is decided by its source (none, or on its factors).
        extract: live ? true : untrack(extractAfterDiscover),
        qc,
        repeatable: rep,
        speed: ranSpeed(live),
        base: baseLayer,
      });
      // A cell body and spread that give a footprint out of range through the optics
      // refuses the run (the sheet holds Run; other starts land here).
      const diameterIssue = params.diameter(flat.identity?.()?.width ?? 0).issues[0];
      if (diameterIssue) throw new Error(diameterIssue.message);
      // What was asked for and is used; a value the app's own settings replaced is listed apart.
      const overridden = params.overridden(paramsLayer);
      let requested = params.requested() as Record<string, unknown>;
      const sources: Record<string, RequestSource> = { ...params.sources() };
      if (seedDiameter !== null) {
        requested = mergeLayers(
          requested as ParamsLayer,
          {
            scales: { cell_diameter_px: seedDiameter },
          } as ParamsLayer,
        ) as Record<string, unknown>;
        sources['/scales/cell_diameter_px'] = 'seed';
      }
      for (const ptr of Object.keys(overridden)) {
        requested = deleteAt(requested, ptr);
        delete sources[ptr];
      }
      setRunRequest({
        requested,
        sources,
        overridden,
        ignored: params.unknown().map((u) => u.pointer),
      });
      if (lb) {
        lookbackSession = session;
        // Without an estimator this session, the flat-field input is final from the start.
        finalInputs = { back: false, flat: !useFlat, sent: false };
        setLookbackRun(true);
        const flatLatest = flatStore.flatFieldMap();
        // The map in force from the run's first frame (a stored one), as map 0.
        if (flatLatest) lookbackFeed!.flatField(session, flatLatest, 0);
        // The target before the run's init (the slow worker keeps it across runs).
        tellSettlePace();
      }
      // Discover's look-back reads the factors this run compresses (a recording on the factor
      // route, or a live stream); without them it reads the file.
      const lbFactors =
        lb && (runPlan.factorFile || runPlan.factorSettle) && runPlan.compress !== null;
      if (lbFactors) lookbackFeed!.discoverFactors?.(session);
      // The slow worker places the seed with the run's first batch (it reads the frames then).
      // Without Find new cells the seed's cell set is frozen (only refined), as for Apply.
      if (seedPlan) seeds!.send(session, { ...seedPlan.wire, frozenSet: !discover() });
      const p = await client.startPipeline(
        { ...options, paramsLayer, flatField: useFlat },
        {
          session,
          discover: discover() || seedPlan !== null,
          ...(seedPlan ? { seeded: true } : {}),
          ...normalizeRunCells({
            lookback: lb,
            lookbackFactors: lbFactors,
            factorSettle: runPlan.factorSettle,
            factorFile: runPlan.factorFile,
            settleFraction: FINAL_SETTLE_LEVELS[finalSettleLevelSig()].fraction,
            // The Discover visit rate's schedule sets the cap and the target (recordings and live
            // streams alike); `?debug&visitrate=off` sends none.
            ...(discover() &&
            !applyRun &&
            visitRateCap(visitRateMode(untrack(speed.visitRateOff), false)) > 0
              ? { visitSchedule: untrack(speed.visitRateSetting) === 'auto' ? 'auto' : 'fixed' }
              : {}),
            // The Final settle's visit rate (a recording's or a stream's settle; with visit workers).
            ...(discover() && !applyRun ? { settleVisitRate: settleVisits } : {}),
            repeatable: rep,
            repeatableFlat: rep && speed.paceFps() > 0,
          }),
          qc,
          residual: residual(),
          // Extract on factors replays no frames, so the export's FOV images come from Discover's.
          ...(runPlan.compress ? { projection: true } : {}),
          ...(forwardBuffers ? { forwardBuffers } : {}),
          ...(runPlan.compress
            ? {
                compress: true,
                ...(runPlan.compress !== 'plain' ? { compressTiling: runPlan.compress } : {}),
                ...(pool ? { compressPool: pool } : {}),
                ...(backlogCap !== undefined ? { compressBacklogCap: backlogCap } : {}),
                ...(frameExtract ? { compressFrameExtract: true } : {}),
                ...(runPlan.gpu ? { compressGpu: true } : {}),
                ...(runPlan.gpu && gpuCheck > 0 ? { compressGpuCheck: gpuCheck } : {}),
                ...(runPlan.gpuKeepOnWait ? { compressGpuKeepOnWait: true } : {}),
              }
            : {}),
        },
        undefined,
        seed ? { seed } : undefined,
      );
      if (gen !== generation) return;
      setPlan(p);
      // The run's frame rate (the recording's, or the override): every time on the run's
      // readouts converts at it.
      const run = parseRunParams(p.params);
      flatStore.setSchedule(run.engine.fps, run.engine.flat_field.first_frames);
      cells?.setFps(run.engine.fps);
      // The look-back workers build their motion corrector and trace engines from the run's params.
      if (lb) lookbackFeed!.params(session, p.params);
      // Joint run with the session fix: judge each boundary (observers only).
      if (p.sessionFix && p.boundaries.length > 0)
        boundaryMonitor = new BoundaryMonitor({
          boundaries: p.boundaries,
          frames: p.frameCount,
          fps: run.engine.fps,
        });
      runHistory?.reset({
        fps: run.engine.fps,
        live: flat.identity?.()?.live === true,
        frameCount: p.frameCount,
        // What is started now: 3 fast stages, the slow worker, the look-back worker; the visit
        // workers and a settle pool are added when the first work reading counts them.
        workers: 4 + (lookbackRun() ? 1 : 0),
      });
      if (beforeFrames) {
        await beforeFrames();
        if (gen !== generation) return;
      }
      workReadout.start();
      setStatus('running');
      syncFramePreview(0);
      // An Apply run makes no visits: the speed control treats it as a run without Discover.
      speed.startRun(discover() && !applyRun, flat.identity?.()?.live === true);
      pump();
    } catch (err) {
      if (gen !== generation) return;
      setError(errMsg(err));
      setStatus('error');
    }
  }

  function pause(): void {
    if (status() !== 'running') return;
    setStatus('paused');
    playbackCtl.pause();
    speed.pause();
    runHistory?.log({ frame: processed(), kind: 'pause', detail: 'Paused' });
  }

  function resume(): void {
    if (status() !== 'paused') return;
    // Answers to steps sent before the pause still arrive and count.
    setStatus('running');
    speed.resume();
    runHistory?.log({ frame: processed(), kind: 'resume', detail: 'Resumed' });
    pump();
  }

  /** Stop and free the worker-side pipeline (e.g. before opening another folder). */
  function stop(): void {
    const wasActive = status() !== 'idle';
    // The stopped run's pacing readouts stay, and its final one (flushed on stop) still lands.
    const keep = speed.takePaceReadout();
    reset();
    speed.restorePaceReadout(keep);
    setStatus('idle');
    if (wasActive) void client.stopPipeline().catch(() => {});
  }

  /**
   * End Discover at the frames processed so far (the rest of the recording is not
   * read): the slow loop publishes its final library and the run reports done.
   */
  async function finishEarly(): Promise<void> {
    const st = status();
    if (st !== 'running' && st !== 'paused') return;
    const gen = generation;
    try {
      await client.truncatePipeline?.();
    } catch (err) {
      if (gen !== generation) return;
      setError(errMsg(err));
      setStatus('error');
      return;
    }
    if (gen !== generation) return;
    if (status() === 'paused') setStatus('running');
    pump();
  }

  /** Ask for the residual preview or stop (applies to the running pipeline at once). */
  function setResidual(on: boolean): void {
    if (on === residual()) return;
    setResidualSignal(on);
    void client.setResidual?.(on).catch(() => {});
  }

  /** Turn cell discovery on or off (applies to the running pipeline at once). */
  function setDiscover(on: boolean): void {
    if (on !== discover() && (status() === 'running' || status() === 'paused'))
      runHistory?.log({
        frame: processed(),
        kind: 'setting',
        key: 'discover',
        from: discover() ? 'on' : 'off',
        to: on ? 'on' : 'off',
        detail: `Discovery ${on ? 'on' : 'off'}`,
        replay: false,
      });
    setDiscoverSignal(on);
    void client.setDiscovery?.(on).catch(() => {});
  }

  return {
    /** The current run's seed: its source and what was asked (null: none). */
    seedRun,
    /** Mean and max projections of the last finished Discover's frames, when it kept them (a run whose Extract may read factors). */
    discoverProjection,
    status,
    discover,
    setDiscover,
    /** The params asked for before a run (the setup page, a config file). */
    params,
    /** What the current run asked for and where each value came from (null: no run yet). */
    runRequest,
    /** Set the hook awaited before a run's first frame (null: none). */
    setBeforeFrames: (fn: (() => Promise<void>) | null) => {
      beforeFrames = fn;
    },
    /** The residual preview is being produced (the residual view is shown). */
    residual,
    /** `lookback.enabled` for the next Discover start (off: the Look-back level Off). */
    lookback,
    setLookback,
    /** Look-back frames per Discover frame for the next Discover start (`lookback.rate`). */
    lookbackRate,
    /** Set the look-back rate for the next Discover start (out of range: none set). */
    setLookbackRate,
    /**
     * Say whether the open project is a live stream: the source kind of the Look-back level's
     * default until the source has an identity.
     */
    setStreamOpened: (stream: boolean): void => {
      setStreamOpened(stream);
    },
    /** The Look-back level of the setting (`custom`: on at a rate no level has). */
    lookbackLevel: (): LookbackLevelOrCustom => lookbackLevelOf(lookback(), lookbackRate()),
    /**
     * Set the Look-back level for the next Discover start (look-back on at its rate); an unknown
     * value sets none, so the source kind's default applies.
     */
    setLookbackLevel(level: unknown): void {
      const l = lookbackLevel(level);
      setLookback(true);
      setLookbackRateSig(l === null ? null : lookbackLevelParams(l).rate);
    },
    /** The level the current run started with (the setting before any run); what the run record names. */
    runLookbackLevel: (): LookbackLevelOrCustom =>
      runLookback?.level ?? lookbackLevelOf(lookback(), lookbackRate()),
    /** The rate Discover's look-back ran at in the current run (the setting's before any run). */
    runLookbackRate: (): number =>
      runLookback?.rate ?? lookbackRateUsed(lookback(), lookbackRate()),
    /** Why the Look-back level is Off whatever the setting says (null: nothing forces it). */
    lookbackForcedOff,
    /** Hold the Look-back level at Off for every start (`?lookback=0`), `why` shown beside the setting. */
    forceLookbackOff(why: string): void {
      setLookbackForcedOff(why);
      setLookbackSig(false);
    },
    setFactors,
    /**
     * A recording may be a factor file run (`factorsFromPage`); `joint`: the open source's
     * sessions when it is a Joint run of several (null otherwise).
     */
    setFactorsFile(
      on: boolean,
      joint: () => { sessionStarts: readonly number[]; frameCount: number } | null,
    ): void {
      setFactorsFile(on);
      jointOf = joint;
    },
    /** A recording's factor file run compresses on the GPU (the default, `?factors=gpu`). */
    setFactorsGpu,
    setFactorsDefault,
    /** A live stream started now would run the Final settle and Extract on its factors after the last frame. */
    livePostProcessing: () =>
      factorRunPlan({
        live: true,
        discover: discover(),
        factors: factors(),
        factorsDefault: factorsDefault() && compress !== undefined,
        compress: compressAsked() && compress !== undefined,
      }).factorSettle,
    setCompressAsked,
    factorRun,
    factorFileRun,
    /** The current run compresses on the GPU (`FactorRunPlan.gpu`). */
    gpuFactorRun,
    /** The current run compresses its frames (a factor run or `?compress`). */
    compressRun,
    /** The page's compress pool widths (set once by the app; null: one worker). */
    setCompressPool,
    /** The current run's compress pool widths (null: one worker, or no compression). */
    runPool,
    /** `?debug&cbacklog=GB`: the cap on waiting window files, bytes (undefined: the default). */
    setCompressBacklogCap(bytes: number | undefined): void {
      backlogCap = bytes;
    },
    /** `?debug&fextract=0`: Extract on factors on rebuilt frames (measurement). */
    setFrameExtract(on: boolean): void {
      frameExtract = on;
    },
    /** `?debug&lbpoolmax`: the settle pool starts with Discover (measurement). */
    setPoolAtMax: settlePool.setPoolAtMax,
    /** `?debug&gpucheck=N`: windows of a GPU run the CPU compresses too (0: none). */
    setGpuCheck(windows: number): void {
      gpuCheck = windows;
    },
    // (Not `??`: `blocked()` returns null when look-back can run.)
    lookbackBlocked: () =>
      lookbackFeed ? lookbackFeed.blocked() : 'Look-back is not available here.',
    lookbackRun,
    /** `?debug&repeatable=0|1` (measurement): every start is (not) repeatable; null: the params decide. */
    setRepeatableDebug(on: boolean | null): void {
      repeatableDebug = on;
    },
    repeatableRun,
    /** Where the current repeatable run lost its guarantee in the frame worker (empty: nowhere). */
    repeatableLost,
    /** How much of the final settle pass is read (Thorough, Standard, Quick); the setting for the next Discover start. */
    finalSettleLevel: finalSettleLevelSig,
    /** The level the current run started with (the selection before any run); what the run record names. */
    runFinalSettleLevel: () => runLevel ?? finalSettleLevelSig(),
    setFinalSettleLevel: (level: unknown) => setFinalSettleLevelSig(finalSettleLevel(level)),
    /**
     * The frame worker's pacing readouts (gate wait, lateness dropped, re-anchors) of the newest
     * gate run; null before the first readout of a run (a run that never had a target has none).
     * The stopped run's final readout stays until the next start.
     */
    paceStats: speed.paceStats,
    /**
     * Who is doing what, over the last second or so (the slow, visit and look-back workers, and in
     * `side` the compress workers); null until a second of data.
     */
    work: workReadout.work,
    /** A compress status's busy snapshot (`SideBusyMeter`), as it arrives. */
    noteSideBusy: workReadout.noteSideBusy,
    /** The open interval's work since the last reading (`WorkReadout.workPeek`; read it, don't track it). */
    workPeek: workReadout.workPeek,
    /** Measurement only: the slow worker's newest raw cumulative accounting (`?debug` adds `detail`, `stage`). */
    accounting: workReadout.accounting,
    /** The smart floor's `?debug` lines (value, which consumer sets it, confidence); empty before the first status. */
    floorLine: workReadout.floorLine,
    /** The floor for the Speed control's mark: `published` once measured, else the prior; refreshed about once a second. */
    floor: workReadout.floor,
    /** The fast loop's live estimate of its top speed, frames per second (0 until a batch has busy time). */
    maxFps: workReadout.maxFps,
    /**
     * The run's top speed as of the last `work` reading: the fast loop's, lowered to what the
     * visits allow while the visit rate holds the run. The Speed block's Max.
     */
    workMaxFps: workReadout.workMaxFps,
    /** The fast loop's own top speed as of the last `work` reading (the `?debug` readout). */
    workFastMaxFps: workReadout.workFastMaxFps,
    /** `workMaxFps` is set by the visits (the refinement rate), not by the fast loop. */
    workMaxVisitLimited: workReadout.workMaxVisitLimited,
    /** The run's top speed now, fps (0: not known); `workMaxFps` is its once-a-second copy. */
    runMaxFps: workReadout.runMaxFps,
    /** Read no faster than this many frames a second (0: off); applies to a running recording at once. */
    setPaceFps: speed.setPaceFps,
    /** The speed curve of Curve mode, as set (null: none); a signal. */
    speedCurve: speed.speedCurve,
    /**
     * Choose a speed curve (null: none). The run follows it from its start, or from the frame it is
     * chosen at mid-run; steps too short for the governor's ramp are merged at that point (not for
     * `normalize: false`, a replayed curve, which runs exactly as recorded).
     */
    setSpeedCurve: speed.setSpeedCurve,
    /** The Auto budget of Auto mode (extra time over a Max run, as a share; null: not Auto); a signal. */
    autoBudget: speed.autoBudget,
    /**
     * Choose Auto with a time budget (null: leave Auto). A run follows it from its start, or from
     * the frame it is chosen at mid-run. Replaces a curve.
     */
    setAutoBudget: speed.setAutoBudget,
    /** The Speed block's mode now (`max`, `fixed`, `curve`, `auto`); a signal. */
    speedMode: speed.speedMode,
    /** The value each Speed mode reads, remembered across modes; a signal. */
    speedChoice: speed.speedChoice,
    /** The Speed block as params (`compute.speed`); a signal. */
    speedParams: speed.speedParams,
    /**
     * Set one field of the Speed block as a params value (`source` names who set it in the run
     * record); the target changes only when the mode, or the value it reads, changes.
     */
    setSpeedParam: speed.setSpeedParam,
    /** What this run's Auto decided so far (null: not an Auto run), for the run record. */
    autoNow: speed.autoNow,
    /** The Auto time budget and how much of it Discover has used, s (null: not an Auto run, or not known yet). */
    autoBudgetUse: speed.autoBudgetUse,
    /** Called when Auto arms and after each decision it makes (the run record's copy). */
    onAutoChange: speed.onAutoChange,
    /** The curve the run follows after the minimum-step rule (null: none armed), with the steps merged; a signal. */
    armedCurve: speed.armedCurve,
    /** Install another policy (Auto) in place of the curve; `record` is kept in the run record. */
    armPolicy: speed.armPolicy,
    /** The curve this run is following (null: none), as the run record keeps it. */
    curveNow: speed.curveNow,
    /** Called when a curve takes over the target (at the run's start, or mid-run). */
    onCurveArmed: speed.onCurveArmed,
    /** The target speed now, frames per second (0: Max). */
    paceFps: speed.paceFps,
    /**
     * `?debug&visitrate=off|auto` (measurement): no visit cap and no hold, or the Auto schedule
     * instead of the fixed rate, from the next start.
     */
    setVisitRateSetting: speed.setVisitRateSetting,
    visitRateSetting: speed.visitRateSetting,
    /** `?debug&settlevisits=`: the Final settle's visit rate from the next start (0: none). */
    setSettleVisitRate(rate: number): void {
      settleVisits = Number.isFinite(rate) && rate > 0 ? rate : 0;
    },
    /** The Final settle's visit rate the next run starts with (0: none). */
    settleVisitRate: (): number => settleVisits,
    visitRateOff: speed.visitRateOff,
    /** This run's visit-rate mode (null: not a Discover run), the hold (fps; null: not held) and the newest window's visits per frame read. */
    visitMode: speed.visitMode,
    visitHold: speed.visitHold,
    visitAchieved: speed.visitAchieved,
    /** This run's schedule (`auto`, `fixed`; null: off or not a Discover run). */
    visitSchedule: speed.visitSchedule,
    /** The schedule's target in force, visits per frame (null: not reported yet), and new cells per visit. */
    visitTarget: speed.visitTarget,
    visitYield: speed.visitYield,
    /** The pace the frame gate is held to now (the user's target or the visit hold, whichever is lower; 0: Max). */
    gatePace: speed.gatePaceTracked,
    /** Called with the visit-rate summary as it changes and when Discover ends (the run record). */
    onVisitRate: speed.onVisitRate,
    /** The target speed as a signal (0: Max). */
    paceTarget: speed.paceTarget,
    paceFromUrl: speed.paceFromUrl,
    /** The target speed this run is paced at (0: Max, and always 0 for a live stream, which a target does not pace). */
    targetNow: speed.targetNow,
    /** Called with the new target speed, the frame reached and what set it, whenever `setPaceFps` runs (the run record's log). */
    onPaceChange: speed.onPaceChange,
    /** Called about once a second while the slow loop reports: the governor's limit, the Max estimate and the floor (the run record's log). */
    onWorkSample: workReadout.onWorkSample,
    /** The Final settle on the recording's factors begins: start the settle pool for it (`startFactorPool`). */
    startFactorPool: settlePool.startFactorPool,
    /** The final library is out: end a pool started for the Final settle (`endFactorPool`). */
    endFactorPool: settlePool.endFactorPool,
    /** Called once per run when its settle pool starts: the pool workers and the frame reached. */
    onPoolStart: settlePool.onPoolStart,
    smoothPlayback: playbackCtl.smoothPlayback,
    setResidual,
    /**
     * The view the FOV shows (null: none, or one that is not a frame of the batch, like the residual):
     * per-frame previews are asked for this one.
     */
    setPlayView: playbackCtl.setPlayView,
    /** Smooth playback on or off (default on; `?debug&smooth=0` turns it off for comparison). */
    setSmoothPlayback: playbackCtl.setSmoothPlayback,
    /** Frames waiting for display, dropped by skipping ahead, and shown; the view being previewed (measurement). */
    playbackStats: playbackCtl.playbackStats,
    /**
     * The frame on screen while playback lags the processed one (null otherwise: a run without
     * per-frame previews, a finished or paused queue), for views that should end where the video is.
     */
    displayedFrame: playbackCtl.displayedFrame,
    /** Record when each displayed frame changed (measurement; `?debug`). */
    setDisplayLog: playbackCtl.setDisplayLog,
    displayLog: playbackCtl.displayLog,
    plan,
    /** The current run's resolved params (null before its pipeline is ready). */
    runParams,
    /**
     * Whether the current run Extracts after Discover (`stages.extract` of its resolved params);
     * before a run's params are resolved, the setting for the next start.
     */
    extractRun: (): boolean => runParams()?.params.stages?.extract ?? extractAfterDiscover(),
    setup,
    processed,
    previews,
    /** The brightest each pixel has been in the run's Bg-removed previews (null: none yet). */
    maxSoFar,
    /** Discover's keep region so far, 1 = kept, `width * height` of the processed frame (null: none yet). */
    keepMask,
    fps,
    stageMs,
    stageBusy,
    motionBackend,
    error,
    /** The live source's counters after the newest batch, and the newest batches' (measurement scripts). */
    live,
    livePoints: () => livePoints,
    /** The run's history over stream time (absent in tests that do not pass one). */
    runHistory: () => runHistory ?? null,
    /** The online sensor flat field: the setting (applies at the next start), status, and newest map. */
    flatEnabled,
    setFlatEnabled: flatStore.setFlatEnabled,
    flatField: flatStore.flatField,
    flatFieldMap: flatStore.flatFieldMap,
    /** Write the newest map to the per-device cache now (the run end does it too). */
    flushFlatField,
    /** What Discover recorded per frame (motion shifts and flicker) so far. */
    record: () => record,
    /** Frames Discover's trace solve met with a non-finite pixel (null: not counted). */
    framesWithMissing: () => framesWithMissing,
    /**
     * What the newest run leaves for replaying its frames (the factors inspector's Raw view): the
     * current run's, or after `stop` the stopped run's until the next start (null: none).
     */
    replayInputs: (): RunReplayInputs | null => currentReplay() ?? stoppedReplay,
    /** Joint: Discover's session-boundary health flags, one per boundary reached (`boundary-flags.ts`). */
    boundaryFlags,
    finishEarly,
    /** Steps currently requested from the worker (for tests). */
    inFlight: () => inFlight,
    start,
    pause,
    resume,
    togglePause: () => (status() === 'running' ? pause() : resume()),
    stop,
  };
}

export type PipelineStore = ReturnType<typeof createPipelineStore>;
