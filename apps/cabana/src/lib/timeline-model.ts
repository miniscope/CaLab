/**
 * The numbers behind the session timeline: display ranges, the frames in a time window, and
 * per-pixel-column reductions of a cells x frames matrix. Pure; the canvas code is
 * `components/Timeline.tsx`.
 *
 * Every display range is declared (a default set once at load, or an explicit "Fit" by the user)
 * and never follows the data while it is viewed.
 */

/** A declared display range of a value axis; `lo < hi`. */
export interface ValueRange {
  lo: number;
  hi: number;
}

/** A time window on the neural clock, seconds; `t0 < t1`. */
export interface TimeWindow {
  t0: number;
  t1: number;
}

/** The q-quantile (q in [0, 1]) of the finite values of `xs`, by linear interpolation; NaN when none. */
export function finiteQuantile(xs: ArrayLike<number>, q: number): number {
  const v: number[] = [];
  for (let i = 0; i < xs.length; i++) if (Number.isFinite(xs[i])) v.push(xs[i]);
  if (v.length === 0) return Number.NaN;
  v.sort((a, b) => a - b);
  const pos = Math.min(Math.max(q, 0), 1) * (v.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

/** At most `max` values of `xs`, taken at an even stride (a deterministic subsample). */
export function strided(xs: ArrayLike<number>, max: number): number[] {
  const step = Math.max(1, Math.ceil(xs.length / max));
  const out: number[] = [];
  for (let i = 0; i < xs.length; i += step) out.push(xs[i]);
  return out;
}

/** Values drawn for the default range: the upper tail that sparse activity needs headroom for. */
const DEFAULT_HI_QUANTILE = 0.999;
/** Samples of a matrix used to set a range. */
const RANGE_SAMPLES = 200_000;

/**
 * The default range of an activity matrix, set once when it loads: from 0 (or the 0.1 % quantile
 * when values go negative) to its 99.9 % quantile, so a handful of large events does not set the
 * scale. An all-equal matrix gets a unit range above its value.
 */
export function defaultValueRange(values: ArrayLike<number>): ValueRange {
  const s = strided(values, RANGE_SAMPLES);
  const q0 = finiteQuantile(s, 0.001);
  const hi = finiteQuantile(s, DEFAULT_HI_QUANTILE);
  const lo = q0 < 0 ? q0 : 0;
  if (!Number.isFinite(hi)) return { lo: 0, hi: 1 };
  if (hi > lo) return { lo, hi };
  const max = finiteQuantile(s, 1);
  return max > lo ? { lo, hi: max } : { lo, hi: lo + 1 };
}

/** First index in sorted `t` with `t[i] >= x` (`t.length` when none). */
export function lowerBound(t: ArrayLike<number>, x: number): number {
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (t[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The half-open frame range `[first, end)` of sorted `frameTimes` inside `w`. */
export function framesIn(frameTimes: ArrayLike<number>, w: TimeWindow): [number, number] {
  return [lowerBound(frameTimes, w.t0), lowerBound(frameTimes, w.t1)];
}

/**
 * One row of a cells x frames matrix over `w`, reduced to `px` columns: the mean of the frames
 * whose time falls in each column. A column with no frame is NaN (the heatmap draws it as
 * missing, never as zero).
 */
export function columnMeans(
  values: ArrayLike<number>,
  row: number,
  frames: number,
  frameTimes: ArrayLike<number>,
  w: TimeWindow,
  px: number,
): Float32Array {
  const out = new Float32Array(px).fill(Number.NaN);
  const [a, b] = framesIn(frameTimes, w);
  const span = w.t1 - w.t0;
  const sum = new Float64Array(px);
  const n = new Uint32Array(px);
  for (let f = a; f < b; f++) {
    const x = values[row * frames + f];
    if (!Number.isFinite(x)) continue;
    const c = Math.min(px - 1, Math.floor(((frameTimes[f] - w.t0) / span) * px));
    sum[c] += x;
    n[c]++;
  }
  for (let c = 0; c < px; c++) if (n[c] > 0) out[c] = sum[c] / n[c];
  return out;
}

/** A value's position on `r` in [0, 1], clamped; NaN stays NaN. */
export function unit(v: number, r: ValueRange): number {
  return Math.min(1, Math.max(0, (v - r.lo) / (r.hi - r.lo)));
}

/**
 * The range that fits `values` inside `w`: from `lo` (given: a floor the data must not lower) to
 * the 99.9 % quantile of the window. This is the user's explicit "Fit"; a window with no finite
 * value keeps `fallback`.
 */
export function fitRange(
  values: ArrayLike<number>,
  row: (r: number) => number,
  rows: number,
  frames: number,
  frameTimes: ArrayLike<number>,
  w: TimeWindow,
  fallback: ValueRange,
): ValueRange {
  const [a, b] = framesIn(frameTimes, w);
  const sample: number[] = [];
  const step = Math.max(1, Math.ceil(((b - a) * rows) / RANGE_SAMPLES));
  for (let r = 0; r < rows; r++)
    for (let f = a; f < b; f += step) sample.push(values[row(r) * frames + f]);
  if (sample.length === 0) return fallback;
  return defaultValueRange(sample);
}

/** Window lengths offered for the timeline, seconds. */
export const WINDOW_LENGTHS_S = [10, 30, 60, 300] as const;

/** `w` moved to start at `t0`, kept inside `[lo, hi]` and at its length (the whole span when longer). */
export function placeWindow(len: number, t0: number, lo: number, hi: number): TimeWindow {
  if (len >= hi - lo) return { t0: lo, t1: hi };
  const s = Math.min(Math.max(t0, lo), hi - len);
  return { t0: s, t1: s + len };
}

/** Speed-lane multiple of the moving threshold (`preprocess.speed.min_cm_s`) that sets the default range. */
export const SPEED_RANGE_MULTIPLE = 10;

/**
 * The default upper end of the speed lane, cm/s, declared from the settings: ten times the speed
 * below which a frame does not count as moving, so a walking animal fills the lane. Without a
 * moving threshold it is the fastest plausible speed of the position checks.
 */
export function defaultSpeedMax(p: {
  preprocess: { speed: { min_cm_s: number } };
  qc: { max_speed_cm_s: number };
}): number {
  const min = p.preprocess.speed.min_cm_s;
  return min > 0 ? SPEED_RANGE_MULTIPLE * min : p.qc.max_speed_cm_s;
}
