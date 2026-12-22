/**
 * Single import point for the WASM solver module.
 *
 * Rule: No other file should import from 'crates/solver/pkg/' directly.
 * This adapter provides lazy, idempotent initialization and re-exports the
 * Solver class so consumers never deal with raw WASM init.
 */

import init, {
  Solver,
  indeca_solve_trace,
  indeca_solve_trace_segments,
  indeca_estimate_kernel,
  indeca_estimate_kernel_valid,
  indeca_kernel_normal_valid,
  indeca_estimate_kernel_normal,
  indeca_fit_biexponential,
  seed_trace,
  simulate_traces,
  get_simulation_presets,
  snr_noise_sigma_mad_diff,
  snr_noise_level_nu,
  snr_peak,
  snr_measured,
  snr_detect_events,
  snr_measured_report,
  snr_default_top_fraction,
  overview_cell,
  solver_version,
} from '../../../crates/solver/pkg/calab_solver';
export {
  Solver,
  indeca_solve_trace,
  indeca_solve_trace_segments,
  indeca_estimate_kernel,
  indeca_estimate_kernel_valid,
  indeca_kernel_normal_valid,
  indeca_estimate_kernel_normal,
  indeca_fit_biexponential,
  seed_trace,
  simulate_traces,
  get_simulation_presets,
  // Real-data SNR metrics (crates/solver/src/snr.rs). `snr_measured` is the
  // burst-based SNR the simulator's default noise convention targets.
  snr_noise_sigma_mad_diff,
  snr_noise_level_nu,
  snr_peak,
  snr_measured,
  snr_detect_events,
  snr_measured_report,
  snr_default_top_fraction,
  // Model-free per-cell dataset-overview metrics (crates/solver/src/overview.rs).
  overview_cell,
  // Solver version (crates/solver Cargo.toml `version`); requires initWasm().
  // An app that adds it to its bridge results as `solver_version` gets it
  // checked against `calab._solver.protocol_version()` by the Python bridge.
  solver_version,
};

let wasmReady: Promise<void> | null = null;

/**
 * Initialize the WASM module. Lazy and idempotent — safe to call from
 * multiple sites; only the first call triggers actual initialization.
 */
export function initWasm(): Promise<void> {
  if (!wasmReady) {
    wasmReady = init()
      .then(() => {})
      .catch((err) => {
        // Clear the cached promise so a later call can retry instead of
        // being permanently stuck on a rejected init.
        wasmReady = null;
        throw err;
      });
  }
  return wasmReady;
}

/**
 * Initialize WASM (if needed) and return the solver version, or `undefined`
 * if the module fails to load. Apps add the result to their bridge payloads
 * as the optional `solver_version` field, which the Python bridge compares
 * against `calab._solver.protocol_version()`. A missing value skips that half
 * of the handshake rather than failing the export.
 */
export async function getSolverVersion(): Promise<string | undefined> {
  try {
    await initWasm();
    return solver_version();
  } catch (err) {
    console.warn('Could not read solver_version from WASM:', err);
    return undefined;
  }
}
