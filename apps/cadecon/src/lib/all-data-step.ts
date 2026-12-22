/**
 * The all-data step: how far one more kernel step on every cell of the final pass would move
 * the kernel the run ships, with a leave-one-group-out jackknife error bar. It reads the final
 * pass's counts and working traces, never feeds back into the kernel and changes no result.
 *
 * The kernel fit's normal equations (G = S^T S, b = S^T y) are sums over traces, so each group
 * of cells is reduced to its own (G, b) once; the all-data fit solves the sum over every group
 * and replicate g the sum over every group but g.
 */
import { tauToShape } from '@calab/compute';
import type { FitMode, KernelNormal, KernelResult } from '../workers/cadecon-types.ts';
import { LIMIT_MARGIN, RATIO_BOUND } from './kernel-limits.ts';

/**
 * Jackknife groups per session. Cells are dealt in index order, cell i of the session's
 * contributing cells to group i mod STEP_GROUPS, so every group spans the whole cell order.
 */
export const STEP_GROUPS = 8;
/** |step| above this many jackknife errors marks a step the data resolve. A convention, not a tuned value. */
export const STEP_FLAG_Z = 2;

/** One session's all-data step. Steps and errors in octaves (log2 of all-data over shipped). */
export interface AllDataStep {
  session: number;
  /** Cells whose final-pass result fed the fit (QC pass, finite, with counts). */
  cells: number;
  /** Jackknife groups (0: fewer than 2 cells, no error bar). */
  groups: number;
  /** Rows the valid-window fit kept, summed over cells. */
  valid_rows: number;
  /** The all-data bi-exponential fit, seconds; null without a fit. */
  tau_rise: number | null;
  tau_decay: number | null;
  fit_mode: FitMode | null;
  /** log2(all-data t_peak / shipped t_peak); null without both shapes. */
  t_peak_step: number | null;
  /** log2(all-data FWHM / shipped FWHM). */
  fwhm_step: number | null;
  /** One-step delete-a-group jackknife standard error of `t_peak_step`, groups weighted by size. */
  t_peak_se: number | null;
  fwhm_se: number | null;
  /**
   * The all-data fit or a replicate has tau rise within the margin of the rise floor, or tau decay /
   * tau rise within it of the ratio bound (the limits of the "rise not resolved" readout): the
   * rise is then a limit of the fit, and the replicates' spread understates the error.
   */
  at_limit: boolean;
  /** The all-data fit and every replicate resolved a transient with one fit mode and a shape, off the limits. */
  resolved: boolean;
  /** Resolved, and |t_peak_step| or |fwhm_step| exceeds `flag_z` errors. */
  moves: boolean;
  flag_z: number;
}

/** The run's all-data steps, one per session, and what they cost. */
export interface AllDataStepReadout {
  /** One step per session; empty when the step was skipped. */
  sessions: AllDataStep[];
  /** Why the step was skipped (a stop during it); null when it ran. */
  skipped: string | null;
  /** Wall time of all the steps, seconds. */
  seconds: number;
  /** Wall time of the final pass they read, seconds. */
  final_pass_seconds: number;
}

/** The group of the `i`-th contributing cell when there are `groups` groups. */
export function stepGroup(i: number, groups: number): number {
  return i % groups;
}

/** Groups for `cells` contributing cells: STEP_GROUPS, fewer when there are fewer cells, 0 below 2. */
export function stepGroupCount(cells: number): number {
  return cells < 2 ? 0 : Math.min(STEP_GROUPS, cells);
}

/** Element-wise sum of `parts` leaving out part `skip` (-1: none). */
export function sumNormals(parts: readonly KernelNormal[], skip = -1): KernelNormal {
  const k2 = parts[0].gram.length;
  const k = parts[0].rhs.length;
  const gram = new Float64Array(k2);
  const rhs = new Float64Array(k);
  let validRows = 0;
  parts.forEach((p, g) => {
    if (g === skip) return;
    for (let i = 0; i < k2; i++) gram[i] += p.gram[i];
    for (let i = 0; i < k; i++) rhs[i] += p.rhs[i];
    validRows += p.validRows;
  });
  return { gram, rhs, validRows };
}

type Fit = Pick<KernelResult, 'tauRise' | 'tauDecay' | 'fitMode'>;

function trusted(f: Fit | null): f is Fit {
  return f !== null && f.fitMode !== 'Degenerate' && f.fitMode !== 'Empty';
}

function atLimit(f: Fit, floor: number): boolean {
  return f.tauRise <= floor * LIMIT_MARGIN || f.tauDecay / f.tauRise <= RATIO_BOUND * LIMIT_MARGIN;
}

function log2Shape(f: Fit): { tPeak: number; fwhm: number } | null {
  const s = tauToShape(f.tauRise, f.tauDecay);
  return s ? { tPeak: Math.log2(s.tPeak), fwhm: Math.log2(s.fwhm) } : null;
}

/**
 * Delete-a-group jackknife standard error for groups of unequal size (weighted by size):
 * `full` is the all-data estimate, `x[g]` the estimate without group g of `sizes[g]` cells.
 * With h_g = n / m_g, pseudo-values p_g = h_g full - (h_g - 1) x_g, the jackknife estimate
 * J = G full - sum (1 - m_g / n) x_g, and SE^2 = (1/G) sum (p_g - J)^2 / (h_g - 1). With equal
 * groups this is sqrt((G-1)/G sum (x_g - mean)^2).
 */
function jackknifeSe(full: number, x: readonly number[], sizes: readonly number[]): number {
  const g = x.length;
  const n = sizes.reduce((a, b) => a + b, 0);
  const j = g * full - x.reduce((a, v, k) => a + (1 - sizes[k] / n) * v, 0);
  let sum = 0;
  for (let k = 0; k < g; k++) {
    const h = n / sizes[k];
    const p = h * full - (h - 1) * x[k];
    sum += ((p - j) * (p - j)) / (h - 1);
  }
  return Math.sqrt(sum / g);
}

/**
 * Session `session`'s step from the shipped kernel (`tauRise`, `tauDecay`) to the all-data fit
 * `full`, with the error bar of `replicates` (replicate g: every group but g; null where its job
 * failed). `riseFloor` is the session's tau rise floor (seconds). `cells`, the cells per jackknife
 * group (`groupSizes`) and `validRows` describe the input.
 */
export function allDataStep(
  session: number,
  riseFloor: number,
  cells: number,
  groupSizes: readonly number[],
  validRows: number,
  tauRise: number,
  tauDecay: number,
  full: Fit | null,
  replicates: readonly (Fit | null)[],
): AllDataStep {
  const out: AllDataStep = {
    session,
    cells,
    groups: groupSizes.length,
    valid_rows: validRows,
    tau_rise: full?.tauRise ?? null,
    tau_decay: full?.tauDecay ?? null,
    fit_mode: full?.fitMode ?? null,
    t_peak_step: null,
    fwhm_step: null,
    t_peak_se: null,
    fwhm_se: null,
    at_limit: false,
    resolved: false,
    moves: false,
    flag_z: STEP_FLAG_Z,
  };
  const shipped = tauToShape(tauRise, tauDecay);
  if (!shipped || !trusted(full)) return out;
  const all = log2Shape(full);
  if (!all) return out;
  out.t_peak_step = all.tPeak - Math.log2(shipped.tPeak);
  out.fwhm_step = all.fwhm - Math.log2(shipped.fwhm);
  const reps = replicates.map((r) => (trusted(r) ? log2Shape(r) : null));
  const complete =
    reps.length >= 2 && reps.length === groupSizes.length && reps.every((r) => r !== null);
  if (complete) {
    const shapes = reps as { tPeak: number; fwhm: number }[];
    out.t_peak_se = jackknifeSe(
      all.tPeak,
      shapes.map((r) => r.tPeak),
      groupSizes,
    );
    out.fwhm_se = jackknifeSe(
      all.fwhm,
      shapes.map((r) => r.fwhm),
      groupSizes,
    );
  }
  out.at_limit = [full, ...replicates].some((r) => trusted(r) && atLimit(r, riseFloor));
  out.resolved = complete && !out.at_limit && replicates.every((r) => r!.fitMode === full.fitMode);
  out.moves =
    out.resolved &&
    (Math.abs(out.t_peak_step) > STEP_FLAG_Z * out.t_peak_se! ||
      Math.abs(out.fwhm_step) > STEP_FLAG_Z * out.fwhm_se!);
  return out;
}

/** A badge of one session's step: its label and the plain-words explanation for its tooltip. */
export interface StepNote {
  label: string;
  title: string;
  /** The step is resolved and larger than its error bar allows. */
  moves: boolean;
}

/** Percent change of a step of `octaves`, one decimal, signed. */
function pct(octaves: number): string {
  const v = (2 ** octaves - 1) * 100;
  return `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)} %`;
}

/** Percent width of an error of `octaves`, one decimal. */
function pctErr(octaves: number): string {
  return `${((2 ** octaves - 1) * 100).toFixed(1)} %`;
}

/** The badge of `s`, its label prefixed with `prefix` (a session name over several sessions); null without a step. */
export function stepNote(s: AllDataStep, prefix = ''): StepNote | null {
  if (s.t_peak_step === null || s.fwhm_step === null) return null;
  const tp = pct(s.t_peak_step);
  const fw = pct(s.fwhm_step);
  const plain =
    `One more kernel step on ${s.cells === 1 ? 'the one cell' : `all ${s.cells} cells`} of the final pass would change the time to peak ` +
    `by ${tp} and the FWHM by ${fw}.`;
  const tail = ' A readout: the kernel and the results are unchanged.';
  if (s.groups === 0)
    return {
      label: `${prefix}All-data step: t_peak ${tp}, FWHM ${fw}`,
      title:
        plain +
        ' Only one cell fed it, so there is no error bar: the step says nothing about how far the ' +
        'data as a whole would move the kernel.' +
        tail,
      moves: false,
    };
  if (!s.resolved || s.t_peak_se === null || s.fwhm_se === null)
    return {
      label: `${prefix}All-data step not resolved`,
      title:
        plain +
        (s.at_limit
          ? ' Its error bar is not resolved: the fit sits on a limit (the rise floor, or a decay ' +
            'barely longer than the rise), so the rise is held there and the spread over groups of ' +
            'cells understates the error.'
          : ` Its error bar is not resolved: leaving out one of ${s.groups} groups of cells ` +
            'changes the kind of fit or loses the transient, so the step itself is not reliable.') +
        tail,
      moves: false,
    };
  return {
    label: `${prefix}All-data step: t_peak ${tp} ± ${pctErr(s.t_peak_se)}, FWHM ${fw} ± ${pctErr(s.fwhm_se)}`,
    title:
      plain +
      ` The ± is the one-step jackknife error over ${s.groups} groups of cells. ` +
      (s.moves
        ? `The step is larger than ${s.flag_z} errors: all the data would move the kernel from where the subsets left it.`
        : `The step is within ${s.flag_z} errors: all the data agree with the kernel within its error.`) +
      tail,
    moves: s.moves,
  };
}
