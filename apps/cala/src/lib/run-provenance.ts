/**
 * The run record: everything needed to know exactly how a processing run was
 * made and to reproduce it. It is folded into the run file (`run-file.ts`):
 * its `params` block becomes the run file's `config`, its stages and input the
 * run file's `stages` and `inputs`, and the rest its `record` block, saved in
 * `calab-run.json` and as `meta_json.run` in every `cala-export.npz`.
 * Documented in docs/run-record.md.
 *
 * Three parts:
 *
 * - `buildRunRecord` is pure: it turns plain data into the document, so the
 *   layout is unit-tested without a browser.
 * - `RunTrace` collects the few things only the run itself can tell
 *   afterwards (when the target speed changed, when the final settle ran).
 * - `gatherRunRecord` reads the live stores and calls the builder.
 *
 * Privacy: no IP address, user identity or file path outside the recording's
 * own file names goes in. A `?live=` URL (a host) is never recorded, only
 * that the flag was present. Nothing here is sent anywhere (no analytics).
 *
 * Extending: the `slots` block holds clearly named places for the Speed
 * control's data (`WORK_SLIDER_SLOTS`). A slot is
 * `null` until its feature fills it; add fields under the slot, and bump
 * `RUN_RECORD_VERSION` only when an existing field changes meaning.
 */
import { binnedSize, psfRecord, spatialBinningOf, type RunParams } from './run-params.ts';
import {
  APPLY_LAG_FRAMES,
  FLAT_APPLY_LAG,
  VISIT_APPLY_LAG_FRAMES,
  VISIT_SLOTS,
} from './apply-barrier.ts';
import type { VisitRateSummary } from './visit-rate.ts';
import type {
  LookbackSourceCounts,
  SettleVisits,
  SettleWindows,
} from '../workers/lookback-types.ts';
import type { SettleEngine } from '../params/cala-params.d.ts';
import { FINAL_SETTLE_LEVELS, type FinalSettleLevel } from './settle.ts';
import { LOOKBACK_LEVELS, type LookbackLevel } from './lookback-level.ts';
import type { StageRun } from './run-stages.ts';
import type { QcBasis } from './qc-view.ts';
import { stageMeta } from './export.ts';
import { frameTimesFallbacks, type FrameTimesFallback } from './frame-times-fallback.ts';
import { urlFlags } from './page-flags.ts';
import { FLOOR_LADDER, type FloorInputs } from './speed-floor.ts';
import { SPEED_SCALE } from './speed-track.ts';
import { median } from './stats.ts';
import type { SpeedCurve } from './speed-schedule.ts';
import type { AutoDecision } from './speed-auto.ts';
import type { RunKeep } from './run-record.ts';
import type { SlowKeepCounters } from '../workers/slow-types.ts';

/** Bump when an existing field changes meaning (adding fields does not). */
export const RUN_RECORD_VERSION = 2;

/**
 * Named places for the Speed control's data. A slot is `null` until its feature
 * fills it; the record always has them so a reader can tell "not run" from
 * "not recorded".
 */
export const WORK_SLIDER_SLOTS = [
  /** The Speed track the run was made with (scale and the floor's ladder); the position over the run is `target_speed.changes`. */
  'slider_schedule',
  /** A speed curve (target speed over stream time) and how it was chosen. */
  'curve_schedule',
  /** The smart floor over the run: its first value, each published change, and the last inputs. */
  'floor_estimate',
  /** Decisions an automatic mode made (what, when, why). */
  'auto_decisions',
  /** Auto's time budget: the extra time over a Max run, as a share (1 is +100 %). */
  'auto_extra_time_share',
] as const;
export type WorkSliderSlot = (typeof WORK_SLIDER_SLOTS)[number];

// ---- Machine ----

/** The GPU adapter class only (no device or driver strings). */
export interface GpuInfo {
  vendor: string;
  architecture: string;
}

export interface BrowserInfo {
  /** Brand and major version, e.g. `Chromium 142`. */
  brands: { brand: string; version: string }[];
  platform: string | null;
}

export interface MachineContext {
  hardware_concurrency: number | null;
  device_memory_gb: number | null;
  browser: BrowserInfo;
  /** The adapter WebGPU offers (high-performance). Which backend actually ran is `runtime.motion_backend`. */
  gpu_adapter: GpuInfo | null;
  webgpu: boolean;
}

let gpuCache: GpuInfo | null = null;
/** WebGPU gave an adapter (its info may still be missing or blank). */
let gpuFound = false;
let gpuAsked: Promise<void> | null = null;

/**
 * Ask once, early, for the GPU adapter's class (the record is built
 * synchronously). Best effort: no WebGPU leaves it null. Call at app start; later calls
 * return the same answer.
 */
export function primeRunRecordContext(): Promise<void> {
  gpuAsked ??= askGpu();
  return gpuAsked;
}

async function askGpu(): Promise<void> {
  try {
    const gpu = (
      navigator as unknown as {
        gpu?: {
          requestAdapter(o?: {
            powerPreference?: string;
          }): Promise<{ info?: Partial<GpuInfo> } | null>;
        };
      }
    ).gpu;
    const adapter = gpu ? await gpu.requestAdapter({ powerPreference: 'high-performance' }) : null;
    gpuFound = adapter !== null;
    const i = adapter?.info;
    if (i) gpuCache = { vendor: i.vendor ?? '', architecture: i.architecture ?? '' };
  } catch {
    // No adapter information: recorded as null.
  }
}

/**
 * The GPU adapter as the Compute block names it: whether WebGPU gave one, and its class
 * (null: the browser gave none; blank strings: hidden by the browser). Resolves once asked.
 */
export async function gpuAdapterInfo(): Promise<{ found: boolean; info: GpuInfo | null }> {
  await primeRunRecordContext();
  return { found: gpuFound, info: gpuCache };
}

/** Test hook. */
export function resetRunRecordContext(): void {
  gpuCache = null;
  gpuFound = false;
  gpuAsked = null;
}

/** Browser brands from `userAgentData`, else a coarse name and major version from the user agent. */
export function browserInfo(nav: {
  userAgent?: string;
  platform?: string;
  userAgentData?: { platform?: string; brands?: { brand: string; version: string }[] };
}): BrowserInfo {
  const uad = nav.userAgentData;
  if (uad?.brands && uad.brands.length > 0)
    return {
      brands: uad.brands.map((b) => ({ brand: b.brand, version: b.version })),
      platform: uad.platform ?? null,
    };
  const ua = nav.userAgent ?? '';
  // Order matters: Edge and Chrome both say Chrome, Chrome and Safari both say Safari.
  const m =
    /(Edg)\/(\d+)/.exec(ua) ??
    /(Firefox)\/(\d+)/.exec(ua) ??
    /(Chrome)\/(\d+)/.exec(ua) ??
    /Version\/(\d+).*(Safari)/.exec(ua);
  const brands = !m
    ? []
    : m[1] === 'Edg'
      ? [{ brand: 'Edge', version: m[2] }]
      : m[2] === 'Safari'
        ? [{ brand: 'Safari', version: m[1] }]
        : [{ brand: m[1], version: m[2] }];
  return { brands, platform: nav.platform ?? null };
}

export function machineContext(): MachineContext {
  const nav = typeof navigator === 'undefined' ? undefined : navigator;
  const ext = nav as unknown as { deviceMemory?: number; gpu?: unknown } | undefined;
  return {
    hardware_concurrency: nav?.hardwareConcurrency ?? null,
    device_memory_gb: ext?.deviceMemory ?? null,
    browser: browserInfo(nav ?? {}),
    gpu_adapter: gpuCache,
    webgpu: ext?.gpu !== undefined,
  };
}

// ---- Time-stamped events only the run knows ----

export interface TargetSpeedChange {
  /** ISO time of the change. */
  at: string;
  /** Frame the run had processed when it changed. */
  frame: number;
  /** Target frames per second (0: Max, unpaced). */
  fps: number;
  /** What set it (`url`, `run start`, `slider`, ...). */
  source: string;
}

/** One published change of the smart floor (`FloorTracker.published`), with what the raw estimate rested on. */
export interface FloorChange {
  /** ISO time of the change. */
  at: string;
  /** Frame the run had processed when it changed. */
  frame: number;
  /** The published (ladder) floor, fps. */
  fps: number;
  /** The rate below which the slow loop sees every live frame, fps. */
  seeAllFps: number;
  /** Which user of spare compute sets the floor. */
  limiting: string;
  confidence: string;
  /** Each term's saturation rate, fps (null: not known or dropped). */
  terms: Record<string, number | null>;
}

/** The curve a run followed (the record's `curve_schedule` slot). */
export interface CurveRecord {
  /** The preset it started from (`custom` or `replay` otherwise). */
  preset: string;
  /** As set. */
  points: SpeedCurve['points'];
  /** As run: steps too short merged (equal to `points` for a replay). */
  effective_points: SpeedCurve['points'];
  /** The frame the curve took over at (0: from the start). */
  armed_at_frame: number;
}

/** What `RunTrace.noteSample` takes, once a second or so from the pipeline store while the slow loop reports. */
export interface WorkSample {
  /** Frame the run had processed. */
  frame: number;
  /**
   * The run's top speed as the Speed block shows it (Max), fps (null: not known yet): the fast
   * loop's, lowered to what the visits allow while the visit rate holds the run.
   */
  maxFps: number | null;
  /** The fast loop's own live estimate of its top speed, fps (null: not known; absent: as `maxFps`). */
  fastMaxFps?: number | null;
  /** The floor as the Speed control shows it. */
  floor: {
    fps: number;
    published: number | null;
    seeAllFps: number;
    limiting: string;
    confidence: string;
    terms: Record<string, number | null>;
  };
  /** The inputs the floor's raw estimate was last made from (null: none yet). */
  floorInputs: FloorInputs | null;
  /** The published floor changed with this reading. */
  floorChanged: boolean;
  /** Discover is still going (false once it ended, in the Final settle): the limit and Max counts stop. */
  running: boolean;
  /**
   * Cumulative counts of this Discover run, so the record keeps them after Extract
   * (the slow worker's accounting and the pacer's readouts belong to the run that is current).
   */
  counters: RunCounters;
}

/** What `work.realised` is made from: the run's cumulative counts as of the latest reading. */
export interface RunCounters {
  /** Frames Discover has processed. */
  processed: number;
  /** Live frames the slow loop has observed (null: not reported). */
  observed: number | null;
  /** Frames the fast loop did not forward to the slow loop. */
  forwardDrops: number | null;
  /** Batches the fast loop waited for a free forward buffer, and the wait, ms (null: not reported). */
  forwardWaits?: number | null;
  forwardWaitMs?: number | null;
  /** Batch ends the slow worker waited at its apply barrier, and the wait, ms (absent: not a frame-indexed run). */
  barrierWaits?: number;
  barrierWaitMs?: number;
  /** Discover's look-back frames earned at its rate and handed out (`LookbackStatus`; absent: no look-back). */
  lookbackEarned?: number;
  lookbackHanded?: number;
  /** Pacer: lateness dropped at re-anchors (ms) and the re-anchors (null: it never paced). */
  paceLateMs: number | null;
  paceReanchors: number | null;
  /** Discover's look-back frames by source (`LookbackStatus.source`; absent or null: no answer yet). */
  lookbackSource?: LookbackSourceCounts | null;
}

/** Floor rows and Max samples kept; past this the oldest half is thinned (every second one kept). */
export const RECORD_LIST_CAP = 2000;

/** Thin the oldest half of `rows` (keep every second one) once it is over `cap`; the newest stay whole. */
export function thinOldest<T>(rows: T[], cap = RECORD_LIST_CAP): T[] {
  if (rows.length <= cap) return rows;
  const half = rows.length >> 1;
  return [...rows.slice(0, half).filter((_, i) => i % 2 === 1), ...rows.slice(half)];
}

export interface SettleTimes {
  /** ISO time the final settle started and ended (null: not yet / not run). */
  started_at: string | null;
  ended_at: string | null;
}

/**
 * Collects what the stores do not keep: target speed changes and the final
 * settle's wall times. One per app; `reset()` at each Discover start.
 */
export class RunTrace {
  private speed: TargetSpeedChange[] = [];
  private settle: SettleTimes = { started_at: null, ended_at: null };
  private pool: { workers: number; frame: number; forFinal: boolean } | null = null;
  private floorStart: { fps: number; confidence: string } | null = null;
  private floorRows: FloorChange[] = [];
  private floorLast: FloorInputs | null = null;
  private maxSamples: number[] = [];
  private fastMaxSamples: number[] = [];
  private counts: RunCounters | null = null;
  private curveRec: CurveRecord | null = null;
  private autoRec: { extraTimeShare: number; decisions: AutoDecision[] } | null = null;
  private visitRec: VisitRateSummary | null = null;

  constructor(private readonly now: () => Date = () => new Date()) {}

  reset(): void {
    this.speed = [];
    this.settle = { started_at: null, ended_at: null };
    this.pool = null;
    this.floorStart = null;
    this.floorRows = [];
    this.floorLast = null;
    this.maxSamples = [];
    this.fastMaxSamples = [];
    this.counts = null;
    this.curveRec = null;
    this.autoRec = null;
    this.visitRec = null;
  }

  /** The Discover visit rate's summary as of now (the latest one is the record's). */
  noteVisitRate(s: VisitRateSummary | null): void {
    this.visitRec = s ? { ...s, hold_changes: s.hold_changes.map((c) => ({ ...c })) } : null;
  }

  visitRate(): VisitRateSummary | null {
    return this.visitRec
      ? { ...this.visitRec, hold_changes: this.visitRec.hold_changes.map((c) => ({ ...c })) }
      : null;
  }

  /** Auto armed or decided (the run's own copy: a later change of Speed must not lose it). */
  noteAuto(a: { extraTimeShare: number; decisions: readonly AutoDecision[] } | null): void {
    this.autoRec = a
      ? { extraTimeShare: a.extraTimeShare, decisions: a.decisions.map((d) => ({ ...d })) }
      : null;
  }

  auto(): { extraTimeShare: number; decisions: AutoDecision[] } | null {
    return this.autoRec
      ? {
          extraTimeShare: this.autoRec.extraTimeShare,
          decisions: this.autoRec.decisions.map((d) => ({ ...d })),
        }
      : null;
  }

  /** A speed curve took over the target (at the start or mid-run); the latest one is the record's. */
  noteCurve(c: CurveRecord | null): void {
    this.curveRec = c ? { ...c } : null;
  }

  curve(): CurveRecord | null {
    return this.curveRec ? { ...this.curveRec } : null;
  }

  /** The run's counts as of the last reading of Discover's run (null: none read). */
  counters(): RunCounters | null {
    return this.counts ? { ...this.counts } : null;
  }

  /**
   * One reading of the work and the floor. The first sets the floor's start value (usually the
   * prior); a published change adds a row; the Max estimates are kept
   * for the run's realised summary.
   */
  noteSample(s: WorkSample): void {
    this.floorStart ??= { fps: s.floor.fps, confidence: s.floor.confidence };
    if (s.floorInputs) this.floorLast = { ...s.floorInputs };
    if (s.floorChanged && s.floor.published !== null) {
      this.floorRows.push({
        at: this.now().toISOString(),
        frame: s.frame,
        fps: s.floor.published,
        seeAllFps: s.floor.seeAllFps,
        limiting: s.floor.limiting,
        confidence: s.floor.confidence,
        terms: { ...s.floor.terms },
      });
      this.floorRows = thinOldest(this.floorRows);
    }
    this.counts = { ...s.counters };
    if (!s.running) return;
    if (s.maxFps !== null && s.maxFps > 0) {
      this.maxSamples.push(s.maxFps);
      this.maxSamples = thinOldest(this.maxSamples);
    }
    const fast = s.fastMaxFps === undefined ? s.maxFps : s.fastMaxFps;
    if (fast !== null && fast > 0) {
      this.fastMaxSamples.push(fast);
      this.fastMaxSamples = thinOldest(this.fastMaxSamples);
    }
  }

  /** The floor over the run, or null when nothing was read. */
  floorEstimate(): {
    start: { fps: number; confidence: string };
    changes: FloorChange[];
    last_inputs: FloorInputs | null;
  } | null {
    if (!this.floorStart) return null;
    return {
      start: { ...this.floorStart },
      changes: this.floorRows.map((c) => ({ ...c, terms: { ...c.terms } })),
      last_inputs: this.floorLast ? { ...this.floorLast } : null,
    };
  }

  /** The median of the Max estimates read (the run's top speed, as shown), fps (null: none). */
  maxFpsMedian(): number | null {
    return median(this.maxSamples);
  }

  /** The median of the fast loop's own top-speed estimates, fps (null: none). */
  fastMaxFpsMedian(): number | null {
    return median(this.fastMaxSamples);
  }

  /**
   * The run's settle pool started with `workers` workers at `frame` (the first start counts);
   * `forFinal`: at Discover's end, for the Final settle on the factors (else with Discover,
   * under `?debug&lbpoolmax`).
   */
  notePoolStart(workers: number, frame: number, forFinal = false): void {
    this.pool ??= { workers, frame, forFinal };
  }

  /** The settle pool this run started (null: none). */
  poolStart(): { workers: number; frame: number; forFinal: boolean } | null {
    return this.pool ? { ...this.pool } : null;
  }

  /** The target speed becomes `fps` (0: Max). Repeats of the same value are not recorded again. */
  noteTargetSpeed(fps: number, frame: number, source: string): void {
    const last = this.speed[this.speed.length - 1];
    if (last && last.fps === fps) return;
    this.speed.push({ at: this.now().toISOString(), frame, fps, source });
  }

  /** The final settle is `running` (or finished: `done`); times are stamped on the first sight of each. */
  noteSettle(s: { running: boolean; done: boolean }): void {
    if (s.running && this.settle.started_at === null)
      this.settle.started_at = this.now().toISOString();
    if (s.done && this.settle.ended_at === null) {
      this.settle.started_at ??= this.now().toISOString();
      this.settle.ended_at = this.now().toISOString();
    }
  }

  targetSpeedChanges(): readonly TargetSpeedChange[] {
    return this.speed;
  }

  settleTimes(): SettleTimes {
    return { ...this.settle };
  }
}

// ---- The record ----

/** The final settle, as the slow worker reported it. */
export interface SettleSummary {
  /** Frames fed through the settle, of those planned. */
  fed: number;
  planned: number;
  /** Frames in the recording. */
  recording: number;
  /** The user stopped it early. */
  stopped_by_user: boolean;
  done: boolean;
  /** What it read (`factors`, or `file` after a switch; null: the recording, no factors in the run). */
  source?: 'factors' | 'file' | null;
  /** Look-back workers that served it (absent: not reported). */
  workers?: number;
  /** How it fed the slow loop: frame by frame, or one factor window at a time (absent: not reported). */
  engine?: SettleEngine;
  /** The window engine's windows by the route of their trace solve, and its sweeps (absent: the frame engine). */
  windows?: SettleWindows;
  /** Its tile visits on the visit workers (`SettleVisits`; absent without visit workers). */
  visits?: SettleVisits;
}

/** The Final settle's visits for the record (snake_case; per frame over the frames fed). */
function settleVisitsRecord(v: SettleVisits, fed: number): Record<string, number | null> {
  return {
    handed_out: v.handed,
    per_frame: fed > 0 ? v.handed / fed : null,
    paid_at_end: v.paidAtEnd,
    unpaid: v.unpaid,
    owed_max: v.owedMax,
    holds: v.holds,
    held_s: v.heldMs / 1000,
    starved: v.starved,
    final_round: v.finalRound,
  };
}

/** What a run realised, as against what was set Null where not known. */
export interface RealisedWork {
  /** Discover's frames over its wall time, fps. */
  achieved_fps_mean: number | null;
  /** Live frames the slow loop never observed (the fast loop ran ahead of it). */
  frames_missed_by_slow_loop: number | null;
  /** Frames the fast loop did not forward to the slow loop. */
  forward_drops: number | null;
  /**
   * What Discover waited on (the frame-indexed schedule; null: not reported): batches the fast
   * loop waited for a free forward buffer (the slow worker behind), and batch ends the slow worker
   * waited at its apply barrier for a visit or look-back answer, each with the wait, s.
   */
  waits?: {
    forward: { count: number; s: number } | null;
    barrier: { count: number; s: number } | null;
  };
  /**
   * Discover's need-driven look-back as delivered (null: look-back off or not reported): the
   * rate asked (`lookback.rate`), frames its observed frames earned at that rate, frames handed
   * out, and the frames handed out per observed Discover frame. Idle budget is not banked:
   * `earned - handed` is what no cell needed.
   */
  lookback_delivered?: {
    rate: number;
    earned: number;
    handed: number;
    discover_frames: number;
    per_frame: number | null;
  } | null;
  /** Lateness the pacer dropped at re-anchors, ms, and how often it re-anchored. */
  pace_late_ms: number | null;
  pace_reanchors: number | null;
  /**
   * Median of the live Max estimate, fps: the run's top speed as the Speed block showed it (with
   * the visit rate on, lowered to what the visits allow while they hold the run).
   */
  max_fps_median: number | null;
  /** Median of the fast loop's own top-speed estimate, fps (equal to `max_fps_median` with the visit rate off). */
  fast_max_fps_median?: number | null;
  /** Look-back and settle requests given up or failed, each with the stream frame the run had reached (every run, empty: none). */
  lookback_drops: { cause: 'lookback-timeout' | 'worker-failed'; frame: number }[];
  /**
   * Discover's look-back frames by source: `written` from the factor windows, `open` from the
   * compressor's quantized frames of the open window, `file` from the recording; `file_reason`
   * says why it read the recording from some request on (null: it never had to). Null: no
   * look-back answer.
   */
  lookback_source: {
    written: number;
    open: number;
    file: number;
    file_reason: string | null;
  } | null;
}

/**
 * The fixed work per Discover frame of a frame-indexed run (`work.per_frame`): every observed frame
 * earns `visit_rate` ordinary visits (the cap is the target, `visit_cap_ratio` 1) and `lookback_rate`
 * look-back frames, handed out at batch ends on `visit_slots` slots and `lookback_lanes` look-back
 * workers; a visit applies `visit_apply_lag_frames` and a look-back answer
 * `lookback_apply_lag_frames` after its hand-out; a flat-field map is in force `flat_apply_lag_frames`
 * after the batch that made it; the Final settle's visits go out on `settle_visit_slots` slots.
 * Constants of the schedule (`apply-barrier.ts`) or settings of the run, never of the machine.
 */
export interface PerFrameWork {
  visit_rate: number | null;
  visit_cap_ratio: number;
  visit_slots: number;
  lookback_rate: number;
  lookback_lanes: number;
  visit_apply_lag_frames: number;
  lookback_apply_lag_frames: number;
  flat_apply_lag_frames: number;
  settle_visit_slots: number;
}

/** `work.realised.lookback_delivered` from the run's counters (null: no look-back counted). */
export function lookbackDelivered(
  rate: number,
  n: RunCounters | null | undefined,
): RealisedWork['lookback_delivered'] {
  if (!n || n.lookbackEarned === undefined || n.lookbackHanded === undefined) return null;
  const frames = n.observed ?? null;
  return {
    rate,
    earned: n.lookbackEarned,
    handed: n.lookbackHanded,
    discover_frames: frames ?? 0,
    per_frame: frames && frames > 0 ? n.lookbackHanded / frames : null,
  };
}

/** `work.per_frame` of a frame-indexed run with visit target `visitRate` and look-back rate `lookbackRate`. */
export function perFrameWork(visitRate: number | null, lookbackRate: number): PerFrameWork {
  return {
    visit_rate: visitRate,
    visit_cap_ratio: 1,
    visit_slots: VISIT_SLOTS,
    lookback_rate: lookbackRate,
    lookback_lanes: 1,
    visit_apply_lag_frames: VISIT_APPLY_LAG_FRAMES,
    lookback_apply_lag_frames: APPLY_LAG_FRAMES,
    flat_apply_lag_frames: FLAT_APPLY_LAG,
    settle_visit_slots: VISIT_SLOTS,
  };
}

/** Why a run on the frame-indexed schedule is not repeatable (`settings.repeatable_result.lost`). */
export interface RepeatableLoss {
  /**
   * `barrier`: the fast loop dropped a batch, so the slow worker's apply barrier ended;
   * `late-libraries`: the fast loop adopted libraries after their stamped frame; `flat-field`: the
   * flat-field estimator failed, so its maps applied as they arrived; `worker-failed`: a look-back
   * or settle worker answered with an error or crashed (look-back or that settle worker is off for
   * the rest of the run). Records of older builds may also say `max` (the target was Max), `auto`
   * (Auto speed) or `lookback-timeout` (a request given up after its timeout); this build writes
   * none of them: the schedule holds at any speed and waits with no timeout.
   */
  cause:
    | 'max'
    | 'auto'
    | 'barrier'
    | 'late-libraries'
    | 'flat-field'
    | 'lookback-timeout'
    | 'worker-failed';
  /** Stream frame from which it applies (null: the whole run, or not known). */
  frame: number | null;
  /** How many (`late-libraries`). */
  count?: number;
}

/**
 * A frame-indexed run's outcome: `repeatable` false with the causes when it lost its guarantee.
 * The speed it ran at is not a cause.
 */
export function repeatableResult(o: {
  slow: {
    lateLibraries: number;
    lostAt: number | null;
    drops?: readonly { cause: 'lookback-timeout' | 'worker-failed'; frame: number }[];
  } | null;
  frameWorker: readonly { cause: 'flat-field'; frame: number }[];
}): { repeatable: boolean; lost: RepeatableLoss[] } {
  const lost: RepeatableLoss[] = [];
  if (o.slow?.lostAt != null) lost.push({ cause: 'barrier', frame: o.slow.lostAt });
  if ((o.slow?.lateLibraries ?? 0) > 0)
    lost.push({ cause: 'late-libraries', frame: null, count: o.slow!.lateLibraries });
  for (const d of o.slow?.drops ?? []) lost.push({ cause: d.cause, frame: d.frame });
  for (const e of o.frameWorker) lost.push({ cause: e.cause, frame: e.frame });
  return { repeatable: lost.length === 0, lost };
}

/** The Speed block's mode for a run: `stream` for a live source, else what was set. */
export function speedModeOf(o: {
  live: boolean;
  targetSpeed: readonly TargetSpeedChange[];
  /** A speed curve was set (`slots.curve_schedule`). */
  curve: boolean;
  /** An automatic mode took part (a change with source `auto`). */
  auto?: boolean;
}): 'max' | 'fixed' | 'curve' | 'auto' | 'stream' {
  if (o.live) return 'stream';
  if (o.auto || o.targetSpeed.some((c) => c.source === 'auto')) return 'auto';
  if (o.curve) return 'curve';
  return (o.targetSpeed[0]?.fps ?? 0) > 0 ? 'fixed' : 'max';
}

/** The Speed track as the run had it (the record's `slider_schedule` slot). */
export function sliderSchedule(): { scale: [number, number]; ladder: number[] } {
  return { scale: [SPEED_SCALE.lo, SPEED_SCALE.hi], ladder: [...FLOOR_LADDER] };
}

/** Everything `buildRunRecord` needs, as plain data. */
/** A source file: position in its folder (video order), name and size in bytes. */
export interface RecordFile {
  position: number;
  name: string;
  frames?: number;
  size?: number;
}

export interface RunRecordInput {
  createdAt: string;
  appVersion: string;
  /** Git commit of the build (null: not in the build) and whether the tree had uncommitted changes. */
  commit: string | null;
  gitDirty: boolean | null;
  engineVersion: string | null;
  /** `location.search`. */
  search: string;
  /** User-facing settings and their values, defaults included. */
  settings: Record<string, unknown>;
  /** Fixed engine tunables worth keeping (`BG_SETTLE`, `GOVERNOR`, `SETTLE`). */
  tunables?: Record<string, unknown>;
  /** The run's resolved params (`run-params.ts`; absent: no run started yet). */
  params?: {
    fingerprint: string;
    context: unknown;
    values: unknown;
    /** The values the user asked for (setup page, config file); every other value is a default. */
    requested?: Record<string, unknown>;
    /** JSON pointer → where each requested value came from (`ui`, `file:<name>`). */
    sources?: Record<string, string>;
    /** Asked for, but set by the app's own settings at the start: pointer → `{ asked, used }`. */
    overridden?: Record<string, unknown>;
    /** Pointers of loaded keys that are not params fields (never resolved). */
    ignored?: string[];
    /** The cell diameter in force: px, and whether it came from µm through the optics. */
    cell_diameter: unknown;
    /** The point-spread σ in force and its source (`psfRecord` in `run-params.ts`). */
    psf_sigma: unknown;
  };
  input: {
    label: string;
    live: boolean;
    frames: number | null;
    fps: number | null;
    /** The recording's frame as saved, px. */
    width: number;
    height: number;
    /** The frame every stage processed: the recording's binned by `settings.spatial_binning`, px. */
    processed_width: number;
    processed_height: number;
    bitDepth: number;
    /** A plain folder's files (a multi-session recording lists them per session). */
    files: RecordFile[];
    sessions: {
      index: number;
      name: string;
      start_frame: number;
      frames: number;
      fps: number | null;
      files: RecordFile[];
      /** Rows in the session's timeStamps.csv; null when it has none. */
      timestamp_rows: number | null;
      /** Warnings its files raised on opening (a cut file, dropped frames, a missing index). */
      warnings: string[];
    }[];
    /** Rows in a plain folder's timeStamps.csv; null when it has none (see `sessions` otherwise). */
    timestamp_rows: number | null;
    /** A plain folder's opening warnings (a multi-session recording lists them per session). */
    warnings: string[];
    /**
     * The sessions (or the plain folder) whose `timeStamps.csv` rows differ from the frames: the
     * export's frame times fall back to the frame rate for them. Empty when none does.
     */
    frame_times_fallback: FrameTimesFallback[];
    mode: string | null;
    /** Separate: the 0-based session this record belongs to. */
    session_index: number | null;
    fps_source: string | null;
  };
  /** What actually ran. */
  runtime: {
    motion_backend: string | null;
    flat_field: { enabled: boolean; reused_from_cache: boolean; key_source: string | null };
  };
  stages: readonly StageRun[];
  /** A Discover-only run (`stages.extract` off): Extract is listed as skipped. */
  extractSkipped?: boolean;
  settle: SettleSummary | null;
  settleTimes: SettleTimes;
  targetSpeed: readonly TargetSpeedChange[];
  /**
   * Work shape: look-back workers in the run (1 + the pool started), visit workers, and the work
   * per Discover frame (`perFrameWork`; null: not a frame-indexed run).
   */
  work: {
    pool: number | null;
    visit_workers: number | null;
    per_frame?: PerFrameWork | null;
  };
  /** What the run realised (null: not known); `work.realised`. */
  realised?: RealisedWork | null;
  /** The Discover visit rate: its floor, target and cap and what the run achieved (`work.visit_rate`; null: not a Discover run). */
  visitRate?: VisitRateSummary | null;
  /** Discover's mean processing rate over the run, frames per second (null: not known). */
  achievedFps: number | null;
  machine: MachineContext;
  /** The Speed control's slots (`WORK_SLIDER_SLOTS`); absent slots are written as null. */
  slots?: Partial<Record<WorkSliderSlot, unknown>>;
  /** The keep region (`keepRecord`; null: no run reported one). */
  keep?: KeepRecordInput | null;
}

/** What the run record's `keep` block is built from (`keepRecord`). */
export interface KeepRecordInput {
  /** Discover's keep region (stage C's reports, folded by `RunRecord`). */
  region: RunKeep;
  /** Frames Discover's, look-back's and Extract's trace solves met with a non-finite pixel (null: not counted). */
  framesWithMissing: { discover: number | null; lookback: number | null; extract: number | null };
  /** Cells the slow loop removed because their centre left keep, in all and by Joint session start (null: not known). */
  cellsDropped: number | null;
  sessionDrops: readonly { index: number; dropped: number }[];
}

/**
 * The run record's `keep` block: the final keep region (the pixels that held data in every frame
 * of Discover; Extract used it from frame 0), how it got there, and the evidence that no trace
 * solve met a missing sample. Bands are px of the processed frame.
 */
export function keepRecord(k: KeepRecordInput): Record<string, unknown> {
  const r = k.region;
  const band = (b: readonly number[]) => ({ top: b[0], bottom: b[1], left: b[2], right: b[3] });
  return {
    area_px: r.areaPx,
    fov_px: r.fovPx,
    fraction: r.fovPx > 0 ? r.areaPx / r.fovPx : null,
    bounds_px: band(r.bounds),
    updates: r.updates,
    last_update_frame: r.lastUpdateFrame,
    frames_with_missing: k.framesWithMissing,
    cells_dropped: k.cellsDropped,
    sessions: r.sessions.map((x) => ({
      index: x.index,
      start_frame: x.frame,
      area_px: x.areaPx,
      bounds_px: band(x.bounds),
      cells_dropped: k.sessionDrops.find((d) => d.index === x.index)?.dropped ?? 0,
    })),
  };
}

/** The stage row of a Discover-only run's skipped Extract (written, never in the stage log). */
export const EXTRACT_SKIPPED_STAGE = {
  stage: 'extract',
  outcome: 'skipped',
  started_at: null,
  ended_at: null,
  reason: 'Discover only: stages.extract is off',
} as const;

/** The run record document (snake_case JSON). */
export function buildRunRecord(i: RunRecordInput): Record<string, unknown> {
  const flags = urlFlags(i.search);
  const slots: Record<string, unknown> = {};
  for (const k of WORK_SLIDER_SLOTS) slots[k] = i.slots?.[k] ?? null;
  return {
    record_version: RUN_RECORD_VERSION,
    created: i.createdAt,
    software: {
      app: 'cala',
      app_version: i.appVersion,
      git_commit: i.commit,
      git_dirty: i.gitDirty,
      engine: 'calab_cala (WASM)',
      engine_version: i.engineVersion,
    },
    settings: i.settings,
    ...(i.tunables ? { tunables: i.tunables } : {}),
    ...(i.params ? { params: i.params } : {}),
    url_flags: flags,
    input: i.input,
    runtime: i.runtime,
    stages: [...i.stages.map(stageMeta), ...(i.extractSkipped ? [EXTRACT_SKIPPED_STAGE] : [])],
    keep: i.keep ? keepRecord(i.keep) : null,
    final_settle: {
      ...(i.settle
        ? {
            frames_fed: i.settle.fed,
            frames_planned: i.settle.planned,
            recording_frames: i.settle.recording,
            stopped_early_by_user: i.settle.stopped_by_user,
            done: i.settle.done,
            source: i.settle.source ?? null,
            lookback_workers: i.settle.workers ?? null,
            engine: i.settle.engine ?? null,
            windows_projected: i.settle.windows?.projected ?? null,
            windows_rebuilt: i.settle.windows?.rebuilt ?? null,
            crop_px: i.settle.windows?.cropPx ?? null,
            // The window engine's budget, made: sweeps over every tile after its windows, of those planned.
            window_sweeps: i.settle.windows?.sweeps ?? null,
            window_sweeps_planned: i.settle.windows?.sweepsPlanned ?? null,
            // The frame engine's visits per settle frame (0: none, visits whenever a worker is free;
            // null under the window engine, which has no rate) and what the pass made.
            visit_rate: i.settle.windows ? null : (i.settle.visits?.rate ?? null),
            visits: i.settle.visits ? settleVisitsRecord(i.settle.visits, i.settle.fed) : null,
          }
        : { frames_fed: null, stopped_early_by_user: null, done: false }),
      started_at: i.settleTimes.started_at,
      ended_at: i.settleTimes.ended_at,
    },
    target_speed: {
      /** Time-stamped; fps 0 is Max (unpaced). */
      changes: i.targetSpeed.map((c) => ({ ...c })),
    },
    work: {
      ...i.work,
      realised: i.realised ?? null,
      visit_rate: i.visitRate ?? null,
      achieved_fps: i.achievedFps,
    },
    machine: i.machine,
    slots,
  };
}

// ---- Gathering from the live stores ----

/** What `gatherRunRecord` reads; structural so tests need no stores. */
export interface RunRecordSources {
  appVersion: string;
  commit: string | null;
  gitDirty: boolean | null;
  /** The WASM engine's version, defined at build time (null: unknown). */
  engineVersion: string | null;
  search: string;
  now?: () => Date;
  trace: RunTrace;
  pipeline: {
    flatEnabled(): boolean;
    discover(): boolean;
    residual(): boolean;
    lookback(): boolean;
    /** Look-back actually ran in the current run (a blocked source or an Apply run has none). */
    lookbackRun?(): boolean;
    /** The current run is repeatable (`RunCells.repeatable`). */
    repeatableRun?(): boolean;
    /** Where the current repeatable run lost its guarantee in the frame worker. */
    repeatableLost?(): readonly { cause: 'flat-field'; frame: number }[];
    finalSettleLevel(): string;
    /** The Look-back level the run started with, as set (`LookbackLevelOrCustom`; `lookbackRun` says whether it ran). */
    lookbackLevel(): string;
    /** The rate Discover's look-back ran at (`lookback.rate`; 0 with `lookback.enabled` off). */
    lookbackRate(): number;
    paceFps(): number;
    smoothPlayback(): boolean;
    motionBackend(): string | null;
    flatField(): { reused: boolean; keySource: string | null };
    /** Discover's keep region so far (null: none reported). */
    keep?(): RunKeep | null;
    /** Frames Discover's trace solve met with a non-finite pixel (null: not counted). */
    framesWithMissing?(): number | null;
  };
  /** Frames the last Extract's trace solve met with a non-finite pixel (null: not counted). */
  extractFramesWithMissing?(): number | null;
  slowStatus(): {
    /** A repeatable run's barrier counters (`SlowStatus.repeatable`). */
    repeatable?: {
      lateLibraries: number;
      lostAt: number | null;
    };
    /** The keep region's counters (`SlowStatus.keep`). */
    keep?: SlowKeepCounters;
    /** Look-back and settle work dropped (`SlowStatus.drops`). */
    drops?: { cause: 'lookback-timeout' | 'worker-failed'; frame: number }[];
    lookback?: {
      settle?: {
        fed: number;
        total: number;
        recording: number;
        stopped: boolean;
        done: boolean;
        source?: 'factors' | 'file';
        workers?: number;
        engine?: SettleEngine;
        windows?: SettleWindows;
        visits?: SettleVisits;
      };
      settling?: boolean;
      source?: LookbackSourceCounts;
    };
  } | null;
  stageRuns(): readonly StageRun[];
  info(): {
    frameCount: number;
    fps: number | null;
    width: number;
    height: number;
    bitDepth: number;
    live?: unknown;
    fpsSource?: string;
    files: { name: string; frames: number }[];
    /** Rows in a plain folder's timeStamps.csv (null or absent: none). */
    timestampCount?: number | null;
    /** What opening a plain folder warned about (a multi-session recording keeps them per session). */
    warnings?: string[];
    sessions?: {
      index: number;
      name: string;
      startFrame: number;
      frameCount: number;
      fps: number | null;
      timestampRows?: number | null;
      warnings?: string[];
    }[];
  } | null;
  label(): string;
  /**
   * Sizes (bytes) of the source files: for a plain folder by name (unique in
   * a folder), for a multi-session recording per session by position (every
   * session names its files `0.avi`, `1.avi`, ...).
   */
  fileSizes(): ReadonlyMap<string, number>;
  sessionFiles(): { name: string; size: number }[][];
  /** The settle pool's size S on this machine (`settlePoolSize`; started or not), and visit workers. */
  lookbackPoolSize(): number;
  visitWorkers(): number;
  /** Read at each gather: it may depend on the run's params. */
  tunables?(): Record<string, unknown>;
  /** The current run's resolved params (null: none yet). */
  params?(): RunParams | null;
  /** What the current run asked for and the source of each value (null: none yet). */
  request?(): {
    requested: Record<string, unknown>;
    sources: Record<string, string>;
    overridden: Record<string, unknown>;
    ignored?: string[];
  } | null;
}

/** The record's `params` block of a run's resolved params (empty: none). */
function paramsOf(
  run: RunParams | null,
  request: {
    requested: Record<string, unknown>;
    sources: Record<string, string>;
    overridden: Record<string, unknown>;
    ignored?: string[];
  } | null,
): Pick<RunRecordInput, 'params'> {
  return run
    ? {
        params: {
          fingerprint: run.fingerprint,
          context: run.context,
          values: run.params,
          ...(request
            ? {
                requested: request.requested,
                sources: request.sources,
                overridden: request.overridden,
                ignored: request.ignored ?? [],
              }
            : {}),
          cell_diameter: run.engine.cell_diameter,
          psf_sigma: psfRecord(run.engine.psf_sigma, request?.sources),
        },
      }
    : {};
}

/** Settings that live in a panel rather than a store (`RunPanel`, the plan step). */
export interface RunRecordExtras {
  /** Joint or Separate (a recording of several sessions). */
  mode?: string;
  /** Separate: the 0-based session this record is for. */
  sessionIndex?: number;
  /** "Extract after Discover" (`stages.extract`); false: a Discover-only run, Extract skipped. */
  extractAfterDiscover?: boolean;
  /** Export only cells that pass QC (the Run tab's single export only; automatic runs export every session's QC-flagged cells). */
  passQcOnly?: boolean;
  slots?: Partial<Record<WorkSliderSlot, unknown>>;
  /**
   * Which QC the exports written with this record carry (`qc-view.ts` `QcBasis`; null: no QC),
   * written as `qc_basis`; omitted when not known (no export yet, or files of mixed bases).
   */
  qcBasis?: QcBasis | null;
}

/**
 * Discover's frames over its wall time (the last finished Discover run), frames
 * per second; null when none finished. Includes pauses and the final settle,
 * as the run took.
 */
export function achievedFps(runs: readonly StageRun[]): number | null {
  for (let k = runs.length - 1; k >= 0; k--) {
    const r = runs[k];
    if (r.stage !== 'discover' || !r.endedAt) continue;
    const s = (Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000;
    return s > 0 && r.frames > 0 ? r.frames / s : null;
  }
  return null;
}

/** The `keep` block's inputs from the run's sources (null: no keep region reported). */
function keepInput(
  src: RunRecordSources,
  slow: SlowKeepCounters | undefined,
): KeepRecordInput | null {
  const region = src.pipeline.keep?.() ?? null;
  if (!region) return null;
  return {
    region,
    framesWithMissing: {
      discover: src.pipeline.framesWithMissing?.() ?? null,
      lookback: slow?.lookbackFramesWithMissing ?? null,
      extract: src.extractFramesWithMissing?.() ?? null,
    },
    cellsDropped: slow?.cellsDropped ?? null,
    sessionDrops: slow?.sessionDrops ?? [],
  };
}

export function gatherRunRecord(src: RunRecordSources, extras: RunRecordExtras = {}) {
  const p = src.pipeline;
  const info = src.info();
  const st = src.slowStatus();
  const settle = st?.lookback?.settle;
  const sizes = src.fileSizes();
  const perSession = src.sessionFiles();
  const pool = src.trace.poolStart();
  const achieved = achievedFps(src.stageRuns());
  const n = src.trace.counters();
  const floor = src.trace.floorEstimate();
  // The settings hold what the run STARTED with; what changed after is `target_speed.changes`
  // (its first entry is the start value).
  const startFps = src.trace.targetSpeedChanges()[0]?.fps ?? p.paceFps();
  const auto = src.trace.auto();
  const speedMode = speedModeOf({
    live: info?.live !== undefined,
    targetSpeed: src.trace.targetSpeedChanges(),
    curve: src.trace.curve() !== null,
    auto: auto !== null,
  });
  const runParamsNow = src.params?.() ?? null;
  const spatial = runParamsNow ? spatialBinningOf(runParamsNow.params) : 1;
  const record = buildRunRecord({
    createdAt: (src.now ?? (() => new Date()))().toISOString(),
    appVersion: src.appVersion,
    commit: src.commit,
    engineVersion: src.engineVersion,
    gitDirty: src.gitDirty,
    search: src.search,
    settings: {
      // `input.spatial_binning` of the run's params (1: none, or no params resolved).
      spatial_binning: spatial,
      flat_field: p.flatEnabled(),
      discovery: p.discover(),
      residual_preview: p.residual(),
      lookback: p.lookback(),
      // Whether the run had look-back (its workers and the Final settle) at all, at any level:
      // not an Apply run, a live stream without factors or a source that cannot be re-read.
      lookback_ran: p.lookbackRun ? p.lookbackRun() : p.lookback(),
      // The level the run started with, like `lookback` (`lookback_ran` says whether it ran): the
      // one set, else the source kind's default level (`lookback` off reads as Off); the rate is
      // the one Discover's look-back ran at (0 with `lookback` off).
      lookback_level: p.lookbackLevel(),
      lookback_rate: p.lookbackRate(),
      // The app has no Background settle (Discover's look-back reads the factors); the keys stay
      // so records compare with older ones, which may say `auto-below-max` and a cap.
      background_settle: 'off',
      settle_cap: 'off',
      // How Discover's work was scheduled: `frame-indexed` (a recording: fixed work per frame in a
      // fixed order at whatever pace the machine manages), `stream` (a live stream: paced by the
      // input, results applied on arrival), `arrival` (a recording with `?debug&repeatable=0`).
      schedule:
        info?.live !== undefined ? 'stream' : p.repeatableRun?.() ? 'frame-indexed' : 'arrival',
      ...(p.repeatableRun ? { repeatable: p.repeatableRun() } : {}),
      // Whether a frame-indexed run kept its guarantee to the end, and if not, why.
      ...(p.repeatableRun?.()
        ? {
            repeatable_result: repeatableResult({
              slow: st?.repeatable ? { ...st.repeatable, drops: st.drops } : null,
              frameWorker: p.repeatableLost?.() ?? [],
            }),
          }
        : {}),
      // The pool actually started (a run that stayed at Max: started_S 0, started_at_frame null).
      lookback_pool: {
        planned_S: src.lookbackPoolSize(),
        started_S: pool?.workers ?? 0,
        started_at_frame: pool?.frame ?? null,
        // Why it started: with Discover (`?debug&lbpoolmax`), or at Discover's end for the Final
        // settle on the factors (null: never started). Older records say `background-settle`
        // for a pool started below Max.
        started_for: pool ? (pool.forFinal ? 'final-settle' : 'discover') : null,
      },
      final_settle_level: p.finalSettleLevel(),
      speed_mode: speedMode,
      target_speed_fps: startFps,
      smooth_playback: p.smoothPlayback(),
      ...(extras.mode !== undefined ? { library_mode: extras.mode } : {}),
      ...(extras.extractAfterDiscover !== undefined
        ? { extract_after_discover: extras.extractAfterDiscover }
        : {}),
      ...(extras.passQcOnly !== undefined ? { export_pass_qc_only: extras.passQcOnly } : {}),
    },
    ...(src.tunables ? { tunables: src.tunables() } : {}),
    ...paramsOf(src.params?.() ?? null, src.request?.() ?? null),
    input: {
      label: src.label(),
      live: info?.live !== undefined,
      frames: info && Number.isFinite(info.frameCount) ? info.frameCount : null,
      fps: info?.fps ?? null,
      width: info?.width ?? 0,
      height: info?.height ?? 0,
      processed_width: binnedSize(info?.width ?? 0, info?.height ?? 0, spatial)[0],
      processed_height: binnedSize(info?.width ?? 0, info?.height ?? 0, spatial)[1],
      bitDepth: info?.bitDepth ?? 0,
      files: (info?.sessions ? [] : (info?.files ?? [])).map((f, position) => {
        const size = sizes.get(f.name);
        return {
          position,
          name: f.name,
          frames: f.frames,
          ...(size !== undefined ? { size } : {}),
        };
      }),
      sessions: (info?.sessions ?? []).map((s) => ({
        index: s.index,
        name: s.name,
        start_frame: s.startFrame,
        frames: s.frameCount,
        fps: s.fps,
        files: (perSession[s.index] ?? []).map((f, position) => ({ position, ...f })),
        timestamp_rows: s.timestampRows ?? null,
        warnings: s.warnings ?? [],
      })),
      timestamp_rows: info?.sessions ? null : (info?.timestampCount ?? null),
      warnings: info?.sessions ? [] : (info?.warnings ?? []),
      frame_times_fallback: frameTimesFallbacks(info),
      mode: extras.mode ?? null,
      session_index: extras.sessionIndex ?? null,
      fps_source: info?.fpsSource ?? null,
    },
    runtime: {
      motion_backend: p.motionBackend(),
      flat_field: {
        enabled: p.flatEnabled(),
        reused_from_cache: p.flatField().reused,
        key_source: p.flatField().keySource,
      },
    },
    stages: src.stageRuns(),
    extractSkipped: extras.extractAfterDiscover === false,
    settle: settle
      ? {
          fed: settle.fed,
          planned: settle.total,
          recording: settle.recording,
          stopped_by_user: settle.stopped,
          done: settle.done,
          source: settle.source ?? null,
          ...(settle.workers !== undefined ? { workers: settle.workers } : {}),
          ...(settle.engine !== undefined ? { engine: settle.engine } : {}),
          ...(settle.windows ? { windows: settle.windows } : {}),
          ...(settle.visits ? { visits: settle.visits } : {}),
        }
      : null,
    settleTimes: src.trace.settleTimes(),
    targetSpeed: src.trace.targetSpeedChanges(),
    work: {
      pool: 1 + (pool?.workers ?? 0),
      visit_workers: src.visitWorkers(),
      per_frame: p.repeatableRun?.()
        ? perFrameWork(runParamsNow?.params.discover.visit.target ?? null, p.lookbackRate())
        : null,
    },
    visitRate: src.trace.visitRate(),
    realised: {
      achieved_fps_mean: achieved,
      frames_missed_by_slow_loop:
        n && n.observed !== null ? Math.max(0, n.processed - n.observed) : null,
      forward_drops: n?.forwardDrops ?? null,
      waits: {
        forward:
          n?.forwardWaits != null
            ? { count: n.forwardWaits, s: (n.forwardWaitMs ?? 0) / 1000 }
            : null,
        barrier:
          n?.barrierWaits !== undefined
            ? { count: n.barrierWaits, s: (n.barrierWaitMs ?? 0) / 1000 }
            : null,
      },
      lookback_delivered: lookbackDelivered(p.lookbackRate(), n),
      pace_late_ms: n?.paceLateMs ?? null,
      pace_reanchors: n?.paceReanchors ?? null,
      max_fps_median: src.trace.maxFpsMedian(),
      fast_max_fps_median: src.trace.fastMaxFpsMedian(),
      lookback_drops: st?.drops ?? [],
      lookback_source: lookbackSource(n?.lookbackSource ?? st?.lookback?.source),
    },
    achievedFps: achieved,
    keep: keepInput(src, st?.keep),
    machine: machineContext(),
    slots: {
      slider_schedule: sliderSchedule(),
      ...(floor ? { floor_estimate: floor } : {}),
      ...(src.trace.curve() ? { curve_schedule: src.trace.curve() } : {}),
      ...(auto
        ? { auto_decisions: auto.decisions, auto_extra_time_share: auto.extraTimeShare }
        : {}),
      ...extras.slots,
    },
  });
  return extras.qcBasis !== undefined ? { ...record, qc_basis: extras.qcBasis } : record;
}

// ---- Reproducing from a record ----

/**
 * The URL-flag and setting changes that re-apply a record's settings (what
 * `__cala.applyRunRecord` does, under `?debug`). Pure: returns what to set; the app applies it.
 * Unknown or malformed records give `null`.
 */
export interface AppliedSettings {
  flatField?: boolean;
  discover?: boolean;
  lookback?: boolean;
  /** The Look-back level (a known level only; a `custom` record gives `lookback` and `lookbackRate`). */
  lookbackLevel?: LookbackLevel;
  /** A `custom` level's rate, look-back frames per Discover frame. */
  lookbackRate?: number;
  /** Repeatable runs (`RunCells.repeatable`; recordings only). */
  repeatable?: boolean;
  finalSettleLevel?: FinalSettleLevel;
  paceFps?: number;
  smoothPlayback?: boolean;
  /**
   * The settle pool size S the run had planned. It cannot be applied (it
   * is fixed at page load from the core count, or `?debug&lbpool=S`); the app
   * reports a mismatch.
   */
  lookbackPoolPlanned?: number;
  /** The Speed block's mode the run had (information: the app picks its own mode from `paceFps` and `curve`). */
  speedMode?: 'max' | 'fixed' | 'curve' | 'auto' | 'stream';
  /**
   * A curve and an Auto run replays as a curve: the target changes the run realised, with
   * positions as a share of the recording (`at`, 0 to 1; the first at 0) so a rerun follows
   * the same schedule whatever the machine decides. Absent for Max, Fixed and stream runs.
   */
  curve?: ReplayCurve;
  /**
   * The record says Refine ran (`settings.refine_runs` above 0, or a `refine` stage run). The replay
   * has no Refine run: look-back and the Final settle cover it, so `lookback` is forced on.
   */
  refineUsed?: boolean;
}

/** A schedule of target speeds over the recording (`speed-schedule.ts`). */
export type ReplayCurve = SpeedCurve;

const SPEED_MODES = ['max', 'fixed', 'curve', 'auto', 'stream'] as const;

/**
 * The curve a record's target changes make: one point per change, `at` the frame's share of
 * `frames` (the recording's), consecutive repeats of the same target merged. Null when there is
 * nothing to replay (no frames, or no changes).
 */
export function curveFromChanges(
  changes: readonly { frame: number; fps: number }[],
  frames: number,
): ReplayCurve | null {
  if (!(frames > 0) || changes.length === 0) return null;
  const points: ReplayCurve['points'] = [];
  for (const c of changes) {
    if (!Number.isFinite(c.frame) || !Number.isFinite(c.fps) || c.fps < 0) continue;
    const fps = c.fps > 0 ? c.fps : 'max';
    const at = points.length === 0 ? 0 : Math.min(1, Math.max(0, c.frame / frames));
    const last = points[points.length - 1];
    if (last && last.fps === fps) continue;
    // Two changes at the same place: the later one wins.
    if (last && last.at >= at) last.fps = fps;
    else points.push({ at, fps });
  }
  return points.length > 0 ? { points } : null;
}

export function settingsFromRecord(rec: unknown): AppliedSettings | null {
  if (!rec || typeof rec !== 'object') return null;
  let r = rec as Record<string, unknown>;
  /** The run's resolved `lookback.rate`, from a whole run file's config (null: not given). */
  let resolvedRate: unknown = null;
  // A whole run file (`calab-run.json`, or an export's `meta_json.run`) carries the record inside.
  if (r.format === 'calab-run') {
    const resolved = (r.config as { resolved?: { lookback?: { rate?: unknown } } } | undefined)
      ?.resolved;
    resolvedRate = resolved?.lookback?.rate ?? null;
    r = (r.record ?? {}) as Record<string, unknown>;
  }
  const v = r.record_version;
  if (typeof v !== 'number' || v < 1 || v > RUN_RECORD_VERSION) return null;
  const s = r.settings;
  if (!s || typeof s !== 'object') return null;
  const o = s as Record<string, unknown>;
  const out: AppliedSettings = {};
  const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  const bool = (k: string, to: keyof AppliedSettings) => {
    if (typeof o[k] === 'boolean') (out as Record<string, unknown>)[to] = o[k];
  };
  const num = (k: string, to: keyof AppliedSettings) => {
    if (finite(o[k])) (out as Record<string, unknown>)[to] = o[k];
  };
  bool('flat_field', 'flatField');
  bool('discovery', 'discover');
  bool('lookback', 'lookback');
  // Background settle's keys (`settle_during_discover`, `settle_ceiling_per_live_frame`,
  // `background_settle`, `settle_cap`, `settle_yield_frames`, `need_first`) are ignored: the app
  // has no Background settle.
  if (v !== 1) {
    bool('repeatable', 'repeatable');
    const pool = o.lookback_pool as Record<string, unknown> | null | undefined;
    if (pool && typeof pool === 'object' && finite(pool.planned_S))
      out.lookbackPoolPlanned = pool.planned_S;
  }
  // A known level is restored as itself; a custom one as look-back on at its rate.
  if (
    typeof o.lookback_level === 'string' &&
    Object.prototype.hasOwnProperty.call(LOOKBACK_LEVELS, o.lookback_level)
  )
    out.lookbackLevel = o.lookback_level as LookbackLevel;
  else if (o.lookback_level === 'custom' && finite(o.lookback_rate)) {
    out.lookback = true;
    out.lookbackRate = o.lookback_rate;
  } else if (o.lookback_level === undefined && o.lookback === true && finite(resolvedRate)) {
    // A record with no level ran look-back at its params' rate: restored as set, so the source
    // kind's default does not replace it.
    out.lookbackRate = resolvedRate;
  }
  // Only a known level is restored (a record from a newer build with another name is left alone).
  if (
    typeof o.final_settle_level === 'string' &&
    Object.prototype.hasOwnProperty.call(FINAL_SETTLE_LEVELS, o.final_settle_level)
  )
    out.finalSettleLevel = o.final_settle_level as FinalSettleLevel;
  num('target_speed_fps', 'paceFps');
  bool('smooth_playback', 'smoothPlayback');
  if ((SPEED_MODES as readonly unknown[]).includes(o.speed_mode))
    out.speedMode = o.speed_mode as AppliedSettings['speedMode'];
  {
    const ts = r.target_speed as { changes?: unknown } | undefined;
    const inp = r.input as { frames?: unknown } | undefined;
    const changes = Array.isArray(ts?.changes)
      ? (ts.changes as unknown[]).filter(
          (c): c is { frame: number; fps: number } =>
            !!c &&
            typeof c === 'object' &&
            finite((c as Record<string, unknown>).frame) &&
            finite((c as Record<string, unknown>).fps),
        )
      : [];
    const curve = curveFromChanges(changes, finite(inp?.frames) ? inp.frames : 0);
    // Any run with more than one distinct target replays as a curve, whatever its mode.
    if (curve && curve.points.length > 1) out.curve = curve;
    else if (out.speedMode === 'curve' || out.speedMode === 'auto') {
      if (curve) out.curve = curve;
    }
  }
  const stages = Array.isArray(r.stages) ? (r.stages as unknown[]) : [];
  if (
    (finite(o.refine_runs) && o.refine_runs > 0) ||
    stages.some((x) => (x as Record<string, unknown> | null)?.stage === 'refine')
  )
    out.refineUsed = true;
  // Look-back with its Final settle covers what a Refine run did: keep it on for such a record.
  if (out.refineUsed) out.lookback = true;
  return out;
}

/** `work.realised.lookback_source` from the slow worker's counts (null: no look-back answer). */
function lookbackSource(
  s: LookbackSourceCounts | undefined,
): NonNullable<RealisedWork['lookback_source']> | null {
  return s
    ? { written: s.written, open: s.open, file: s.file, file_reason: s.fileReason ?? null }
    : null;
}
