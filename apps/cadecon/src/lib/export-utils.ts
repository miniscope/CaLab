/**
 * Collects CaDecon iteration results for export to the Python bridge.
 */

import {
  cellResultLookup,
  convergenceHistory,
  convergedAtIteration,
  kernelFitSnapshot,
  kernelVoteRecord,
  runKernel,
} from './iteration-store.ts';
import type { TraceResultEntry } from './iteration-store.ts';
import { samplingRate, numTimepoints, nonFiniteCounts } from './data-store.ts';
import { numSubsets } from './subset-store.ts';
import { runSnapshot, type RunSnapshot } from './cadecon-app.ts';
import { cellsWithNonFinite, NON_FINITE_SKIP_REASON } from '@calab/io';

/**
 * Sorted cell indices for deterministic row order across both export functions:
 * every solved cell plus every cell skipped for non-finite samples (exported
 * as a NaN activity row with null scalars and a `skipped_reason`).
 */
function sortedCellIndices(): number[] {
  const cells = new Set(cellResultLookup().keys());
  // Nothing solved yet means nothing to export, skipped cells included.
  if (cells.size === 0) return [];
  for (const c of cellsWithNonFinite(nonFiniteCounts())) cells.add(c);
  return [...cells].sort((a, b) => a - b);
}

/**
 * Build a contiguous Float32Array activity matrix from per-cell sCounts.
 * Returns the flat array and its [n_cells, n_timepoints] shape.
 */
export function buildCaDeconActivityMatrix(): {
  data: Float32Array;
  shape: [number, number];
} {
  return buildMatrix((entry) => entry.sCounts);
}

/**
 * The continuous fit before counting (`activity_fit`), same layout as
 * {@link buildCaDeconActivityMatrix}: per frame the final pass's relaxed mass
 * over the cell's picked spike size, max(x, 0) / a. One unknown scale per cell
 * (the spike size the data do not pin down), not spikes/s. The edge zones (2
 * tau_decay at each end, also uncounted) are zero; skipped cells are NaN as in
 * the counts. `null` when there is no fit: some solved cell has none (the run
 * stopped before the final pass finished), or nothing was solved.
 */
export function buildCaDeconActivityFitMatrix(): {
  data: Float32Array;
  shape: [number, number];
} | null {
  const entries = [...cellResultLookup().values()];
  if (entries.length === 0 || entries.some((e) => !e.activityFit)) return null;
  return buildMatrix((entry) => entry.activityFit!);
}

function buildMatrix(pick: (entry: TraceResultEntry) => Float32Array): {
  data: Float32Array;
  shape: [number, number];
} {
  const lookup = cellResultLookup();
  const nTime = numTimepoints() ?? 0;

  const sortedCells = sortedCellIndices();
  const data = new Float32Array(sortedCells.length * nTime);

  for (let row = 0; row < sortedCells.length; row++) {
    const entry = lookup.get(sortedCells[row]);
    const offset = row * nTime;
    if (!entry) {
      // Skipped cell: no activity was inferred.
      data.fill(NaN, offset, offset + nTime);
      continue;
    }
    const values = pick(entry);
    const len = Math.min(values.length, nTime);
    data.set(values.subarray(0, len), offset);
  }

  return { data, shape: [sortedCells.length, nTime] };
}

/** Subsets a run used: its setting, or over several sessions the total it placed. */
export function subsetsUsed(run: RunSnapshot | null, fallback: number): number {
  if (!run) return fallback;
  const per = run.subsets.perSession;
  return per.length > 1 ? per.reduce((a, b) => a + b, 0) : run.params.subsets.num_subsets;
}

/**
 * Build the JSON results payload with per-cell scalars, kernel params, and metadata.
 */
export function buildCaDeconResultsPayload(solverVersion?: string): Record<string, unknown> {
  const lookup = cellResultLookup();
  const history = convergenceHistory();
  const fs = samplingRate() ?? 30;

  const sortedCells = sortedCellIndices();
  const alphas: (number | null)[] = [];
  const baselines: (number | null)[] = [];
  const pves: (number | null)[] = [];
  const skippedReason: (string | null)[] = [];

  for (const cellIdx of sortedCells) {
    const entry = lookup.get(cellIdx);
    alphas.push(entry ? entry.alpha : null);
    baselines.push(entry ? entry.baseline : null);
    pves.push(entry ? entry.pve : null);
    skippedReason.push(entry ? null : NON_FINITE_SKIP_REASON);
  }

  // Kernel params: tau from the kernel the final pass solved with, the rest
  // from the last iteration (see `runKernel`).
  //
  // `null` when there is nothing to report, never a stand-in number. A run
  // stopped before its first iteration completed has no fit: either no
  // snapshot at all (stopped during the seed phase, which returns before
  // iteration 0 is recorded) or only the iteration-0 snapshot, which holds the
  // seed kernel and a null residual.
  //
  // A placeholder number would make that case look like a real result; a 0
  // residual in particular reads as a perfect fit, since `field_descriptions`
  // in this export says lower residual is better.
  // With several kernel routes the fit terms come from the loop whose kernel was picked
  // (none when the kernel is the trace-only one or lies between the routes).
  const latest = kernelFitSnapshot();
  const { tauRise, tauDecay, beta, tauRiseFast, tauDecayFast, betaFast, residual } = runKernel();

  // h_free from first subset (data-driven kernel shape)
  const hFree = latest && latest.subsets.length > 0 ? Array.from(latest.subsets[0].hFree) : [];

  const convergedAt = convergedAtIteration();

  return {
    alphas,
    baselines,
    pves,
    skipped_reason: skippedReason,
    fs,
    tau_rise: tauRise,
    tau_decay: tauDecay,
    beta,
    tau_rise_fast: tauRiseFast,
    tau_decay_fast: tauDecayFast,
    beta_fast: betaFast,
    residual,
    h_free: hFree,
    num_iterations: history.length,
    // The run's own setting (the slider may have moved since); over several sessions, the
    // total placed, as the project run file records it.
    num_subsets: subsetsUsed(runSnapshot(), numSubsets()),
    // Frames the last iteration's kernel fits moved the counts (median over
    // subsets); null before any kernel fit.
    count_shift_frames: latest?.countShiftFrames ?? null,
    converged: convergedAt !== null,
    converged_at_iteration: convergedAt,
    kernel_vote: kernelVoteRecord(),
    schema_version: 2,
    export_date: new Date().toISOString(),
    // Optional: WASM solver_version(), checked by the Python bridge handshake.
    ...(solverVersion !== undefined ? { solver_version: solverVersion } : {}),
  };
}
