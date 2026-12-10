/**
 * The work readout on the main thread, for the pipeline store: work shares (`lib/work-meter.ts`)
 * from the slow worker's accounting once a second and the fast loop's live estimate of its top
 * speed. Instrumentation only: nothing here sets the pace.
 */
import { createSignal, untrack, type Accessor } from 'solid-js';
import type { PaceStats } from './frame-pacer.ts';
import type { StageTimings } from './pipeline-types.ts';
import type { RunHistory } from './run-history.ts';
import type { WorkSample } from './run-provenance.ts';
import { SideBusyMeter, type BusySnapshot, type SideSource } from './side-busy.ts';
import {
  BirthRate,
  MaxFpsEstimator,
  StageBusyMeter,
  WorkRater,
  type WorkRates,
  type WorkStatus,
} from './work-meter.ts';
import type { SlowStatus } from '../workers/slow-types.ts';

/** Shortest interval shown, ms (the last one closed at Discover's end, an open one peeked at): shorter ones are too noisy. */
const TAIL_MIN_MS = 200;

/** The run record's work samples come at most this often, ms of the slow worker's wall clock. */
const SAMPLE_MS = 1000;

/** What the work readout reads from the pipeline store and the pace control. */
export interface WorkReadoutDeps {
  clock: () => number;
  status: Accessor<string>;
  processed: Accessor<number>;
  runHistory?: RunHistory;
  /** The gate's target this run is paced at (0: full speed). */
  targetNow: () => number;
  /** The frame worker's newest pacing readout. */
  paceStats: Accessor<PaceStats | null>;
}

/** Work shares and the top-speed estimate of the current run. */
export function createWorkReadout(deps: WorkReadoutDeps) {
  const { clock, status, processed, runHistory, targetNow, paceStats } = deps;
  /** Told about the work about once a second (the run record's log). */
  const workSampleListeners: ((s: WorkSample) => void)[] = [];
  /** Frames the fast loop did not forward to the slow loop, as of the last batch (this run). */
  let forwardDrops: number | null = null;
  /** Batches the fast loop waited for a forward buffer, and the wait, ms, as of the last batch (this run). */
  let forwardWaits: number | null = null;
  let forwardWaitMs: number | null = null;
  const workRater = new WorkRater();
  const maxFpsEstimator = new MaxFpsEstimator();
  const stageBusyMeter = new StageBusyMeter();
  const sideBusyMeter = new SideBusyMeter();
  const birthRate = new BirthRate();
  const [work, setWork] = createSignal<WorkRates | null>(null);
  const [maxFps, setMaxFps] = createSignal(0);
  /** The fast loop's top speed as of the last `work` reading (the readout rebuilds once a second). */
  const [workMaxFps, setWorkMaxFps] = createSignal(0);
  /** The slow worker's wall clock at the last work sample, ms (null: none yet this run). */
  let lastSampleMs: number | null = null;
  /** Measurement only: the slow worker's newest raw accounting (cumulative; `__cala.pipeline.accounting()`). */
  let lastAccounting: WorkStatus | null = null;
  /** The first reading after Discover's last frame has been written to History (once per run). */
  let tailClosed = false;

  /** A slow-loop status: the accounting, the work shares and the top speed. */
  function onStatus(st: SlowStatus): void {
    if (!st.accounting) return;
    lastAccounting = st.accounting;
    // The rater's first snapshot opens the first reading's interval (History's work plot starts there).
    if (untrack(status) !== 'done') runHistory?.workOpen();
    const wall = st.accounting.wallMs;
    if (lastSampleMs === null || wall - lastSampleMs >= SAMPLE_MS) {
      lastSampleMs = wall;
      // The run record's log: once a second at most, and only for Discover's own run.
      if (workSampleListeners.length > 0 && (st.run ?? 1) === 1) {
        const ps = untrack(paceStats);
        const sample: WorkSample = {
          frame: untrack(processed),
          maxFps: maxFpsEstimator.estimate() || null,
          running: untrack(status) !== 'done',
          counters: {
            processed: untrack(processed),
            observed: st.accounting.observedFrames ?? null,
            forwardDrops,
            forwardWaits,
            forwardWaitMs,
            ...(st.repeatable
              ? {
                  barrierWaits: st.repeatable.barrierWaits,
                  barrierWaitMs: st.repeatable.barrierWaitMs,
                }
              : {}),
            ...(st.lookback?.earned !== undefined
              ? {
                  lookbackEarned: st.lookback.earned,
                  lookbackHanded: st.lookback.requested,
                }
              : {}),
            paceLateMs: ps?.lateMs ?? null,
            paceReanchors: ps?.reanchors ?? null,
            lookbackSource: st.lookback?.source ?? null,
          },
        };
        for (const cb of workSampleListeners) {
          try {
            cb(sample);
          } catch {
            // Observers only.
          }
        }
      }
    }
    // After Discover's last frame the first reading closes early (at least `TAIL_MIN_MS`), so the
    // work plot reaches the end of the recording; it holds the slow loop's catch-up and the start
    // of the Final settle, each in its own kind.
    const done = untrack(status) === 'done';
    const tail = done && !tailClosed;
    const rates = workRater.push(st.accounting, tail ? TAIL_MIN_MS : undefined);
    if (!rates) return;
    const stages = stageBusyMeter.take(clock());
    if (stages) rates.fast = { stages };
    const side = sideBusyMeter.take(clock());
    if (side && side.compress.length > 0) rates.side = side;
    setWork(rates);
    // Likewise "max now": the fast loop is idle after the last frame, so the estimate only decays.
    if (untrack(status) !== 'done') {
      setWorkMaxFps(maxFpsEstimator.estimate());
    }
    // Not after Discover's last frame, but for the tail (stream time stands still; see `RunHistory.work`).
    if (tail) {
      // Only the work by kind: the target and the top speed were let go at the last frame.
      tailClosed = true;
      runHistory?.work(rates, maxFpsEstimator.estimate(), true);
    } else if (!done) {
      // The history's series is the fast loop's own top speed (`fast_max_fps`).
      runHistory?.work(rates, maxFpsEstimator.estimate());
      runHistory?.target(targetNow());
    }
  }

  /** A slow-loop status: the births per frame for History. */
  function onBirths(st: SlowStatus): void {
    const births = birthRate.push(st.frame, st.counters.adds);
    if (births !== null && untrack(status) !== 'done') runHistory?.births(st.frame, births);
  }

  /** A batch of `count` frames: the top-speed estimate and the stage busy times. */
  function noteBatch(count: number, stageBusyMs: number[] | undefined, t: StageTimings): void {
    setMaxFps(
      maxFpsEstimator.record(
        count,
        stageBusyMs ?? [t.readMs + t.preprocessMs + t.motionMs + t.otherMs + t.traceMs],
      ),
    );
    if (stageBusyMs) stageBusyMeter.record(stageBusyMs);
  }

  /**
   * The open interval's work, from the last reading to the newest slow status (at least
   * `TAIL_MIN_MS` long), without closing it; null unless Discover is running. Lets a plot reach
   * the playhead between readings; nothing is written to History.
   */
  function workPeek(): WorkRates | null {
    if (untrack(status) !== 'running' || !lastAccounting) return null;
    const rates = workRater.peek(lastAccounting, TAIL_MIN_MS);
    if (!rates) return null;
    const stages = stageBusyMeter.peek(clock());
    if (stages) rates.fast = { stages };
    return rates;
  }

  /** A run starts or stops: every meter and readout is cleared. */
  function reset(): void {
    forwardDrops = null;
    forwardWaits = null;
    forwardWaitMs = null;
    tailClosed = false;
    lastAccounting = null;
    workRater.reset();
    lastSampleMs = null;
    stageBusyMeter.reset();
    sideBusyMeter.reset();
    birthRate.reset();
    maxFpsEstimator.reset();
    setWork(null);
    setMaxFps(0);
    setWorkMaxFps(0);
  }

  return {
    onStatus,
    onBirths,
    noteBatch,
    reset,
    /**
     * Frames the fast loop did not forward to the slow loop, and the batches that waited for a
     * forward buffer with the wait (ms), as of the batch just in.
     */
    noteForward(drops: number, waits: number, waitMs: number): void {
      forwardDrops = drops;
      forwardWaits = waits;
      forwardWaitMs = waitMs;
    },
    /** The run's stages begin: the stage and side busy meters' clocks start now. */
    start(): void {
      stageBusyMeter.start(clock());
      sideBusyMeter.start(clock());
    },
    /** A compress status's busy snapshot, as it arrives. */
    noteSideBusy(source: SideSource, snap: BusySnapshot): void {
      sideBusyMeter.push(source, snap, clock());
    },
    work,
    workPeek,
    /** Measurement only: the slow worker's newest raw cumulative accounting. */
    accounting: (): WorkStatus | null => lastAccounting,
    maxFps,
    /** The fast loop's top speed as of the last `work` reading, fps (0: not known). */
    workMaxFps,
    /** Called about once a second while the slow loop reports. */
    onWorkSample: (cb: (s: WorkSample) => void) => {
      workSampleListeners.push(cb);
    },
  };
}

/** The pipeline store's work readout. */
export type WorkReadout = ReturnType<typeof createWorkReadout>;
