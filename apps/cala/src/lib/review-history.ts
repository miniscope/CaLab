/**
 * What the history reviews share (`review-pool.ts` runs them): the history a
 * review looks back over (`REVIEW_HISTORY_S`, `recentWindows`), the rows it
 * scans between two yields, and the candidate count of a review's result.
 */
/** Grid rows scanned between two looks at the message queue. */
export const REVIEW_ROWS_PER_STEP = 4;
/** The recording time a review looks back over, s: the most recent windows covering it. */
export const REVIEW_HISTORY_S = 600;
/** The frame rate assumed when the run's params give none, Hz. */
const FALLBACK_FPS = 20;

const HEADER = 6;

/** Candidates in the array of `HistoryReview.finish`. */
export function candidateCount(wire: Float32Array): number {
  let n = 0;
  for (let at = 0; at + HEADER <= wire.length; at += HEADER + wire[at + 2] * wire[at + 3]) n++;
  return n;
}

/** A candidate's place and scores: its footprint's weighted centre (frame px) and its gain and events z. */
export interface CandidateCentre {
  y: number;
  x: number;
  gainZ: number;
  eventsZ: number;
}

/** The candidates of a review's array (`HistoryReview.finish`) as centres (`?debug`: the review log). */
export function candidateCentres(wire: Float32Array): CandidateCentre[] {
  const out: CandidateCentre[] = [];
  for (let at = 0; at + HEADER <= wire.length;) {
    const [y0, x0, h, w, gainZ, eventsZ] = wire.subarray(at, at + HEADER);
    let sum = 0;
    let sy = 0;
    let sx = 0;
    for (let i = 0; i < h * w; i++) {
      const v = Math.max(0, wire[at + HEADER + i]);
      sum += v;
      sy += v * Math.floor(i / w);
      sx += v * (i % w);
    }
    out.push({
      y: y0 + (sum > 0 ? sy / sum : (h - 1) / 2),
      x: x0 + (sum > 0 ? sx / sum : (w - 1) / 2),
      gainZ,
      eventsZ,
    });
    at += HEADER + h * w;
  }
  return out;
}

/** The run's resolved params (`run-params.ts`) ask for the history review (`factors.history_review`). */
export function reviewOn(params: string): boolean {
  try {
    const p = JSON.parse(params) as { engine?: { factors?: { history_review?: unknown } } };
    return p.engine?.factors?.history_review === true;
  } catch {
    return false;
  }
}

/** Frames of `REVIEW_HISTORY_S` at the frame rate of the run's resolved params (`engine.fps`). */
export function historyFrames(params: string): number {
  let fps = FALLBACK_FPS;
  try {
    const v = (JSON.parse(params) as { engine?: { fps?: unknown } }).engine?.fps;
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) fps = v;
  } catch {
    // Not resolved params: the fallback rate.
  }
  return Math.max(1, Math.round(REVIEW_HISTORY_S * fps));
}

/**
 * The indices of the most recent windows that cover `frames` frames (at least
 * one, when there is one), in stream order. `windows` may come in any order
 * (a compress pool finishes them out of order).
 */
export function recentWindows(
  windows: readonly { index: number; frames: number }[],
  frames: number,
): number[] {
  const sorted = [...windows].sort((a, b) => a.index - b.index);
  let covered = 0;
  let first = sorted.length;
  while (first > 0 && (covered < frames || first === sorted.length)) {
    first--;
    covered += sorted[first].frames;
  }
  return sorted.slice(first).map((w) => w.index);
}
