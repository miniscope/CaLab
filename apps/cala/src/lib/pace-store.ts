/**
 * The pace of a recording's Discover run on the main thread, for the pipeline store: the target
 * the frame worker's gate is told (`lib/frame-pacer.ts`), its pause and its readouts, and the
 * Discover visit-rate readout (`lib/visit-rate.ts`).
 *
 * The target is the playback speed (`compute.playback`: 1×, 2× or 4× the recording's frame rate;
 * Off, full speed, by default) or `?debug&pacefps=F`, which wins. It paces the frames read and
 * nothing else: a recording runs on the frame-indexed schedule, so its results are the same at any
 * pace. A live stream is never paced (its input sets the pace).
 */
import { createSignal, untrack, type Accessor } from 'solid-js';
import type { PaceStats } from './frame-pacer.ts';
import type { PipelineClient } from './frame-client.ts';
import type { RunHistory } from './run-history.ts';
import {
  fmtVisitRate,
  VisitRateTracker,
  type VisitRateMode,
  type VisitRateSetting,
  type VisitRateSummary,
  type VisitSchedule,
} from './visit-rate.ts';
import type { SlowStatus } from '../workers/slow-types.ts';
import type { CalaParams } from '../params/cala-params.d.ts';

/** The playback speed (`compute.playback`). */
export type Playback = CalaParams['compute']['playback'];

/** The frame rate's multiple each playback speed reads at (0: Off, full speed). */
export const PLAYBACK_MULTIPLE: Record<Playback, number> = { off: 0, '1x': 1, '2x': 2, '4x': 4 };

/** The pace a playback speed asks of a recording of `fps` Hz, fps (0: full speed, or no rate known). */
export function playbackFps(playback: Playback, fps: number): number {
  const k = PLAYBACK_MULTIPLE[playback] ?? 0;
  return k > 0 && Number.isFinite(fps) && fps > 0 ? k * fps : 0;
}

/** A run's pacing readout and the session and gate run it belongs to. */
interface PaceReadout {
  session: number;
  epoch: number;
  stats: PaceStats | null;
}

/** What the pace control reads from the pipeline store. */
export interface PaceControlDeps {
  client: Pick<PipelineClient, 'setPace' | 'subscribePaceStats'>;
  clock: () => number;
  status: Accessor<string>;
  processed: Accessor<number>;
  runHistory?: RunHistory;
  /** Whether the open source is a live stream (null: none open). */
  identity: () => { live?: boolean } | null | undefined;
}

/** The pace of the current run and its Discover visit-rate readout. */
export function createPaceControl(deps: PaceControlDeps) {
  const { client, clock, status, processed, runHistory } = deps;
  /** The gate's target, fps (0: full speed). */
  let paceFps = 0;
  const [paceTarget, setPaceTarget] = createSignal(0);
  /** `?debug&pacefps=F` (null: not set): wins over the playback speed. */
  let urlFps: number | null = null;
  /** A pace was set at some point: from then on Pause and Resume always tell the gate. */
  let paceEver = false;
  const paceListeners: ((fps: number, frame: number, source: string) => void)[] = [];
  /** Run time without its pauses, ms (the visit readout's windows). */
  let pausedAt: number | null = null;
  let pausedMs = 0;
  const runNow = () => (pausedAt ?? clock()) - pausedMs;

  /** Whether this run's gate is paced (a recording; never a live stream). */
  function paceRun(): boolean {
    return paceFps > 0 && deps.identity()?.live !== true;
  }
  function sendPace(pace: { fps?: number; paused?: boolean }): void {
    void client.setPace?.(pace).catch(() => {});
  }
  function setPace(fps: number, source: string): void {
    const before = paceRun() ? paceFps : 0;
    paceFps = Number.isFinite(fps) && fps > 0 ? fps : 0;
    setPaceTarget(paceFps);
    if (paceFps > 0) paceEver = true;
    const st = status();
    const after = paceRun() ? paceFps : 0;
    if (after !== before && (st === 'running' || st === 'paused'))
      runHistory?.speedSetting('target_speed', processed(), before, after, undefined, source);
    // A run that was never paced keeps the gate's default (unpaced) and gets no message.
    if (paceEver && (st === 'running' || st === 'paused'))
      sendPace({ fps: after, paused: st === 'paused' });
    // Last, and guarded: a listener (the run record's log) must never disturb pacing.
    for (const cb of paceListeners) {
      try {
        cb(paceFps, untrack(processed), source);
      } catch {
        // Observers only.
      }
    }
  }

  const [paceStats, setPaceStats] = createSignal<PaceStats | null>(null);
  /**
   * The pipeline session whose pacing readouts count (-1: none), and the newest gate run seen for
   * it: a stopped run keeps its last readout (the worker's flush on stop) until the next start.
   */
  let paceSession = -1;
  let paceEpoch = -1;
  client.subscribePaceStats?.((s) => {
    if (s.session !== paceSession || s.epoch < paceEpoch) return;
    paceEpoch = s.epoch;
    setPaceStats(s);
  });

  // ---- the Discover visit-rate readout ----

  const [visitRateSetting, setVisitRateSetting] = createSignal<VisitRateSetting>('fixed');
  let visit: VisitRateTracker | null = null;
  const [visitMode, setVisitMode] = createSignal<VisitRateMode | null>(null);
  const [visitTarget, setVisitTarget] = createSignal<number | null>(null);
  const [visitYield, setVisitYield] = createSignal<number | null>(null);
  const [visitTop, setVisitTop] = createSignal<number | null>(null);
  const [visitAchieved, setVisitAchieved] = createSignal<number | null>(null);
  const visitListeners: ((s: VisitRateSummary) => void)[] = [];
  function tellVisitRate(): void {
    if (!visit) return;
    const s = visit.summary();
    for (const cb of visitListeners) {
      try {
        cb(s);
      } catch {
        // Observers only.
      }
    }
  }
  /** Every status of Discover's own run, until its last frame is read. */
  function onVisitStatus(st: SlowStatus): void {
    const v = visit;
    const s = untrack(status);
    if (!v || (st.run ?? 1) !== 1 || (s !== 'running' && s !== 'paused')) return;
    const vr = st.visitRate;
    v.update({
      now: runNow(),
      framesRead: st.consumed ?? st.frame,
      observed: st.observed,
      visits: st.counters.visits,
      cappedFrames: vr?.cappedFrames ?? 0,
      ...(vr?.target !== undefined && vr.target > 0
        ? {
            target: vr.target,
            yieldSlow: vr.yieldSlow,
            yieldFast: vr.yieldFast,
            newCells: vr.fedNew,
            scheduleParams: vr.schedule,
          }
        : {}),
    });
    if (v.achieved !== untrack(visitAchieved)) setVisitAchieved(v.achieved);
    if (v.target !== untrack(visitTarget)) {
      if (untrack(visitTarget) !== null)
        runHistory?.log({
          frame: untrack(processed),
          kind: 'setting',
          key: 'visit_target',
          from: untrack(visitTarget) ?? 0,
          to: v.target,
          detail: `Discover visit rate ${fmtVisitRate(v.target)} visits/frame (${v.schedule ?? 'fixed'}; ${v.yieldSlow !== null ? `${fmtVisitRate(v.yieldSlow * 100)} new cells per 100 visits` : 'no yield yet'})`,
        });
      setVisitTarget(v.target);
      tellVisitRate();
    }
    setVisitYield(v.yieldSlow);
    setVisitTop(v.top);
  }

  return {
    /** A run starts or stops: no pacing readout, a fresh pause clock. */
    reset(): void {
      setPaceStats(null);
      paceSession = -1;
      paceEpoch = -1;
      pausedAt = null;
      pausedMs = 0;
    },
    /** Pipeline session `session` starts: its pacing readouts are the ones that count. */
    beginRun(session: number): void {
      paceSession = session;
    },
    /**
     * The run is running: the gate gets its target (`?debug&pacefps`, else `playback` of a
     * recording of `fps` Hz), and a Discover run gets its visit-rate readout.
     */
    startRun(o: { discover: boolean; live: boolean; playback: Playback; fps: number }): void {
      if (urlFps !== null) setPace(urlFps, 'url');
      else setPace(o.live ? 0 : playbackFps(o.playback, o.fps), 'playback');
      setVisitAchieved(null);
      setVisitTarget(null);
      setVisitYield(null);
      setVisitTop(null);
      const vs = untrack(visitRateSetting);
      visit = o.discover
        ? new VisitRateTracker(vs === 'off' ? 'off' : 'on', vs === 'off' ? null : vs)
        : null;
      setVisitMode(visit?.mode ?? null);
      tellVisitRate();
    },
    /** The run paused: the gate is held. */
    pause(): void {
      if (pausedAt === null) pausedAt = clock();
      if (paceEver) sendPace({ paused: true });
    },
    /** The run resumed: the gate runs. */
    resume(): void {
      if (pausedAt !== null) pausedMs += clock() - pausedAt;
      pausedAt = null;
      if (paceEver) sendPace({ paused: false });
    },
    /**
     * Around a stop's reset: the stopped run's pacing readouts stay, and its final one (flushed on
     * stop) still lands. Take the readout before the reset and give it back after it.
     */
    takePaceReadout(): PaceReadout {
      return { session: paceSession, epoch: paceEpoch, stats: paceStats() };
    },
    restorePaceReadout(keep: PaceReadout): void {
      paceSession = keep.session;
      paceEpoch = keep.epoch;
      setPaceStats(keep.stats);
    },
    /** Discover read its last frame (or was ended): the record gets the visit-rate summary. */
    endDiscover(): void {
      tellVisitRate();
    },
    paceRun,
    paceStats,
    /**
     * Pace a recording at `fps` (0: full speed), at once if one is running: `?debug&pacefps`
     * (source `url`, kept for every later run) or a measurement script.
     */
    setPaceFps(fps: number, source = 'setting'): void {
      if (source === 'url') urlFps = Number.isFinite(fps) && fps > 0 ? fps : null;
      setPace(fps, source);
    },
    /** The gate's target now, frames per second (0: full speed); a signal. */
    paceTarget,
    /** The gate's target now, frames per second (0: full speed). */
    paceFps: () => paceFps,
    /** The target this run is paced at (0: full speed, and always 0 for a live stream). */
    targetNow: () => (paceRun() ? paceFps : 0),
    /** Called with the new target, the frame reached and what set it, whenever it is set. */
    onPaceChange: (cb: (fps: number, frame: number, source: string) => void) => {
      paceListeners.push(cb);
    },
    onVisitStatus,
    setVisitRateSetting,
    visitRateSetting,
    /** `?debug&visitrate=off`: no visit cap. */
    visitRateOff: () => visitRateSetting() === 'off',
    /** This run's visit-rate mode (null: not a Discover run). */
    visitMode,
    /** The newest window's visits per frame read (null: none yet). */
    visitAchieved,
    /** This run's schedule (`auto`, `fixed`; null: off or not a Discover run). */
    visitSchedule: (): VisitSchedule | null => {
      visitMode();
      return visit?.schedule ?? null;
    },
    visitTarget,
    visitYield,
    /** The schedule's top target in force (the setting times the area factor; null: not reported yet). */
    visitTop,
    /** Called with the visit-rate summary as it changes and when Discover ends. */
    onVisitRate: (cb: (s: VisitRateSummary) => void) => {
      visitListeners.push(cb);
    },
  };
}

/** The pipeline store's pace control. */
export type PaceControl = ReturnType<typeof createPaceControl>;
