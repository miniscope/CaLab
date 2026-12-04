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

/** The question while an analysis runs. */
export const ANALYSIS_BUSY_MESSAGE = 'An analysis is running. Leave and lose it?';

/** What going back to the project page loses: a running analysis and the shown runs. */
export const SESSION_GUARD = {
  busy: analysisRunning,
  unsaved: runsUnsaved,
  busyMessage: ANALYSIS_BUSY_MESSAGE,
};

/** What leaving the project or the app loses: also behaviour imported but not saved. */
export const APP_GUARD = {
  busy: analysisRunning,
  unsaved: resultsUnsaved,
  busyMessage: ANALYSIS_BUSY_MESSAGE,
};
