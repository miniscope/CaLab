// Median of three kernel estimates in joint shape, and the frame-noise test that decides
// whether the trace-only estimate may vote.
//
// Three routes estimate the kernel of a recording independently: the loop with the plain
// shape fit, the loop with the count realignment, and the trace-only kernel (solver
// `trace_kernel`), which never sees the counts. No route can tell from the inside that it
// has failed, but they fail for different reasons, so the kernel used is their geometric
// median: the point with the smallest summed distance to the three, measured in
// (log time to peak, log FWHM) so that the shape is kept as one object. Two routes that
// agree outvote the third; three that disagree give a point between them. No route is
// weighted and nothing is tuned.

import { tauToShape, shapeToTau } from '@calab/compute';
import { median } from './math-utils.ts';

export interface Kernel {
  tauRise: number;
  tauDecay: number;
}

/** (log tPeak, log FWHM) of a kernel; a collapsed kernel (rise = decay) is read as kernel.rs
 *  builds it, with the rise at half the decay. */
function logShape(k: Kernel): [number, number] | null {
  const tauRise = k.tauDecay <= k.tauRise * (1 + 1e-6) ? k.tauDecay * 0.5 : k.tauRise;
  const s = tauToShape(tauRise, k.tauDecay);
  if (!s || !(s.tPeak > 0) || !(s.fwhm > 0)) return null;
  return [Math.log(s.tPeak), Math.log(s.fwhm)];
}

export interface MedianKernel {
  kernel: Kernel;
  /** Index of the route the median falls on, or null when it lies between them. */
  vertex: number | null;
}

/**
 * Geometric median (Fermat point) of three kernels in (log time to peak, log FWHM).
 * Returns null when a kernel has no shape. When the median falls on one of the three,
 * that kernel is returned unchanged.
 */
export function medianKernel3(kernels: readonly [Kernel, Kernel, Kernel]): MedianKernel | null {
  const x: Array<[number, number]> = [];
  for (const k of kernels) {
    const s = logShape(k);
    if (!s) return null;
    x.push(s);
  }
  const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  // A vertex is the median when the unit pulls of the other two sum to at most one.
  for (let j = 0; j < 3; j++) {
    let gx = 0;
    let gy = 0;
    for (let k = 0; k < 3; k++) {
      if (k === j) continue;
      const d = Math.max(dist(x[j], x[k]), 1e-15);
      gx += (x[j][0] - x[k][0]) / d;
      gy += (x[j][1] - x[k][1]) / d;
    }
    if (Math.hypot(gx, gy) <= 1) return { kernel: { ...kernels[j] }, vertex: j };
  }
  // Interior point: Weiszfeld iteration from the centroid.
  let u: [number, number] = [(x[0][0] + x[1][0] + x[2][0]) / 3, (x[0][1] + x[1][1] + x[2][1]) / 3];
  for (let it = 0; it < 2000; it++) {
    let wx = 0;
    let wy = 0;
    let w = 0;
    for (const p of x) {
      const d = Math.max(dist(p, u), 1e-15);
      wx += p[0] / d;
      wy += p[1] / d;
      w += 1 / d;
    }
    const v: [number, number] = [wx / w, wy / w];
    const step = dist(u, v);
    u = v;
    if (step < 1e-12) break;
  }
  const tau = shapeToTau(Math.exp(u[0]), Math.exp(u[1]));
  if (tau) return { kernel: { tauRise: tau.tauRise, tauDecay: tau.tauDecay }, vertex: null };
  // Shape outside the bi-exponential family's range: the route closest to the median.
  let best = 0;
  for (let j = 1; j < 3; j++) if (dist(x[j], u) < dist(x[best], u)) best = j;
  return { kernel: { ...kernels[best] }, vertex: best };
}

/**
 * Frame-noise statistic of a recording: the median over cells of the lag-1 autocorrelation
 * of each trace's second differences.
 *
 * The trace-only kernel assumes the noise of neighbouring frames is independent. Second
 * differences remove the slow calcium signal and leave mostly noise; for independent noise
 * their lag-1 autocorrelation is negative (-2/3 for white noise). Frames that were
 * interpolated or smoothed share noise, and the value turns positive. The sign is the test:
 * positive means the assumption does not hold for this recording.
 *
 * Cells with a non-finite sample or no variation are left out. Returns null when no cell
 * can be read.
 */
export function frameNoiseStat(traces: ReadonlyArray<ArrayLike<number>>): number | null {
  const vals: number[] = [];
  for (const y of traces) {
    const n = y.length;
    if (n < 5) continue;
    let finite = true;
    const d = new Float64Array(n - 2);
    let mean = 0;
    for (let i = 0; i < n - 2; i++) {
      const v = y[i + 2] - 2 * y[i + 1] + y[i];
      if (!Number.isFinite(v)) {
        finite = false;
        break;
      }
      d[i] = v;
      mean += v;
    }
    if (!finite) continue;
    mean /= n - 2;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n - 2; i++) {
      const a = d[i] - mean;
      den += a * a;
      if (i + 1 < n - 2) num += a * (d[i + 1] - mean);
    }
    if (den > 0) vals.push(num / den);
  }
  return vals.length === 0 ? null : median(vals);
}
