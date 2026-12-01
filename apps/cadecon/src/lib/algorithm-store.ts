import { createSignal } from 'solid-js';
import { isValidMaxFiringRate } from './max-firing-rate.ts';
import { CADECON_DEFAULTS } from './cadecon-params.ts';

const { algorithm: A, convergence: C, solver: S } = CADECON_DEFAULTS;

// --- Algorithm parameter signals ---

// Highest burst rate (spikes/s): caps spikes per frame at max(1, round(rate / fs)).
const [maxFiringRate, setMaxFiringRateRaw] = createSignal<number>(A.max_firing_rate_hz);
/** Set the max firing rate; values the solver would reject (not in (0, 10000]) are ignored. */
function setMaxFiringRate(v: number): void {
  if (isValidMaxFiringRate(v)) setMaxFiringRateRaw(v);
}
const [hpFilterEnabled, setHpFilterEnabled] = createSignal(A.hp_filter);
const [lpFilterEnabled, setLpFilterEnabled] = createSignal(A.lp_filter);
const [maxIterations, setMaxIterations] = createSignal(A.max_iterations);

// Convergence is tested with the peak-normalized RMSE between successive
// iterations' kernels. convergenceTol is the fraction-of-peak change below which
// an iteration counts as stable; patience/minIters gate when convergence may be
// declared; the final kernel is the median of the last `finalSelectionWindow`
// iterates' shapes. Defaults: the `cadecon-params` schema (`cadecon-params.ts`).
const [convergenceTol, setConvergenceTol] = createSignal<number>(C.tol);
const [convergencePatience, setConvergencePatience] = createSignal<number>(C.patience);
const [convergenceMinIters, setConvergenceMinIters] = createSignal<number>(C.min_iterations);
const [finalSelectionWindow, setFinalSelectionWindow] = createSignal<number>(
  C.final_selection_window,
);

// Inner-loop solver parameters. These directly affect deconvolution output, so
// they are configurable (not hardcoded) and travel with the run. Per-trace FISTA:
const [traceFistaMaxIters, setTraceFistaMaxIters] = createSignal(S.trace_fista_max_iters);
const [traceFistaTol, setTraceFistaTol] = createSignal(S.trace_fista_tol);
// Per-subset free-form kernel estimation FISTA:
const [kernelFistaMaxIters, setKernelFistaMaxIters] = createSignal(S.kernel_fista_max_iters);
const [kernelFistaTol, setKernelFistaTol] = createSignal(S.kernel_fista_tol);
// TV-L1 smoothness penalty for kernel estimation (0 = no smoothness):
const [kernelSmoothLambda, setKernelSmoothLambda] = createSignal(S.kernel_smooth_lambda);

export {
  maxFiringRate,
  setMaxFiringRate,
  hpFilterEnabled,
  setHpFilterEnabled,
  lpFilterEnabled,
  setLpFilterEnabled,
  maxIterations,
  setMaxIterations,
  convergenceTol,
  setConvergenceTol,
  convergencePatience,
  setConvergencePatience,
  convergenceMinIters,
  setConvergenceMinIters,
  finalSelectionWindow,
  setFinalSelectionWindow,
  traceFistaMaxIters,
  setTraceFistaMaxIters,
  traceFistaTol,
  setTraceFistaTol,
  kernelFistaMaxIters,
  setKernelFistaMaxIters,
  kernelFistaTol,
  setKernelFistaTol,
  kernelSmoothLambda,
  setKernelSmoothLambda,
};
