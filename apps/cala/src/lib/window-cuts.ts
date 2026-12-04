/**
 * Where a recording's compression windows start and end. Both compression routes cut by the same
 * rule: the CPU feed (`CompressFeed`, the run's `factors.window_frames`) and the GPU runner
 * (`CompressRunner`, the GPU compressor's window length).
 */

/** A compression window: stream frames `[start, start + frames)`. */
export interface WindowCut {
  start: number;
  frames: number;
}

/**
 * The windows of a recording of `frameCount` frames whose sessions 1.. start at `sessionStarts`
 * (a plan's `boundaries`; frame 0 is always a session start, and starts outside `(0, frameCount)`
 * are ignored). Every session start is a window start; within a session the windows are
 * `window` frames long from its first frame, the last one shorter. A session whose remainder is
 * one frame ends in windows of `window - 1` and 2 frames instead, since a window of one frame
 * cannot be compressed. The windows cover `[0, frameCount)` in order, without a gap, and none is
 * longer than `window`.
 *
 * Null when the recording cannot be cut without a window of one frame: a session of one frame,
 * or `window` 2 with a session of odd length. Null too for a stream whose end is not known
 * (`frameCount` not finite). Throws on `window` below 2.
 */
export function windowCuts(
  sessionStarts: readonly number[],
  frameCount: number,
  window: number,
): WindowCut[] | null {
  if (!Number.isInteger(window) || window < 2) {
    throw new RangeError(`windowCuts needs a window of at least 2 frames (got ${window}).`);
  }
  if (!Number.isFinite(frameCount) || frameCount < 1) return null;
  const n = Math.floor(frameCount);
  const starts = [
    0,
    ...[...new Set(sessionStarts)]
      .filter((s) => Number.isInteger(s) && s > 0 && s < n)
      .sort((a, b) => a - b),
  ];
  const cuts: WindowCut[] = [];
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    const length = (starts[i + 1] ?? n) - start;
    const full = Math.floor(length / window);
    const rest = length % window;
    if (rest === 1 && (full === 0 || window === 2)) return null;
    const sizes: number[] = Array<number>(full).fill(window);
    if (rest === 1) {
      sizes[full - 1] = window - 1;
      sizes.push(2);
    } else if (rest > 0) sizes.push(rest);
    let at = start;
    for (const frames of sizes) {
      cuts.push({ start: at, frames });
      at += frames;
    }
  }
  return cuts;
}

/**
 * The first frame after the window of `cuts` that holds stream frame `frame` (null: no window
 * holds it). `cuts` as `windowCuts` returns them.
 */
export function cutEnd(cuts: readonly WindowCut[], frame: number): number | null {
  let lo = 0;
  let hi = cuts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cuts[mid];
    if (frame < c.start) hi = mid - 1;
    else if (frame >= c.start + c.frames) lo = mid + 1;
    else return c.start + c.frames;
  }
  return null;
}
