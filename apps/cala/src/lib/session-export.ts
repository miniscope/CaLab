/**
 * One session of a run as its results describe it, and the `meta_json.session` block of its
 * export. The files go through the run's `ResultsSink` (`@calab/project`), each session's export
 * at the session's path below the run folder (`docs/projects.md`).
 */
import { boundaryFlagJson, type BoundaryFlag } from './boundary-flags.ts';
import type { LibraryMode } from './session-run.ts';

/** One session as the results describe it. */
export interface SessionRecord {
  index: number;
  name: string;
  /** Its folder relative to the picked data folder (including that folder's name). */
  dir: string;
  /** Its results folder relative to the run folder. */
  resultsPath: string;
  /** First frame on the run's axis (Joint) or 0 (Separate), and its frame count. */
  startFrame: number;
  frames: number;
  fps: number | null;
  /** `recordingStartTime` from metaData.json, ms since the epoch. */
  recordingStartMs: number | null;
  status: 'pending' | 'written' | 'skipped' | 'failed';
  /** Why it was skipped or failed. */
  note?: string;
  /** Joint: the health flag of the boundary this session starts with (sessions 2..; `boundary-flags.ts`). */
  boundary?: BoundaryFlag;
}

/** The `meta_json.session` block of a session's export. */
export function exportSessionBlock(
  s: SessionRecord,
  mode: LibraryMode,
  sessions: number,
): Record<string, unknown> {
  return {
    mode,
    index: s.index,
    count: sessions,
    name: s.name,
    path: s.dir,
    start_frame: s.startFrame,
    frames: s.frames,
    ...(s.boundary ? { boundary: boundaryFlagJson(s.boundary) } : {}),
  };
}
