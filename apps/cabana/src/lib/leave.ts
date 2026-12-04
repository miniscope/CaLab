// What leaving the session or the app loses in CaBaNA, for `useLeaveGuard` (in Shell).

import { ANALYSES, ANALYSIS_IDS, anyRunning } from './analyses.ts';
import { unsaved } from './project-store.ts';

/** True while an analysis runs (they share one worker). */
export const analysisRunning = anyRunning;

/**
 * True while a finished analysis run is shown but not saved (into the project, a zip, or the
 * example's memory). Quick looks are previews, never saved, so they do not count.
 */
export function runsUnsaved(): boolean {
  return ANALYSIS_IDS.some((id) => {
    const run = ANALYSES[id].run();
    return run !== null && run.savedAs === null && run.quickLook !== true;
  });
}

/** True while a shown run or behaviour imported into the page is not saved. */
export function resultsUnsaved(): boolean {
  return unsaved().size > 0 || runsUnsaved();
}

/** What going back to the project page could lose: a running analysis or unsaved shown runs. */
export const sessionAtRisk = (): boolean => analysisRunning() || runsUnsaved();

/** What leaving the project or the app could lose: also behaviour imported but not saved. */
export const appAtRisk = (): boolean => analysisRunning() || resultsUnsaved();
