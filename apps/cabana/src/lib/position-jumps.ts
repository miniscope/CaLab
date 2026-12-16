/**
 * Choices for flagged position jumps, as CaBaNA makes them (`position-corrections.ts` there). Leave
 * out treats the frames inside a jump as lost: they go in `preprocess.tracking.exclude_frames`, and
 * gap filling decides whether they are filled. Keep records that the jump was looked at and is real
 * (the QC record's `position_jumps.kept_frames`). Frames are camera frame numbers from the position
 * file, so the choices apply to the same file however it is sorted.
 */
import type { QcEvent } from '../workers/cabana-types.ts';

export type JumpChoice = 'leave_out' | 'keep';

/**
 * Rows of the position file a jump would replace: those between the last good row before it and
 * the first good row after it. A single step has none: the position moved and stayed.
 */
export function jumpRows(e: QcEvent): number[] {
  if (e.kind !== 'jump') return [];
  const n = Math.max(0, e.last_sample - e.first_sample - 1);
  return Array.from({ length: n }, (_, i) => e.first_sample + 1 + i);
}

/** Camera frame numbers of a jump's rows; empty without frame numbers. */
export function jumpFrames(e: QcEvent, frames: Int32Array | null | undefined): number[] {
  return frames ? jumpRows(e).map((i) => frames[i]) : [];
}

/** The saved choice of a jump: from its first frame, as CaBaNA reads it. */
export function savedChoice(
  frames: readonly number[],
  excluded: ReadonlySet<number>,
  kept: ReadonlySet<number>,
): JumpChoice | undefined {
  if (!frames.length) return undefined;
  if (excluded.has(frames[0])) return 'leave_out';
  if (kept.has(frames[0])) return 'keep';
  return undefined;
}

/**
 * The excluded and kept frames after `choices` (jump index → choice or undefined for not decided).
 * Frames of other jumps and excluded frames that belong to no jump are left as they were.
 */
export function applyChoices(
  jumps: readonly number[][],
  choices: ReadonlyMap<number, JumpChoice | undefined>,
  excluded: readonly number[],
  kept: readonly number[],
): { excluded: number[]; kept: number[] } {
  const ex = new Set(excluded);
  const kp = new Set(kept);
  for (const [i, c] of choices) {
    for (const f of jumps[i] ?? []) {
      ex.delete(f);
      kp.delete(f);
      if (c === 'leave_out') ex.add(f);
      else if (c === 'keep') kp.add(f);
    }
  }
  const sorted = (s: Set<number>) => [...s].sort((a, b) => a - b);
  return { excluded: sorted(ex), kept: sorted(kp) };
}

/** Seconds as m:ss.s. */
export const clock = (t: number): string =>
  `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
