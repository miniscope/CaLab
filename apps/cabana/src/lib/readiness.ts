/**
 * The status line under each step of the sidebar, from the selected session's resolved inputs,
 * what was read and prepared for it, and the user's review marks. Pure rules: no I/O, no signals.
 */
import type { PositionQcReport as QcReport } from '../workers/cabana-types.ts';
import type { ResolvedSession } from './resolve-inputs.ts';

/** The steps of the sidebar, in order. `project` is the row above them. */
export const STEPS = ['project', 'setup', 'viz', 'analysis', 'results'] as const;
export type Step = (typeof STEPS)[number];

/** Step names as the sidebar and the Next button say them. */
export const STEP_LABEL: Record<Step, string> = {
  project: 'Project',
  setup: 'Data setup',
  viz: 'Data visualization',
  analysis: 'Analysis',
  results: 'Results',
};

/** The step after `s`, or null at the last one. */
export function nextStep(s: Step): Step | null {
  const i = STEPS.indexOf(s);
  return i >= 0 && i < STEPS.length - 1 ? STEPS[i + 1] : null;
}

/** What the rules read about the selected session. */
export interface ReadinessFacts {
  session: ResolvedSession | null;
  /** The position checks of the prepared behavior; null when there is none yet. */
  qc: QcReport | null;
  /** Boxes of Data visualization marked reviewed, and how many there are. */
  reviewed: number;
  reviewTotal: number;
  /** The analyses whose inputs the session has, of the `analysisTotal` the app offers. */
  analysesReady: number;
  analysisTotal: number;
  /**
   * The analyses with a latest run (shown or saved) and how many of those need a rerun; absent:
   * the session's saved runs and their input state decide.
   */
  latest?: { runs: number; needRerun: number };
}

/** Position checks that flagged a problem. */
export function flaggedChecks(qc: QcReport | null): number {
  if (!qc) return 0;
  return [qc.lost_status, qc.gap_status, qc.dropped_status, qc.jump_status, qc.fast_status].filter(
    (s) => s === 'flagged',
  ).length;
}

const readable = (s: string) => s === 'ok' || s === 'stale';

/** The Data setup status: "Complete", or the first input that is missing. */
export function setupStatus(s: ResolvedSession): string {
  if (!readable(s.activity.status)) return 'Neural data missing';
  if (!s.folder && !readable(s.footprints.status)) return 'Footprints missing';
  if (s.behavior.status === 'importable') return 'Behavior to import';
  if (s.behavior.status !== 'ok') return 'Behavior missing';
  if (s.activity.status === 'stale' || s.footprints.status === 'stale') return 'Inputs out of date';
  return 'Complete';
}

/** The status line of every step; a step with no session says why it is closed. */
export function stepStatus(f: ReadinessFacts): Record<Step, string> {
  const s = f.session;
  if (!s) {
    const closed = 'Open a session first';
    return { project: '', setup: closed, viz: closed, analysis: closed, results: closed };
  }
  const flagged = flaggedChecks(f.qc);
  const runs = s.cabana.runs;
  return {
    project: s.label ?? s.session,
    setup: setupStatus(s),
    viz:
      `${f.reviewed} of ${f.reviewTotal} reviewed` + (flagged > 0 ? ` · ${flagged} flagged` : ''),
    analysis: `${f.analysesReady} of ${f.analysisTotal} ready`,
    results: f.latest
      ? f.latest.runs === 0
        ? 'No results yet'
        : f.latest.needRerun > 0
          ? `${f.latest.needRerun} of ${f.latest.runs} need a rerun`
          : 'Results available'
      : runs === 0
        ? 'No results yet'
        : s.cabana.state === 'stale'
          ? 'Results need a rerun'
          : 'Results available',
  };
}
