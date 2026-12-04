// Tab logic for the analysis panel (components/charts/AnalysisPanel.tsx),
// kept out of the component so it can be unit-tested without the charts.

import type { RunState } from './iteration-store.ts';

export type AnalysisTab = 'asymptote' | 'kernel' | 'sessions' | 'results';

/** The analysis tabs in order: Sessions only for a load of several sessions. */
export function analysisTabs(joint: boolean): AnalysisTab[] {
  return joint
    ? ['asymptote', 'kernel', 'sessions', 'results']
    : ['asymptote', 'kernel', 'results'];
}

/** `current`, or Asymptote when `current` is not among the tabs shown. */
export function shownTab(current: AnalysisTab, joint: boolean): AnalysisTab {
  return analysisTabs(joint).includes(current) ? current : 'asymptote';
}

/**
 * Automatic tab moves on run-state changes. Only the two "auto" tabs move each
 * other, so a user who chose Kernel or Sessions stays there:
 *  - a fresh start (not a resume) brings Results back to Asymptote;
 *  - a run that ends (finished or stopped) moves Asymptote to Results.
 */
export function nextTabForRunState(
  state: RunState,
  prev: RunState | undefined,
  current: AnalysisTab,
): AnalysisTab {
  if (state === 'running' && prev !== 'paused' && current === 'results') return 'asymptote';
  if (state === 'complete' && prev !== 'complete' && current === 'asymptote') return 'results';
  return current;
}
