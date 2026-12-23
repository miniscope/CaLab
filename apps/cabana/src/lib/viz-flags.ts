/**
 * Where the QC checks flagged the session, as times on the neural clock, for marking on the
 * Data visualization plots: position QC events (lost stretches, jumps, dropped frames) and the
 * annotation bouts the behavior checks flag. Display only: no check is run or changed here.
 */
import { flaggedBouts } from './behavior-checks.ts';
import { framesIn } from './timeline-model.ts';
import type { BehaviorQcResult, QcEventKind } from '../workers/cabana-types.ts';
import type { NeuralEpochSet } from './prepare-behavior.ts';

/** One flagged stretch of time. */
export interface FlagSpan {
  kind: QcEventKind | 'annotation';
  start_s: number;
  stop_s: number;
}

/** The checks that flag single bouts of an annotation file. */
const BOUT_CHECKS = ['errors', 'short', 'close'] as const;

/** The flagged bouts of every epoch set, each once however many checks flag it. */
export function annotationSpans(
  sets: readonly NeuralEpochSet[],
  qc: BehaviorQcResult | null,
): FlagSpan[] {
  if (!qc) return [];
  return qc.epochs.flatMap((e, i) => {
    const set = sets[i];
    if (!set || 'error' in e.qc) return [];
    const q = e.qc;
    const hit = new Map<number, FlagSpan>();
    for (const check of BOUT_CHECKS)
      for (const b of flaggedBouts(set, q, check))
        hit.set(b.index, { kind: 'annotation', start_s: b.start_s, stop_s: b.stop_s });
    return [...hit.values()];
  });
}

/**
 * The frame to mark for each span: the first frame inside it (or its start, when it is shorter
 * than a frame) where the position is known. A span with no known position is skipped, so a
 * lost stretch is marked only where it leaves a position to ring.
 */
export function ringFrames(
  spans: readonly FlagSpan[],
  frameTimes: ArrayLike<number>,
  xCm: ArrayLike<number>,
  yCm: ArrayLike<number>,
): number[] {
  const out: number[] = [];
  for (const s of spans) {
    const [f0, f1] = framesIn(frameTimes, { t0: s.start_s, t1: s.stop_s });
    const last = Math.max(f1, f0 + 1);
    for (let f = f0; f < last && f < frameTimes.length; f++) {
      if (Number.isFinite(xCm[f]) && Number.isFinite(yCm[f])) {
        out.push(f);
        break;
      }
    }
  }
  return [...new Set(out)];
}
