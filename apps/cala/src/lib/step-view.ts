/**
 * The three main steps of a run as the run rail and the step panels show them: Discover, Final
 * settle, Extract (docs/stages.md). Pure: numbers in, words and fractions out, so the rail and
 * the panels agree and are tested without a DOM. Look-back and Background settle run inside
 * Discover and are its sub-line, not steps of their own.
 */

import { formatRough } from './discover-eta.ts';

/** The main steps of a run. */
export type StepKey = 'discover' | 'settle' | 'extract';

/** waiting: not started; off: will not run (look-back off, Extract unticked, a live stream). */
export type StepState = 'waiting' | 'running' | 'paused' | 'done' | 'off' | 'error';

/** What a step's header and panel show. */
export interface StepView {
  key: StepKey;
  label: string;
  state: StepState;
  /** 0..1, or null when there is no end (a live stream) or nothing to show. */
  fraction: number | null;
  /** Frames per second while it runs (null otherwise or unknown). */
  fps: number | null;
  /**
   * Seconds left (null when unknown or not running): at the current rate for Final settle and
   * Extract; for Discover the rounded estimate of `lib/discover-eta-run.ts`.
   */
  secondsLeft: number | null;
  /** The time left is an estimate in round words ("about 15 min left"), "estimating…" while it has none. */
  rough: boolean;
  /** A short sub-line (e.g. look-back inside Discover, why a step is off). */
  note: string;
}

/** The display name of each step. */
export const STEP_LABEL: Record<StepKey, string> = {
  discover: 'Discover',
  settle: 'Final settle',
  extract: 'Extract',
};

/** What the step views are worked from. */
export interface StepInput {
  live: boolean;
  /** The pipeline: idle, starting, running, paused, done, error. */
  discover: string;
  /** Frames read and the recording's frames (Infinity for a live stream). */
  processed: number;
  total: number;
  discoverFps: number;
  /** Discover's estimated seconds left, rounded (`DiscoverEta.read`; null or absent: no estimate yet). */
  discoverLeft?: number | null;
  /** Look-back is set (for the next start) and runs in this run. */
  lookback: boolean;
  lookbackRun: boolean;
  /** The Final settle is running now, and its frames fed of planned (0 before it starts). */
  settling: boolean;
  settleFed: number;
  settleTotal: number;
  settleFps: number;
  /** The final library is out (after the Final settle, or right after Discover without it). */
  finalLibrary: boolean;
  /** Extract: idle, running, done, error, cancelled; frames solved of its total; rate. */
  extract: string;
  extractDone: number;
  extractTotal: number;
  extractFps: number;
  /** Extract follows Discover in this run (`stages.extract`; off: a Discover-only run). */
  autoExtract: boolean;
  /** A `?factors` stream: its Final settle and Extract run on the stream's own factors. */
  factorRun?: boolean;
  /** The Discover visit rate holds the run at this speed (fps; null or absent: not held). */
  visitHold?: number | null;
}

const left = (framesLeft: number, fps: number): number | null =>
  fps > 0 && Number.isFinite(framesLeft) && framesLeft >= 0 ? framesLeft / fps : null;

const frac = (a: number, b: number): number | null =>
  b > 0 && Number.isFinite(b) ? Math.min(1, Math.max(0, a / b)) : null;

/** The three steps. */
export function stepViews(i: StepInput): StepView[] {
  const busy = i.discover === 'running' || i.discover === 'paused' || i.discover === 'starting';
  const dState: StepState =
    i.discover === 'error'
      ? 'error'
      : i.discover === 'done'
        ? 'done'
        : i.discover === 'paused'
          ? 'paused'
          : busy
            ? 'running'
            : 'waiting';
  const dRun = dState === 'running';
  const discover: StepView = {
    key: 'discover',
    label: STEP_LABEL.discover,
    state: dState,
    fraction: i.live ? null : dState === 'done' ? 1 : frac(i.processed, i.total),
    fps: dRun && i.discoverFps > 0 ? i.discoverFps : null,
    secondsLeft: dRun && !i.live ? (i.discoverLeft ?? null) : null,
    rough: dRun && !i.live,
    note: i.live
      ? 'live stream'
      : i.lookbackRun && busy
        ? 'with look-back and Background settle'
        : '',
  };
  if (busy && !i.live && i.visitHold != null && i.visitHold > 0) {
    const held = `held at ${Math.round(i.visitHold)} fps to keep refinement`;
    discover.note = discover.note ? `${discover.note}; ${held}` : held;
  }

  const settleOn =
    i.factorRun === true ||
    (!i.live && (busy || i.discover === 'done' ? i.lookbackRun : i.lookback));
  let sState: StepState;
  if (!settleOn) sState = 'off';
  else if (i.settling) sState = 'running';
  else if (i.discover === 'done' && i.finalLibrary) sState = 'done';
  else sState = 'waiting';
  const settle: StepView = {
    key: 'settle',
    label: STEP_LABEL.settle,
    state: sState,
    fraction:
      sState === 'done' ? 1 : sState === 'off' ? null : (frac(i.settleFed, i.settleTotal) ?? 0),
    fps: sState === 'running' && i.settleFps > 0 ? i.settleFps : null,
    secondsLeft: sState === 'running' ? left(i.settleTotal - i.settleFed, i.settleFps) : null,
    rough: false,
    note: settleOn ? '' : i.live ? 'not for a live stream' : 'look-back off',
  };

  let eState: StepState;
  if (i.live && !i.factorRun) eState = 'off';
  else if (i.extract === 'running') eState = 'running';
  else if (i.extract === 'done') eState = 'done';
  else if (i.extract === 'error' || i.extract === 'cancelled') eState = 'error';
  else eState = i.autoExtract ? 'waiting' : 'off';
  const extract: StepView = {
    key: 'extract',
    label: STEP_LABEL.extract,
    state: eState,
    fraction:
      eState === 'done' ? 1 : eState === 'off' ? null : (frac(i.extractDone, i.extractTotal) ?? 0),
    fps: eState === 'running' && i.extractFps > 0 ? i.extractFps : null,
    secondsLeft: eState === 'running' ? left(i.extractTotal - i.extractDone, i.extractFps) : null,
    rough: false,
    note:
      i.live && !i.factorRun
        ? 'not for a live stream'
        : eState === 'off'
          ? 'Discover only'
          : i.extract === 'cancelled'
            ? 'cancelled'
            : '',
  };
  return [discover, settle, extract];
}

/**
 * A step's header figures ('' parts left out): "45 % · 180 frames/s · 1 min 10 s left", and for
 * a rough time left "45 % · 180 frames/s · about 15 min left" or "… · estimating…".
 */
export function stepNumbers(v: StepView, fmtDuration: (s: number) => string): string {
  const parts: string[] = [];
  if (v.fraction !== null && v.state !== 'off') parts.push(`${Math.floor(100 * v.fraction)} %`);
  if (v.fps !== null) parts.push(`${Math.round(v.fps).toLocaleString('en-US')} frames/s`);
  if (v.rough)
    parts.push(v.secondsLeft === null ? 'estimating…' : `${formatRough(v.secondsLeft)} left`);
  else if (v.secondsLeft !== null) parts.push(`${fmtDuration(v.secondsLeft)} left`);
  return parts.join(' · ');
}

/** The word for each step state. */
export const STATE_WORD: Record<StepState, string> = {
  waiting: 'waiting',
  running: 'running',
  paused: 'paused',
  done: 'done',
  off: 'off',
  error: 'stopped',
};

/**
 * Wall time each step took, from its first running (or paused) view to its first done view.
 * A step that runs again after done (Extract again) starts its clock over; `reset` forgets all.
 */
export class StepClock {
  private readonly start = new Map<StepKey, number>();
  private readonly end = new Map<StepKey, number>();

  reset(): void {
    this.start.clear();
    this.end.clear();
  }

  /** Note the steps' states at `nowMs` (any monotonic ms clock). */
  note(views: readonly StepView[], nowMs: number): void {
    for (const v of views) {
      const active = v.state === 'running' || v.state === 'paused';
      if (active && (!this.start.has(v.key) || this.end.has(v.key))) {
        this.start.set(v.key, nowMs);
        this.end.delete(v.key);
      } else if (v.state === 'done' && this.start.has(v.key) && !this.end.has(v.key)) {
        this.end.set(v.key, nowMs);
      }
    }
  }

  /** Seconds the step took (null: not run to done while noted). */
  seconds(key: StepKey): number | null {
    const a = this.start.get(key);
    const b = this.end.get(key);
    return a === undefined || b === undefined ? null : (b - a) / 1000;
  }
}
