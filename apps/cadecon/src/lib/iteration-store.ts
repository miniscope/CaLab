import { createSignal, createMemo } from 'solid-js';
import { rectifiedCellIndices } from './rectified-input.ts';

// --- Types ---

/**
 * 'complete' covers both a finished run and one the user stopped early (partial
 * results are kept). 'error' means the run aborted; `runError` says why.
 */
export type RunState = 'idle' | 'running' | 'paused' | 'stopping' | 'complete' | 'error';
export type RunPhase = 'idle' | 'inference' | 'kernel-update' | 'merge' | 'finalization';

export interface SubsetKernelSnapshot {
  /** Index of the subset rectangle this kernel came from. */
  subsetIdx: number;
  tauRise: number;
  tauDecay: number;
  beta: number;
  residual: number;
  tauRiseFast: number;
  tauDecayFast: number;
  betaFast: number;
  hFree: Float32Array;
}

export interface KernelSnapshot {
  iteration: number;
  tauRise: number;
  tauDecay: number;
  beta: number;
  /**
   * Median bi-exponential fit residual across this iteration's subsets, or
   * `null` when no fit has been run yet — iteration 0 records the seed kernel,
   * which was never fitted to anything.
   *
   * Nullable rather than 0 because 0 is the *best* value this field can take,
   * and it is exported with a description telling the reader that lower means
   * a better fit. A placeholder 0 therefore reads as a perfect fit, which is
   * the opposite of what it means. Same convention as `kernelRmse` /
   * `kernelFitR2` below: null is "not measured", never a stand-in number.
   */
  residual: number | null;
  tauRiseFast: number;
  tauDecayFast: number;
  betaFast: number;
  fs: number;
  /** Kernel peak time (s), the final-selection coordinate / Kernel-tab diagnostic. null if degenerate. */
  tPeak: number | null;
  /** Kernel full-width-half-max (s), the final-selection coordinate / Kernel-tab diagnostic. null if degenerate. */
  fwhm: number | null;
  /**
   * Peak-normalized RMSE between this iteration's kernel and the previous one
   * (fraction of peak, → 0 at convergence) — the convergence metric. null on
   * iter 0 / degenerate shape.
   */
  kernelRmse: number | null;
  /** True when tau_rise is pinned at the sampling-rate clamp floor (rise unresolved at this fs). */
  riseUnresolved: boolean;
  // --- Asymptote diagnostics (per iteration) ---
  /** Normalized bi-exp fit quality of the free kernel: median over subsets of 1 - SSE/||h||². */
  kernelFitR2: number | null;
  /** Median percent-variance-explained across this iteration's cells. */
  medianPve: number | null;
  /** Median normalized change in deconvolved activity vs the previous iteration (→ 0 as it stabilizes). */
  traceStability: number | null;
  /** Count of subsets whose bi-exp fit was Degenerate/Empty this iteration (untrustworthy kernel). */
  degenerateSubsets: number;
  /** Total subset fits this iteration (denominator for degenerateSubsets). */
  totalSubsetFits: number;
  subsets: SubsetKernelSnapshot[];
}

export interface TraceResultEntry {
  cellIndex: number;
  subsetIdx: number; // -1 during finalization (no subset)
  sCounts: Float32Array;
  filteredTrace?: Float32Array;
  alpha: number;
  baseline: number;
  threshold: number;
  pve: number;
  /**
   * Processed-space PVE ceiling of this solve: 1 − noiseVarProcessed /
   * Var(filteredTrace), the PVE a fit can reach before it fits noise. Solver
   * output (feeds the Results ceiling curve), never derived from the overview.
   * null when the solver measured no noise floor.
   */
  pveCeiling?: number | null;
  /** Solver diagnostics (display only): see TraceResult in cadecon-types.ts. */
  capLimited?: boolean;
  noSizeFit?: boolean;
  peakOutlierRatio?: number;
  droppedSpikes?: number;
  /** Input trace looks rectified at zero (unsupported input; warning only). */
  rectifiedInput?: boolean;
}

function cellSubsetKey(cellIndex: number, subsetIdx: number): string {
  return `${cellIndex}:${subsetIdx}`;
}

// --- Iteration History ---

export interface IterationHistoryEntry {
  iteration: number;
  results: Record<string, TraceResultEntry>;
  tauRise: number;
  tauDecay: number;
}

const MAX_HISTORY_ITERATIONS = 50;

// --- Signals ---

const [iterationHistory, setIterationHistory] = createSignal<IterationHistoryEntry[]>([]);
const [runState, setRunState] = createSignal<RunState>('idle');
const [currentIteration, setCurrentIteration] = createSignal(0);
const [totalSubsetTraceJobs, setTotalSubsetTraceJobs] = createSignal(0);
const [completedSubsetTraceJobs, setCompletedSubsetTraceJobs] = createSignal(0);
const [convergenceHistory, setConvergenceHistory] = createSignal<KernelSnapshot[]>([]);
const [currentTauRise, setCurrentTauRise] = createSignal<number | null>(null);
const [currentTauDecay, setCurrentTauDecay] = createSignal<number | null>(null);
const [perTraceResults, setPerTraceResults] = createSignal<Record<string, TraceResultEntry>>({});
const [runPhase, setRunPhase] = createSignal<RunPhase>('idle');
const [convergedAtIteration, setConvergedAtIteration] = createSignal<number | null>(null);
/** User-facing reason the last run failed (worker pool died, too many job failures, or a thrown error). null while healthy. */
const [runError, setRunError] = createSignal<string | null>(null);
/** Solver jobs that failed in the current run (below the abort threshold the run continues without them). */
const [failedJobs, setFailedJobs] = createSignal(0);
/**
 * Max firing rate (spikes/s) the displayed run was solved with, snapshotted when
 * the run starts. Null before any run. The Trace Inspector reads this so its
 * spike band keeps the cap the results actually used when the setting is edited.
 */
const [runMaxFiringRate, setRunMaxFiringRate] = createSignal<number | null>(null);

// --- Derived ---

/** True when the algorithm is actively running (not idle, complete, or failed). */
const isRunLocked = createMemo(
  () => runState() !== 'idle' && runState() !== 'complete' && runState() !== 'error',
);

const progress = createMemo(() => {
  const total = totalSubsetTraceJobs();
  if (total === 0) return 0;
  return completedSubsetTraceJobs() / total;
});

/** Per-cell lookup: returns the best result for a given cell (finalization preferred, else first seen). */
const cellResultLookup = createMemo(() => {
  const results = perTraceResults();
  const lookup = new Map<number, TraceResultEntry>();
  for (const entry of Object.values(results)) {
    const existing = lookup.get(entry.cellIndex);
    if (!existing || entry.subsetIdx === -1) {
      lookup.set(entry.cellIndex, entry);
    }
  }
  return lookup;
});

/** Cells the solver flagged as rectified (clipped or denoised) input. */
const rectifiedCells = createMemo(() => rectifiedCellIndices(cellResultLookup().values()));

// Distribution memos derived from deduplicated per-cell results
const alphaValues = createMemo(() => [...cellResultLookup().values()].map((r) => r.alpha));

const pveValues = createMemo(() => [...cellResultLookup().values()].map((r) => r.pve));

// --- Actions ---

function resetIterationState(): void {
  setRunState('idle');
  setRunPhase('idle');
  setCurrentIteration(0);
  setTotalSubsetTraceJobs(0);
  setCompletedSubsetTraceJobs(0);
  setConvergenceHistory([]);
  setCurrentTauRise(null);
  setCurrentTauDecay(null);
  setPerTraceResults({});
  setConvergedAtIteration(null);
  setIterationHistory([]);
  setRunError(null);
  setFailedJobs(0);
  setRunMaxFiringRate(null);
}

/** Snapshot current perTraceResults into the iteration history.
 *  Safe as a shallow copy: TraceResultEntry objects are replaced wholesale (never mutated),
 *  so historical snapshots remain stable. Consumers are read-only. */
function snapshotIteration(iteration: number, tauRise: number, tauDecay: number): void {
  const results = perTraceResults();
  setIterationHistory((prev) => {
    const next = [...prev, { iteration, results: { ...results }, tauRise, tauDecay }];
    return next.slice(-MAX_HISTORY_ITERATIONS);
  });
}

function addConvergenceSnapshot(snapshot: KernelSnapshot): void {
  setConvergenceHistory((prev) => [...prev, snapshot]);
}

/** Kernel a run reports: the one its final pass solved with, plus the last iteration's bi-exponential fit terms. */
export interface RunKernel {
  /** Slow rise time constant (s) of the kernel the final pass solved with; null before any fit. */
  tauRise: number | null;
  /** Slow decay time constant (s) of the kernel the final pass solved with; null before any fit. */
  tauDecay: number | null;
  /** Fit terms of the last iteration; the final pass does not use them. */
  beta: number | null;
  tauRiseFast: number | null;
  tauDecayFast: number | null;
  betaFast: number | null;
  residual: number | null;
}

/**
 * The run's kernel for records and exports. `tauRise`/`tauDecay` are
 * `currentTauRise`/`currentTauDecay`, which finalization sets to the median
 * shape of the last iterates and then solves every cell with; they can differ
 * from the last iteration's tau. Null fields mean no fit was made.
 */
export function runKernel(): RunKernel {
  const h = convergenceHistory();
  const last = h.length > 0 ? h[h.length - 1] : null;
  return {
    tauRise: currentTauRise() ?? last?.tauRise ?? null,
    tauDecay: currentTauDecay() ?? last?.tauDecay ?? null,
    beta: last?.beta ?? null,
    tauRiseFast: last?.tauRiseFast ?? null,
    tauDecayFast: last?.tauDecayFast ?? null,
    betaFast: last?.betaFast ?? null,
    residual: last ? last.residual : null,
  };
}

function updateTraceResult(key: string, result: TraceResultEntry): void {
  setPerTraceResults((prev) => ({ ...prev, [key]: result }));
}

/** Merge many entries into perTraceResults in a single spread (one reactive update). */
function bulkUpdateTraceResults(entries: Record<string, TraceResultEntry>): void {
  setPerTraceResults((prev) => ({ ...prev, ...entries }));
}

export {
  runState,
  setRunState,
  currentIteration,
  setCurrentIteration,
  totalSubsetTraceJobs,
  setTotalSubsetTraceJobs,
  completedSubsetTraceJobs,
  setCompletedSubsetTraceJobs,
  convergenceHistory,
  currentTauRise,
  setCurrentTauRise,
  currentTauDecay,
  setCurrentTauDecay,
  runPhase,
  setRunPhase,
  convergedAtIteration,
  setConvergedAtIteration,
  runError,
  setRunError,
  failedJobs,
  setFailedJobs,
  runMaxFiringRate,
  setRunMaxFiringRate,
  alphaValues,
  pveValues,
  cellResultLookup,
  rectifiedCells,
  isRunLocked,
  progress,
  iterationHistory,
  resetIterationState,
  addConvergenceSnapshot,
  updateTraceResult,
  bulkUpdateTraceResults,
  snapshotIteration,
  cellSubsetKey,
};
