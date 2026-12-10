/**
 * The Discover visit rate as the app reads it: tile visits per Discover frame. The engine holds
 * it (`crates/cala/src/discover/visitrate.rs`, `VisitSchedule`): ordinary visits are handed out
 * against a credit that grows by the cap per observed Discover frame, and the schedule sets the
 * target. **Fixed** (the default) keeps 0.15 visits per frame on a 600 x 600 native-pixel field
 * (a smaller or masked field earns its share: the engine multiplies the target by the tiled
 * native area over 600 x 600, `area_factor`); **Auto** (opt-in,
 * `?debug&visitrate=auto`) slides the target down a ladder as new cells stop turning up and back
 * up when they appear. The signal is new cells per visit, never time or speed. On a recording's
 * frame-indexed schedule the cap is the target (`setVisitSchedule(true)`), so every observed frame
 * earns exactly its share and the visits do not depend on how fast the run goes; a live stream
 * keeps a cap of 4/3 of the target.
 *
 * This file reads the engine's counters for the Discover visit-rate gauge and the run record
 * (`VisitRateTracker`); it never changes the pace. `?debug&visitrate=off` turns the cap off.
 * Pure; unit-tested in `visit-rate.test.ts`.
 */
import { schemaDefaults } from '../params/schema.ts';

/**
 * The fixed schedule's values (the engine's `VisitSchedule::fixed`; mirrored here for the
 * gauge before the first status). The rate is chosen from constant-rate qc_eval runs: recall
 * saturates while false cells keep growing with more visits, and 0.15 gives the most matched minus
 * false cells. See tools/cala-eval/results/2026-11-26-visit-rate-auto.md.
 */
export const VISIT_RATE = {
  /** Visits per Discover frame on a 600 x 600 native-pixel field (Auto's top; `discover.visit.target`). */
  target: schemaDefaults().discover.visit.target,
  /** A live stream's cap, visits per observed Discover frame (4/3 of the target). */
  cap: 0.2,
  /** Auto's lowest target (the engine's `VisitSchedule::auto().floor()`). */
  autoFloor: 0.0375,
  /** The gauge's window: at least this much run time, ms ... */
  windowMs: 1000,
  /** ... and at least this many frames read. */
  minWindowFrames: 16,
} as const;

/** What the visit rate does in a run: the engine's cap is on, or off (`?debug&visitrate=off`). */
export type VisitRateMode = 'on' | 'off';

/** How the target is set: the fixed rate (the default) or the engine's Auto schedule (opt-in). */
export type VisitSchedule = 'auto' | 'fixed';

/** The `?debug&visitrate=` setting: `off`, `auto` or (default) `fixed`. */
export type VisitRateSetting = VisitSchedule | 'off';

/** The URL's `visitrate` value as a setting (anything else: the fixed default). */
export function visitRateSetting(param: string | null | undefined): VisitRateSetting {
  return param === 'off' || param === 'auto' ? param : 'fixed';
}

/** The cap the slow loop is started with (0: none; with a schedule the engine sets it). */
export function visitRateCap(setting: VisitRateSetting): number {
  return setting === 'off' ? 0 : VISIT_RATE.cap;
}

/** One reading of the slow worker's status during Discover. */
export interface VisitRateSample {
  /** Run time without pauses, ms. */
  now: number;
  /** Stream frames Discover went through (`SlowStatus.consumed`), and frames the slow loop observed. */
  framesRead: number;
  observed: number;
  /** Ordinary visits so far (`SlowCounters.visits`). */
  visits: number;
  /** Frames on which the cap held a due visit back (`VisitRateCounters.cappedFrames`; 0 without a cap). */
  cappedFrames: number;
  /**
   * The engine's schedule (`VisitRateCounters`; absent: none reported): the target in force,
   * visits per frame; the yields (new cells per visit); the new cells it counted; its parameters.
   */
  target?: number;
  yieldSlow?: number;
  yieldFast?: number;
  newCells?: number;
  scheduleParams?: readonly number[];
}

/** A change of the schedule's target, for the run record's log. */
export interface VisitTargetChange {
  /** Frames read when the status showed it. */
  frame: number;
  /** The new target, visits per frame. */
  target: number;
  /** New cells per visit, slow and fast windows, at that status. */
  yield_slow: number | null;
  yield_fast: number | null;
}

/** The engine's schedule parameters (`VisitRateCounters.schedule`) by name. */
export interface VisitScheduleParams {
  auto: boolean;
  /** Visits per frame in force at the start: the params' target times `area_factor`. */
  target: number;
  steps: number;
  full_yield: number;
  slow_half_life_visits: number;
  fast_half_life_visits: number;
  warmup_visits_per_tile: number;
  cap_ratio: number;
  floor: number;
  hold_floor_ratio: number;
  /** The tiled native area over 600 x 600 that scaled the params' target (1: a full field). */
  area_factor: number;
}

/** `VisitRateCounters.schedule` as named parameters (null: none). */
export function visitScheduleParams(a: readonly number[] | undefined): VisitScheduleParams | null {
  if (!a || a.length < 10) return null;
  return {
    auto: a[0] === 1,
    target: a[1],
    steps: a[2],
    full_yield: a[3],
    slow_half_life_visits: a[4],
    fast_half_life_visits: a[5],
    warmup_visits_per_tile: a[6],
    cap_ratio: a[7],
    floor: a[8],
    hold_floor_ratio: a[9],
    area_factor: a[10] ?? 1,
  };
}

/** What the run record keeps (`work.visit_rate`). */
export interface VisitRateSummary {
  mode: VisitRateMode;
  /** The schedule asked for (`auto` or `fixed`; null with the visit rate off). */
  schedule: VisitSchedule | null;
  /** The engine's schedule parameters (null: none reported, e.g. the visit rate off). */
  schedule_params: VisitScheduleParams | null;
  /** The fixed rate's target (Auto's top), visits per frame on a 600 x 600 native-pixel field. */
  target: number;
  /**
   * The tiled native area over 600 x 600 that scaled the target (1: a full field; null: none
   * reported). The target in force at the start is `target` times this (`schedule_params.target`).
   */
  area_factor: number | null;
  /** The target in force at the last status, and the lowest it reached (null: never reported). */
  target_now: number | null;
  target_min: number | null;
  /** Frames read at each target (`frames` per `target`, in the order first seen). */
  target_frames: { target: number; frames: number }[];
  /** The target's changes (at most `TARGET_LOG_MAX`; the rest are counted). */
  target_changes: VisitTargetChange[];
  target_changes_dropped: number;
  /** New cells the schedule counted and its yields (new cells per visit) at the last status. */
  new_cells: number | null;
  yield_slow: number | null;
  yield_fast: number | null;
  /** Visits per Discover frame read and per observed frame, over Discover (null: no frames). */
  achieved_visits_per_frame: number | null;
  achieved_visits_per_observed_frame: number | null;
  visits: number;
  frames_read: number;
  frames_observed: number;
  /** Frames on which the cap held a visit back. */
  capped_frames: number;
}

/** The most target changes the run record keeps; the rest are counted. */
export const TARGET_LOG_MAX = 200;

/**
 * Follows a Discover run's visit rate from its slow-worker statuses (`update`): the target the
 * engine reports, its log, and the visits per frame read, over the newest window (`achieved`, the
 * gauge) and over the run (`summary`, the run record).
 */
export class VisitRateTracker {
  private first: VisitRateSample | null = null;
  private last: VisitRateSample | null = null;
  /** The open window's start (null: none yet). */
  private w: { t: number; read: number; visits: number } | null = null;
  private tgt: number | null = null;
  private tgtMin: number | null = null;
  private tgtChanges: VisitTargetChange[] = [];
  private tgtDropped = 0;
  private tgtFrames: { target: number; frames: number }[] = [];

  constructor(
    readonly mode: VisitRateMode,
    readonly schedule: VisitSchedule | null = mode === 'off' ? null : 'fixed',
  ) {}

  /**
   * The schedule's top target in force, visits per frame: the params' target times the area factor
   * (null: not reported yet).
   */
  get top(): number | null {
    return visitScheduleParams(this.last?.scheduleParams)?.target ?? null;
  }

  /** The newest window's visits per frame read (null before the first window). */
  achieved: number | null = null;

  /** The target in force, visits per frame (the engine's, else the fixed rate's). */
  get target(): number {
    return this.tgt ?? VISIT_RATE.target;
  }

  /** New cells per visit (slow window) at the last status (null: not reported). */
  get yieldSlow(): number | null {
    return this.last?.yieldSlow ?? null;
  }

  /** A status reading. */
  update(s: VisitRateSample): void {
    if (this.first === null) this.first = s;
    const prev = this.last;
    this.last = s;
    this.noteTarget(s, prev);
    if (!this.w) {
      this.w = { t: s.now, read: s.framesRead, visits: s.visits };
      return;
    }
    const dRead = s.framesRead - this.w.read;
    if (s.now - this.w.t < VISIT_RATE.windowMs || dRead < VISIT_RATE.minWindowFrames) return;
    this.achieved = (s.visits - this.w.visits) / dRead;
    this.w = { t: s.now, read: s.framesRead, visits: s.visits };
  }

  /** Track the schedule's target from a status: its log, its frames and its lowest value. */
  private noteTarget(s: VisitRateSample, prev: VisitRateSample | null): void {
    const t = s.target;
    if (t === undefined || !(t > 0)) return;
    if (prev && this.tgt !== null) {
      const d = Math.max(0, s.framesRead - prev.framesRead);
      const cur = this.tgtFrames.find((e) => e.target === this.tgt);
      if (cur) cur.frames += d;
    }
    if (this.tgt === null || Math.abs(t - this.tgt) > 1e-9 * t) {
      this.tgt = t;
      this.tgtMin = this.tgtMin === null ? t : Math.min(this.tgtMin, t);
      if (!this.tgtFrames.some((e) => e.target === t))
        this.tgtFrames.push({ target: t, frames: 0 });
      const c: VisitTargetChange = {
        frame: s.framesRead,
        target: t,
        yield_slow: s.yieldSlow ?? null,
        yield_fast: s.yieldFast ?? null,
      };
      if (this.tgtChanges.length < TARGET_LOG_MAX) this.tgtChanges.push(c);
      else this.tgtDropped++;
    }
  }

  summary(): VisitRateSummary {
    const a = this.first;
    const b = this.last;
    const read = b ? b.framesRead : 0;
    const observed = b ? b.observed : 0;
    const visits = b ? b.visits : 0;
    return {
      mode: this.mode,
      schedule: this.mode === 'off' ? null : this.schedule,
      schedule_params: visitScheduleParams(b?.scheduleParams),
      target: VISIT_RATE.target,
      area_factor: b?.scheduleParams
        ? (visitScheduleParams(b.scheduleParams)?.area_factor ?? null)
        : null,
      target_now: this.tgt,
      target_min: this.tgtMin,
      target_frames: this.tgtFrames.map((e) => ({ ...e })),
      target_changes: this.tgtChanges.map((c) => ({ ...c })),
      target_changes_dropped: this.tgtDropped,
      new_cells: b?.newCells ?? null,
      yield_slow: b?.yieldSlow ?? null,
      yield_fast: b?.yieldFast ?? null,
      achieved_visits_per_frame: read > 0 ? visits / read : null,
      achieved_visits_per_observed_frame: observed > 0 ? visits / observed : null,
      visits,
      frames_read: read,
      frames_observed: observed,
      capped_frames: b ? b.cappedFrames - (a?.cappedFrames ?? 0) : 0,
    };
  }
}

/** A visit rate for display: three significant digits at most (0.15, 0.106, 0.0375). */
export function fmtVisitRate(r: number): string {
  return Number(r.toPrecision(3)).toString();
}

/**
 * The gauge's line on the visit rate in force during Discover (null: off). Auto says whether new
 * cells are still turning up (the target at its top) or not (below it). `top` is the schedule's
 * top target (`VisitRateTracker.top`; default the fixed rate on a 600 x 600 native-px field).
 */
export function visitRateText(
  mode: VisitRateMode | null,
  schedule: VisitSchedule | null,
  target: number | null,
  yieldSlow: number | null,
  top: number = VISIT_RATE.target,
): string | null {
  if (mode === null || mode === 'off') return null;
  const t = target ?? VISIT_RATE.target;
  const rate = `Visit rate ${fmtVisitRate(t)} visits/frame`;
  if (schedule !== 'auto') return `${rate} (fixed)`;
  const per = yieldSlow !== null && Number.isFinite(yieldSlow) ? yieldSlow : null;
  const found =
    per === null ? '' : `, ${fmtVisitRate(Math.max(per, 0) * 100)} new cells per 100 visits`;
  return t >= top * (1 - 1e-6)
    ? `${rate} (Auto: new cells still turning up${found})`
    : `${rate} (Auto: fewer new cells lately${found}; back up when they turn up)`;
}
