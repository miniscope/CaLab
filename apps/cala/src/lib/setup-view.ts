/**
 * What the setup page shows about the run it would start: which sessions and how many frames,
 * the stages in order, the section each settings block sits in, and why Run is held. Pure; the
 * components (`SetupData`, `SetupRunBar`, `SetupSettings`) draw it.
 */
import type { StageSegment } from '@calab/ui';
import type { FrameSourceInfo } from './frame-source.ts';

/** The settings sections that render schema fields of the main level. */
export type SetupSection = 'scope' | 'run';

/** Blocks of the Microscope and cell size section; every other block is in the Stages section. */
export const SCOPE_BLOCKS: readonly string[] = ['scales', 'optics'];

/** The section a main-level block is rendered in: each block is in exactly one. */
export function sectionOfBlock(block: string): SetupSection {
  return SCOPE_BLOCKS.includes(block) ? 'scope' : 'run';
}

/** One session as the setup page knows it. */
export interface SetupRow {
  /** Its stream ref (`PlannedSession.stream`). */
  stream: string;
  /** Null while it is being read, when it could not be, or for a live stream. */
  info: Pick<FrameSourceInfo, 'frameCount' | 'width' | 'height' | 'fps'> | null;
  error: string | null;
}

/** What a Run pressed now would read. */
export interface RunScope {
  /** Runs it starts: 1, or the plan's steps. */
  steps: number;
  /** Sessions in those runs (a session in two steps counts twice). */
  sessions: number;
  /** Their frames; null when a session's are not known. */
  frames: number | null;
  /** Recording length of those frames at each session's own rate, s; null when a rate or a count is not known. */
  seconds: number | null;
  /** The distinct frame widths among them, px. */
  widths: number[];
}

/** The rows a Run pressed now would read: all (one session), or each plan step's (undefined: not a row). */
function scopeRows(
  rows: readonly SetupRow[],
  plan: readonly { streams: readonly string[] }[] | null,
): (SetupRow | undefined)[] {
  const byRef = new Map(rows.map((r) => [r.stream, r]));
  return plan === null ? [...rows] : plan.flatMap((g) => g.streams.map((s) => byRef.get(s)));
}

/**
 * The scope of a Run: `plan` null is a project of one session (its only row); else the plan's
 * steps, each with its stream refs.
 */
export function runScope(
  rows: readonly SetupRow[],
  plan: readonly { streams: readonly string[] }[] | null,
): RunScope {
  const picked = scopeRows(rows, plan);
  let frames: number | null = 0;
  let seconds: number | null = 0;
  const widths = new Set<number>();
  for (const r of picked) {
    const i = r?.info ?? null;
    if (!i || !Number.isFinite(i.frameCount)) {
      frames = null;
      seconds = null;
      continue;
    }
    widths.add(i.width);
    if (frames !== null) frames += i.frameCount;
    if (seconds !== null) seconds = i.fps ? seconds + i.frameCount / i.fps : null;
  }
  return {
    steps: plan === null ? 1 : plan.length,
    sessions: picked.length,
    frames: picked.length === 0 ? null : frames,
    seconds: picked.length === 0 ? null : seconds,
    widths: [...widths].sort((a, b) => a - b),
  };
}

/** A length of time as `m:ss` or `h:mm:ss`. */
export function fmtClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Which stages a run started now would have. */
export interface StagePlan {
  /** The run has a Final settle (it has look-back, at any Look-back level). */
  finalSettle: boolean;
  /** Extract follows Discover. */
  extract: boolean;
  /**
   * A live stream: Discover has no known end, there is no Final settle, and whether an Extract
   * follows is the source's to decide, so none is shown as planned.
   */
  live: boolean;
}

/**
 * The run's stages in order, for a `StageTrack` nothing has started on: a stage that will run is
 * `waiting`, one that will not is `off`. Every stage that runs gets the same width and an `off`
 * one half of it: the track shows the order, not how long each takes.
 */
export function stagePreview(plan: StagePlan): StageSegment[] {
  const seg = (id: string, label: string, hue: 'discover' | 'settle' | 'extract', on: boolean) =>
    ({
      id,
      label,
      hue,
      weight: on ? 2 : 1,
      state: on ? 'waiting' : 'off',
      title: on ? `${label}: will run` : `${label}: not in this run`,
    }) satisfies StageSegment;
  return [
    seg('discover', 'Discover', 'discover', true),
    seg('settle', 'Final settle', 'settle', plan.finalSettle && !plan.live),
    seg('extract', 'Extract', 'extract', plan.extract && !plan.live),
  ];
}

/** The stages as words: `Discover → Final settle → Extract`, `Discover only`, `Discover, live`. */
export function stageWords(plan: StagePlan): string {
  const names = stagePreview(plan)
    .filter((s) => s.state !== 'off')
    .map((s) => s.label);
  if (plan.live) return 'Discover, live';
  return names.length === 1 ? 'Discover only' : names.join(' → ');
}

/** The Run button's tooltip: the stages this run goes through. */
export function runTitle(plan: StagePlan): string {
  return `Run ${stageWords(plan)} with these settings`;
}

/** Why Run is held. */
export interface RunHold {
  /**
   * `wait`: the page is still reading; `hint`: nothing to run yet, and nothing wrong; `blocked`:
   * something must change first. Only `blocked` is shown as a problem.
   */
  kind: 'wait' | 'hint' | 'blocked';
  message: string;
  /** The settings field to change (a params pointer), when one is the cause. */
  pointer?: string;
}

/** What `runHold` reads. */
export interface RunHoldInput {
  /** The sessions are still being read. */
  loading: boolean;
  /** A run was asked for and is opening. */
  starting: boolean;
  rows: readonly SetupRow[];
  /** Null: a project of one session. */
  plan: readonly { streams: readonly string[] }[] | null;
  /** The plan's errors (`ProjectStore.planErrors`). */
  planErrors: readonly string[];
  /** The footprint issue on frames `width` px wide (0: width unknown), or null. */
  footprintIssue: (width: number) => string | null;
  /** Another request the run cannot start with, on frames `width` px wide (0: unknown), or null. */
  layerIssue: (width: number) => { message: string; pointer: string } | null;
  /** Fields holding text that is not a valid value: pointer to `Title: message`. */
  invalid: Readonly<Record<string, string>>;
  /** A frame rate override applies to the run of stream `ref` (`FPS_OVERRIDE_POINTER`). */
  fpsOverridden: (ref: string) => boolean;
}

/** The field that gives a recording without a frame rate one. */
export const FPS_OVERRIDE_POINTER = '/time/fps_override';

/** Why Run is held when a recording in the run has no frame rate and no override is set. */
export const FPS_MISSING = "Set the frame rate: the files don't record it";

/** The field a footprint out of range is changed at. */
export const FOOTPRINT_POINTER = '/scales/footprint_spread';

/**
 * Why Run cannot start now, or null when it can. In order: still reading, nothing to run, the
 * plan's errors, a recording in the run without a frame rate and without an override, a
 * footprint out of range or another request the engine would refuse (`layerIssue`) on any frame
 * width in the run, a field with invalid text. A live stream has no frames to check before Run
 * (its source reports its rate when it connects), so it is held only by its fields.
 */
export function runHold(i: RunHoldInput): RunHold | null {
  if (i.starting) return { kind: 'wait', message: 'Opening…' };
  if (i.loading) return { kind: 'wait', message: 'Reading the sessions…' };
  if (i.plan !== null && i.plan.length === 0)
    return {
      kind: 'hint',
      message: 'The plan has no steps: select sessions above and add a step.',
    };
  if (i.planErrors.length > 0) return { kind: 'blocked', message: i.planErrors[0] };
  if (i.plan === null) {
    const bad = i.rows.find((r) => r.error);
    if (bad?.error) return { kind: 'blocked', message: bad.error };
  }
  const scope = runScope(i.rows, i.plan);
  const unrated = scopeRows(i.rows, i.plan).find(
    (r): r is SetupRow =>
      r !== undefined &&
      r.info !== null &&
      !(r.info.fps && r.info.fps > 0) &&
      !i.fpsOverridden(r.stream),
  );
  if (unrated)
    return {
      kind: 'blocked',
      message: i.rows.length > 1 ? `${FPS_MISSING} (${unrated.stream})` : FPS_MISSING,
      pointer: FPS_OVERRIDE_POINTER,
    };
  for (const w of scope.widths.length > 0 ? scope.widths : [0]) {
    const issue = i.footprintIssue(w);
    if (issue)
      return {
        kind: 'blocked',
        message: scope.widths.length > 1 ? `${issue} (frames ${w} px wide)` : issue,
        pointer: FOOTPRINT_POINTER,
      };
  }
  for (const w of scope.widths.length > 0 ? scope.widths : [0]) {
    const issue = i.layerIssue(w);
    if (issue)
      return {
        kind: 'blocked',
        message: scope.widths.length > 1 ? `${issue.message} (frames ${w} px wide)` : issue.message,
        pointer: issue.pointer,
      };
  }
  const [pointer] = Object.keys(i.invalid);
  if (pointer) return { kind: 'blocked', message: i.invalid[pointer], pointer };
  return null;
}
