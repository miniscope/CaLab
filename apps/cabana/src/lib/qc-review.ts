/**
 * The review state of the three QC pop-ups (position, behavior, timing) of the open session, kept in
 * its QC record (`qc-record-store.ts`). Two buttons end a review: Apply / Mark reviewed, and Continue
 * without fixing. Both count as looked at, as in CaBaNA; Continue also records that the problems
 * were left. The computed result of a check (pass, warn, fail) is separate and never stored here.
 */
import { opened, session } from './project-store.ts';
import { recordOf, updateRecord } from './qc-record-store.ts';
import { markReviewed, type ReviewBox } from './review-marks.ts';
import type { QcRecord } from './qc-record.ts';

export type QcGroup = 'position' | 'behavior' | 'timing';

/** CaBaNA's test ids (`qc.reviewed`) and section id (`qc.continued_without_fixing`) per group. */
const GROUP: Record<QcGroup, { tests: string[]; section: string; box: ReviewBox | null }> = {
  position: { tests: ['position'], section: 'position', box: 'arena' },
  behavior: {
    tests: ['zone_annotations', 'behavior_annotations'],
    section: 'annotations',
    box: 'behavior',
  },
  timing: { tests: ['timing'], section: 'timing', box: null },
};

/** Reviewed: looked at and accepted. Continued: looked at, problems left. Null: not looked at. */
export type ReviewState = 'reviewed' | 'continued' | null;

function current(): { project: string; session: string } | null {
  const p = opened();
  const s = session();
  return p && s ? { project: p.folder.rootName, session: s.session } : null;
}

/** The open session's record (reactive), empty when no session is open. */
export function currentRecord(): QcRecord | null {
  const c = current();
  return c ? recordOf(c.project, c.session) : null;
}

/** The review state of a group in the open session (reactive). */
export function reviewState(group: QcGroup): ReviewState {
  const r = currentRecord();
  if (!r) return null;
  const g = GROUP[group];
  if (r.continued_without_fixing.includes(g.section)) return 'continued';
  return g.tests.every((t) => r.reviewed.includes(t)) ? 'reviewed' : null;
}

const without = (xs: string[], drop: string[]) => xs.filter((x) => !drop.includes(x));

/** Record the end of a review: `continued` when problems were left. Call inside a click. */
export function endReview(group: QcGroup, continued: boolean): void {
  const c = current();
  if (!c) return;
  const g = GROUP[group];
  // The box's own mark keeps the browser copy in step; it also writes the tests to the record.
  if (g.box) markReviewed(c.project, c.session, g.box);
  updateRecord(c.project, c.session, (r) => ({
    ...r,
    reviewed: [...without(r.reviewed, g.tests), ...g.tests],
    continued_without_fixing: continued
      ? [...without(r.continued_without_fixing, [g.section]), g.section]
      : without(r.continued_without_fixing, [g.section]),
  }));
}

/** Camera frame numbers of jumps looked at and kept as real (reactive). */
export const keptFrames = (): number[] => currentRecord()?.position_jumps.kept_frames ?? [];

/** Replace the kept jump frames. Call inside a click. */
export function setKeptFrames(frames: readonly number[]): void {
  const c = current();
  if (!c) return;
  const kept = [...new Set(frames)].sort((a, b) => a - b);
  updateRecord(c.project, c.session, (r) => ({ ...r, position_jumps: { kept_frames: kept } }));
}
