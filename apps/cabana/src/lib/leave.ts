// What leaving the session or the app loses in CaBaNA, for `useLeaveGuard` (in Shell).

import { ANALYSES, ANALYSIS_IDS, anyRunning } from './analyses.ts';
import { unsaved } from './project-store.ts';

/** True while an analysis runs (they share one worker). */
export const analysisRunning = anyRunning;

/**
 * True while a finished analysis run is shown but not saved into the project (quick looks are
 * previews and never saved), or imported behaviour is kept in the page but not saved.
 */
export function resultsUnsaved(): boolean {
  if (unsaved().size > 0) return true;
  return ANALYSIS_IDS.some((id) => {
    const run = ANALYSES[id].run();
    return run !== null && run.savedAs === null && run.quickLook !== true;
  });
}
