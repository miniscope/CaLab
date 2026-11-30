/**
 * Discover's time left, for the step header only (it steers nothing in the run). Discover slows
 * down as the library grows, so frames left over the current rate is far too short early in a
 * run. The estimate here takes the cost of a frame (ms) as a function of the cell count, projects
 * how the cell count keeps growing over the frames left, and sums the cost over them.
 *
 * Pure: readings in, seconds out. Nothing here is tuned to a release: the cost of a frame comes
 * from this run's own readings and, where one is stored, from the cost curve a finished run
 * left on this machine (`discover-eta-run.ts`, dropped when the build of the app changes).
 */

/** One reading of a running Discover, oldest first in a list. */
export interface EtaSample {
  /** Frames processed when the reading closed. */
  frame: number;
  /** Cells in the library then. */
  cells: number;
  /** Achieved frames per wall second over the reading (0 or less: not measured). */
  fps: number;
  /** The target speed then, fps (0: Max). */
  target: number;
}

/** What a Discover run measured: the cost of a frame by the number of cells in the library. */
export interface CostCurve {
  /** Cells per bin. */
  binCells: number;
  /** Mean ms per frame of the readings with a cell count in [i * binCells, (i + 1) * binCells); null: none. */
  ms: (number | null)[];
}

/** Width of a cost curve's bins, cells. */
export const COST_BIN_CELLS = 25;

/** Readings a run needs before it says a time left, and before its cost curve is kept. */
export const MIN_ETA_SAMPLES = 20;

/** Frames a run must have read before it says a time left: earlier, the estimate swings with every reading. */
export const MIN_ETA_FRAMES = 2400;

/** A reading at or above this share of its target speed was held by the target: it bounds the cost, it does not measure it. */
const PACE_BOUND = 0.95;

/** Steps of the sum over the frames left. */
const SUM_STEPS = 100;

/** A projected cost never falls below this share of the cost now (a curve that dips is not trusted that far). */
const COST_FLOOR = 0.25;

const measured = (s: EtaSample): boolean =>
  s.fps > 0 && !(s.target > 0 && s.fps >= PACE_BOUND * s.target);

/** Least-squares slope of y on x (0 for fewer than two points or no spread in x). */
function slope(x: readonly number[], y: readonly number[]): number {
  const n = x.length;
  if (n < 2) return 0;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i] / n;
    my += y[i] / n;
  }
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (x[i] - mx) * (x[i] - mx);
    sxy += (x[i] - mx) * (y[i] - my);
  }
  return sxx > 0 ? sxy / sxx : 0;
}

/**
 * The cost curve of a run's readings (those the target speed did not hold), or null when the run
 * has too few of them to say anything.
 */
export function learnCostCurve(samples: readonly EtaSample[]): CostCurve | null {
  const sum: number[] = [];
  const count: number[] = [];
  let n = 0;
  for (const s of samples) {
    if (!measured(s) || !(s.cells >= 0)) continue;
    const b = Math.floor(s.cells / COST_BIN_CELLS);
    sum[b] = (sum[b] ?? 0) + 1000 / s.fps;
    count[b] = (count[b] ?? 0) + 1;
    n++;
  }
  if (n < MIN_ETA_SAMPLES) return null;
  const ms: (number | null)[] = [];
  let filled = 0;
  for (let b = 0; b < sum.length; b++) {
    const c = count[b] ?? 0;
    ms.push(c > 0 ? sum[b] / c : null);
    if (c > 0) filled++;
  }
  return filled >= 2 ? { binCells: COST_BIN_CELLS, ms } : null;
}

/** The cell count a curve reaches: the top of its last measured bin (0 for an empty curve). */
export function curveTopCells(curve: CostCurve): number {
  for (let b = curve.ms.length - 1; b >= 0; b--)
    if (curve.ms[b] !== null) return (b + 1) * curve.binCells;
  return 0;
}

/**
 * A curve's cost at any cell count, ms per frame: linear between the measured bins (at their
 * centres), flat below the first, and above the last continued at the slope of the top third of
 * the bins (never downward). Null for a curve with fewer than two measured bins.
 */
export function curveCost(curve: CostCurve): ((cells: number) => number) | null {
  const x: number[] = [];
  const y: number[] = [];
  curve.ms.forEach((v, b) => {
    if (v !== null && v > 0 && Number.isFinite(v)) {
      x.push((b + 0.5) * curve.binCells);
      y.push(v);
    }
  });
  const k = x.length;
  if (k < 2 || !(curve.binCells > 0)) return null;
  const top = Math.max(2, Math.ceil(k / 3));
  const rise = Math.max(0, slope(x.slice(k - top), y.slice(k - top)));
  return (cells: number): number => {
    if (cells <= x[0]) return y[0];
    if (cells >= x[k - 1]) return y[k - 1] + rise * (cells - x[k - 1]);
    let j = 1;
    while (x[j] < cells) j++;
    return y[j - 1] + ((y[j] - y[j - 1]) * (cells - x[j - 1])) / (x[j] - x[j - 1]);
  };
}

/** The cell count at `frame`, linear between the readings around it. */
function cellsAt(samples: readonly EtaSample[], frame: number): number {
  if (frame <= samples[0].frame) return samples[0].cells;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (frame <= b.frame)
      return b.frame > a.frame
        ? a.cells + ((b.cells - a.cells) * (frame - a.frame)) / (b.frame - a.frame)
        : b.cells;
  }
  return samples[samples.length - 1].cells;
}

/**
 * Wall seconds until Discover has read `total` frames, or null while the run has too few
 * readings (`MIN_ETA_SAMPLES`, `MIN_ETA_FRAMES`) or no end.
 *
 * - Cost now: the mean ms per frame and cell count of the newest tenth of the measured readings.
 * - Cells to come: the discovery rate falls as 1 / frames, so the count grows with the logarithm
 *   of the frames; the growth since half the frames read sets its size.
 * - Cost to come: the cost now, raised in proportion as the cell count grows, by the prior
 *   curve's shape and by the slope of this run's own later half; the run's share of the blend is
 *   the share of the recording read (all of it without a prior).
 * - A paced run finishes at the slower of its target and what it can achieve: a frame takes at
 *   least 1 / target. A run the target has held from the start knows no cost: its estimate is
 *   the target's (with a prior, the slower of the two).
 */
export function discoverSecondsLeft(i: {
  samples: readonly EtaSample[];
  total: number;
  prior?: CostCurve | null;
}): number | null {
  const s = i.samples;
  if (s.length < MIN_ETA_SAMPLES || !Number.isFinite(i.total)) return null;
  const last = s[s.length - 1];
  const n = last.frame;
  if (!(n >= MIN_ETA_FRAMES)) return null;
  if (i.total <= n) return 0;

  const free = s.filter(measured);
  const priorCost = i.prior ? curveCost(i.prior) : null;
  const paceMs = last.target > 0 ? 1000 / last.target : 0;
  if (free.length === 0 && paceMs === 0) return null;

  let cost: (cells: number) => number;
  if (free.length === 0) {
    cost = priorCost ?? (() => 0);
  } else {
    const tail = free.slice(-Math.max(3, Math.ceil(free.length / 10)));
    const costNow = tail.reduce((a, q) => a + 1000 / q.fps, 0) / tail.length;
    const cellsNow = tail.reduce((a, q) => a + q.cells, 0) / tail.length;
    const late = free.filter((q) => q.frame >= n / 2);
    const own =
      late.length >= 4
        ? Math.max(
            0,
            slope(
              late.map((q) => q.cells),
              late.map((q) => 1000 / q.fps),
            ),
          )
        : null;
    const share = priorCost === null ? 1 : own === null ? 0 : Math.min(1, n / i.total);
    const priorNow = priorCost ? priorCost(cellsNow) : 0;
    cost = (cells: number): number => {
      const byRun = own === null ? 0 : (own * (cells - cellsNow)) / costNow;
      const byPrior = priorCost && priorNow > 0 ? priorCost(cells) / priorNow - 1 : 0;
      const rise = share * byRun + (1 - share) * byPrior;
      return costNow * Math.max(COST_FLOOR, 1 + rise);
    };
  }

  const growth = Math.max(0, (last.cells - cellsAt(s, n / 2)) / Math.LN2);
  const step = (i.total - n) / SUM_STEPS;
  let ms = 0;
  for (let k = 0; k < SUM_STEPS; k++) {
    const frame = n + (k + 0.5) * step;
    const cells = last.cells + growth * Math.log(frame / n);
    ms += step * Math.max(paceMs, cost(cells));
  }
  return ms / 1000;
}

const MIN = 60;
const HOUR = 3600;

/**
 * Seconds rounded as the header words them: 0 under a minute, whole minutes to 9, steps of
 * 5 min to 50 min, of half an hour to 10 h, whole hours above.
 */
export function roundRough(sec: number): number {
  if (sec < MIN) return 0;
  if (sec < 9.5 * MIN) return Math.round(sec / MIN) * MIN;
  if (sec < 52.5 * MIN) return Math.round(sec / (5 * MIN)) * 5 * MIN;
  if (sec < 9.75 * HOUR) return Math.round(sec / (HOUR / 2)) * (HOUR / 2);
  return Math.round(sec / HOUR) * HOUR;
}

/** "about 15 min", "about 1½ h", "under a minute": a time left in round words (`roundRough`). */
export function formatRough(sec: number): string {
  const r = roundRough(Math.max(0, sec));
  if (r < MIN) return 'under a minute';
  if (r < HOUR) return `about ${r / MIN} min`;
  const whole = Math.floor(r / HOUR);
  return `about ${whole}${r % HOUR === 0 ? '' : '½'} h`;
}

/** How far past the edge between two rounded values an estimate must be before the shown one changes, as a share of the estimate. */
const HOLD_MARGIN = 0.04;

/**
 * The rounded seconds to show next, given the ones shown (`shown`, null: none) and a fresh
 * estimate: the shown value stays while the estimate, moved by `HOLD_MARGIN` either way, still
 * rounds to it, so an estimate near an edge does not flip the words.
 */
export function holdRough(shown: number | null, sec: number): number {
  const s = Math.max(0, sec);
  if (shown !== null)
    for (const k of [1 - HOLD_MARGIN, 1 + HOLD_MARGIN])
      if (roundRough(s * k) === shown) return shown;
  return roundRough(s);
}
