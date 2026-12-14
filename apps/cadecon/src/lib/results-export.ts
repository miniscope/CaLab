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
    'each iteration; the parametric bi-exponential (tau_*, beta) is fit to this shape. ' +
    'With several kernel routes (see kernel_vote) h_free, beta, the fast part, residual and ' +
    'count_shift_frames are those of the last iteration of the loop whose kernel was picked; ' +
    'empty / null when the picked kernel is the trace-only one or lies between the routes ' +
    '(no fit was made at that kernel).',
  num_iterations:
    'Iterations recorded, counting the initial (seed) snapshot. A single-session run has two ' +
    'kernel loops, numbered one after another with one seed snapshot; kernel_vote.routes ' +
    'gives the iterations of each.',
  num_subsets: 'Subset rectangles per iteration the run used (the kernel depends on it).',
  count_shift_frames:
    'Frames the kernel fit of the last iteration moved the counts before fitting the kernel shape ' +
    '(median over subsets; positive = later, i.e. they were placed early). A diagnostic, not part ' +
    'of the kernel; near 0 once the loop has settled; null before any kernel fit.',
  converged:
    'Whether the run met the convergence criterion (with several kernel loops: every loop did).',
  converged_at_iteration:
    'Iteration index at which convergence was reached (with several kernel loops: where the ' +
    'last one converged, in the run numbering), or null if an iteration cap was hit.',
  kernel_vote:
    'How a single-session run chose its kernel; null for a run with one loop (several ' +
    'sessions). routes: each loop (plain shape fit, realigned shape fit) with its final ' +
    'kernel (seconds), iterations and converged_at_iteration (run numbering, null at the cap). ' +
    'trace_kernel: the kernel read from the traces alone when it voted, else null with ' +
    'trace_kernel_withheld giving why ("frame_noise": neighbouring frames share noise; ' +
    '"frame_noise_unreadable"; "no_cells"; "no_kernel"; "no_bracket"). ' +
    'frame_noise_statistic: median over cells of the lag-1 autocorrelation of second ' +
    'differences (positive withholds the trace-only kernel). picked: the route the final ' +
    'kernel (tau_rise, tau_decay) is ("plain", "realigned", "trace"), or "interior" when the ' +
    'median of the three lies between them; without a trace-only vote it is "plain".',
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
