/**
 * Standalone results download for the CaDecon GUI.
 *
 * Bundles the same payload the Python bridge receives -- the activity matrix
 * plus the results JSON (see export-utils.ts) -- into a single ZIP:
 *
 *   <source>_cadecon_results.zip
 *     activity.npy|.mat   the activity matrix (format rule below)
 *     activity_fit.npy|.mat   the continuous fit before counting, when the run has one
 *     results.json     buildCaDeconResultsPayload() + self-documenting descriptions
 *
 * .mat imports get activity.mat; everything else (.npy/.npz imports, plus demo-
 * or bridge-loaded runs with no source file) gets activity.npy -- the outer ZIP
 * is already a container, so nesting an .npz inside it would just deflate the
 * same bytes twice for no gain. numpy's np.load reads either from the archive.
 */

import { writeNpy, writeMat, zipFiles } from '@calab/io';
import {
  buildCaDeconActivityMatrix,
  buildCaDeconActivityFitMatrix,
  buildCaDeconResultsPayload,
} from './export-utils.ts';
import { rawFile } from './data-store.ts';
import { markResultsKept } from './iteration-store.ts';

type ArrayFormat = 'npy' | 'mat';

/**
 * Human-readable explanation of every field in results.json (and the sibling
 * activity array). Definitions are sourced from the solver, not inferred:
 * the kernel fit is the two-component bi-exponential of crates/solver/src/biexp_fit.rs.
 */
export const FIELD_DESCRIPTIONS: Record<string, string> = {
  activity:
    'Deconvolved per-cell activity (event counts), shape [n_cells, n_timepoints], float32. ' +
    'Stored in the sibling activity.<ext> file. Rows are ordered by ascending cell index and ' +
    'their orientation matches the imported traces; row i corresponds to alphas[i]/baselines[i]/pves[i]. ' +
    'Rows of cells skipped for NaN/Inf samples are all NaN (see skipped_reason).',
  activity_fit:
    'Continuous fit before counting, same shape and row order as activity, float32, in the sibling ' +
    'activity_fit.<ext> file (absent when the run has no fit). Per frame the relaxed solution over ' +
    "the cell's picked spike size, max(x, 0) / a: continuous, not whole counts. Its scale is one " +
    'unknown factor per cell (the spike size, which the data do not pin down), so it is not ' +
    'spikes/s and is not comparable in absolute terms across cells. The first and last 2 tau_decay ' +
    'of each trace are zero (not counted either).',
  fs: 'Sampling rate of the traces, in Hz.',
  alphas:
    'Per-cell amplitude scale relating deconvolved event counts to fluorescence units (length n_cells).',
  baselines:
    'Per-cell fluorescence baseline offset subtracted before deconvolution (length n_cells).',
  pves: 'Per-cell proportion of variance explained by the fit, 0-1; a per-cell fit-quality measure (length n_cells).',
  skipped_reason:
    'Per-cell reason the cell was not solved (length n_cells): "non_finite_samples" when its trace ' +
    'contains NaN or Inf samples, which the solver rejects; null for a solved cell. A skipped cell ' +
    'has a NaN activity row and null alphas/baselines/pves entries.',
  tau_rise:
    'Rise time constant (seconds) of the slow calcium kernel component T_s(t) = exp(-t/tau_decay) - exp(-t/tau_rise).',
  tau_decay: 'Decay time constant (seconds) of the slow calcium kernel component.',
  beta:
    'Amplitude of the slow (calcium) component in the two-component kernel fit ' +
    'h(t) = beta*T_s(t) + beta_fast*T_f(t); beta <= 0 indicates a degenerate fit.',
  tau_rise_fast:
    'Rise time constant (seconds) of the fast kernel component T_f, whose independent ' +
    'time constants absorb a rising-edge noise/false-spike artifact (0 if unused).',
  tau_decay_fast: 'Decay time constant (seconds) of the fast kernel component (0 if unused).',
  beta_fast:
    'Amplitude of the fast artifact component; ~0 when the data is clean (the fit then reduces ' +
    'to a single bi-exponential).',
  residual:
    'Residual of the two-component bi-exponential fit to the free-form kernel h_free ' +
    '(lower is a better fit; very large/infinite indicates a degenerate or empty fit). ' +
    'null when the run stopped before completing an iteration, so no fit was ever made — ' +
    'as are tau_rise, tau_decay and beta in that case. Check for null before comparing.',
  h_free:
    'Free-form (nonparametric) calcium kernel re-estimated from the current spike solution ' +
    'each iteration; the parametric bi-exponential (tau_*, beta) is fit to this shape.',
  num_iterations: 'Total CaDecon iterations run.',
  num_subsets: 'Subset rectangles per iteration the run used (the kernel depends on it).',
  converged: 'Whether the run met the convergence criterion.',
  converged_at_iteration:
    'Iteration index at which convergence was reached, or null if the iteration cap was hit.',
  kernel_limits:
    'Which hard limit of the bi-exponential fit the kernel rests on (null when the run made no ' +
    'fit). A value within `margin` (x1.05) of its limit counts as on it. rise_floor: the tau_rise ' +
    'floor, one frame 1/fs (seconds; over several sessions the slowest frame rate sets it); ' +
    'rise_over_floor: tau_rise / rise_floor; decay_over_rise: tau_decay / tau_rise against ' +
    'ratio_bound (1/0.99, the fit keeps tau_rise <= 0.99 tau_decay). rise_not_resolved: ' +
    'rise_at_floor or ratio_at_bound, so the data did not set the rise time and tau_rise is a ' +
    'limit of the fit, not a measurement. fast_at_limit: more than half of the fast components ' +
    'of the subset fits in the final-selection window sit on beta_fast = beta (the slow ' +
    'component must dominate), on tau_rise_fast = min(2/fs, 0.99 tau_decay_fast) or on ' +
    'tau_decay_fast = min(8/fs, 0.15 tau_decay); fast_area_share is their median share of the ' +
    "model's area. subsets: per-limit counts over that window's trusted subset fits. A readout: " +
    'it changes no result.',
  all_data_step:
    'How far one more kernel step on every cell of the final pass would move the kernel (null when ' +
    'the run stopped before the final pass ended). One entry per session in `sessions`: cells that ' +
    'fed it (QC pass, finite, with counts), jackknife `groups` (cells dealt in index order, cell i ' +
    'to group i mod 8), `valid_rows`, the all-data bi-exponential fit (tau_rise, tau_decay, ' +
    'fit_mode), `t_peak_step` and `fwhm_step` (log2 of all-data over shipped, in octaves) with ' +
    '`t_peak_se` and `fwhm_se` (one-step leave-one-group-out jackknife standard errors, groups ' +
    'weighted by their cell counts, octaves), ' +
    '`at_limit` (the all-data fit or a replicate sits within x1.05 of the tau rise floor or the ' +
    'ratio bound, as in kernel_limits), `resolved` (the all-data fit and every replicate found a ' +
    'transient of one fit mode, off those limits) and ' +
    '`moves` (resolved and a step beyond `flag_z` errors). `skipped` says why `sessions` is empty ' +
    '(a stop during the step; the run itself is complete), else null. `seconds` and `final_pass_seconds` are ' +
    'the wall times of the steps and of the final pass. A readout: it never feeds the kernel.',
  schema_version:
    'Version of this results JSON schema. 2 made the kernel-fit fields (tau_rise, ' +
    'tau_decay, beta, tau_rise_fast, tau_decay_fast, beta_fast, residual) nullable, so a ' +
    'run that produced no fit reports null instead of a plausible-looking placeholder.',
  export_date: 'ISO 8601 timestamp of when this file was exported.',
};

/** Determine the output array format + base filename from the imported file. */
function resolveOutput(): { format: ArrayFormat; base: string } {
  const file = rawFile();
  if (!file) return { format: 'npy', base: 'cadecon' };
  const dot = file.name.lastIndexOf('.');
  const base = dot > 0 ? file.name.slice(0, dot) : file.name;
  const ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
  const format: ArrayFormat = ext === 'mat' ? 'mat' : 'npy';
  return { format, base };
}

/** Serialize the activity matrix into the chosen container format. */
function serializeActivity(
  format: ArrayFormat,
  data: Float32Array,
  shape: [number, number],
  name = 'activity',
): ArrayBuffer {
  switch (format) {
    case 'mat':
      return writeMat(name, data, shape);
    case 'npy':
    default:
      return writeNpy(data, shape);
  }
}

/** Hand `blob` to the browser as a download named `filename`. */
export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

/**
 * Build and download the CaDecon results ZIP for the completed run.
 *
 * Throws when there are no results yet: an empty activity matrix serializes into
 * a perfectly valid 0-row .npy/.mat that scipy/numpy read without complaint, so
 * without this an early call downloads a plausible-looking archive containing
 * nothing. Callers still keep the button disabled pre-completion; this is the
 * backstop, not the gate.
 */
export function downloadResults(): void {
  const { format, base } = resolveOutput();
  const { data, shape } = buildCaDeconActivityMatrix();
  if (shape[0] === 0 || shape[1] === 0) {
    throw new Error('No results to export -- run the solver first.');
  }

  const activityBuffer = serializeActivity(format, data, shape);
  const results = { ...buildCaDeconResultsPayload(), field_descriptions: FIELD_DESCRIPTIONS };
  const resultsJson = new TextEncoder().encode(JSON.stringify(results, null, 2));

  const fit = buildCaDeconActivityFitMatrix();
  const zip = zipFiles({
    [`activity.${format}`]: new Uint8Array(activityBuffer),
    ...(fit
      ? {
          [`activity_fit.${format}`]: new Uint8Array(
            serializeActivity(format, fit.data, fit.shape, 'activity_fit'),
          ),
        }
      : {}),
    'results.json': resultsJson,
  });

  downloadBlob(`${base}_cadecon_results.zip`, new Blob([zip], { type: 'application/zip' }));
  markResultsKept();
}
