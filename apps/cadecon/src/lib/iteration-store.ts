import { createSignal, createMemo } from 'solid-js';
import { rectifiedCellIndices } from './rectified-input.ts';
import type { SessionKernelCheck, SubsetKernelMedian } from './session-check.ts';
import type { KernelLimits } from './kernel-limits.ts';
import type { AllDataStepReadout } from './all-data-step.ts';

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
  /** The fit resolved a transient (neither Degenerate nor Empty): it votes on the kernel. */
  trustworthy: boolean;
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
  /** Subsets whose valid-window kernel fit had fewer valid rows than kernel lags and used the plain fit (absent before the valid-window fit). */
  validWindowFallbacks?: number;
  subsets: SubsetKernelSnapshot[];
}

/** A cell's own fit in one session of its final solve (`alpha` in trace units per event). */
export interface SessionFit {
  alpha: number;
  baseline: number;
  threshold: number;
  pve: number;
  pveCeiling: number | null;
}

export interface TraceResultEntry {
  cellIndex: number;
  subsetIdx: number; // -1 during finalization (no subset)
  sCounts: Float32Array;
  /** Continuous fit before counting; set by the final pass only (see TraceResult). */
  activityFit?: Float32Array;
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
  /** Final pass only: per session, the cell's own fit there, or null where it was not solved. */
  sessions?: (SessionFit | null)[];
  /** Final pass only: the cell's one spike size over its sessions, trace units (0: no event). */
  spikeSize?: number;
  /** Final pass only: the size the busiest session alone would pick, trace units (a readout). */
  spikeSizeBusiestAlone?: number;
  /** Final pass only: the session holding the cell's busiest frame (it sets the size floor). */
  sizeSession?: number | null;
}

function cellSubsetKey(cellIndex: number, subsetIdx: number): string {
  return `${cellIndex}:${subsetIdx}`;
}

// --- Iteration History ---

export interface IterationHistoryEntry {
  iteration: number;
  /** The per-subset results of the iteration (subset windows; no full-length rows). */
  results: Record<string, TraceResultEntry>;
  tauRise: number;
  tauDecay: number;
  /** Bytes of the arrays this entry was first to hold. */
  bytes: number;
}

const MAX_HISTORY_ITERATIONS = 50;
/**
 * The history keeps its newest iterations within about this many bytes of result arrays (and at
 * least the newest one), so a run over several long sessions keeps flat memory.
 */
export const HISTORY_BYTE_BUDGET = 256 * 1024 * 1024;

// --- Signals ---

const [iterationHistory, setIterationHistory] = createSignal<IterationHistoryEntry[]>([]);
const [runState, setRunStateSignal] = createSignal<RunState>('idle');
/** The finished run's results were saved to the project, downloaded or sent to the bridge. */
const [resultsKept, setResultsKept] = createSignal(false);

/** Set where the run stands; a run that starts or resumes has nothing kept yet. */
function setRunState(state: RunState): void {
  if (state === 'running') setResultsKept(false);
  setRunStateSignal(state);
}

/** Record that the finished run's results were saved to the project, downloaded or sent to the bridge. */
function markResultsKept(): void {
  setResultsKept(true);
}

/** True while a finished run's results exist only on screen (not saved, downloaded or sent). */
const resultsUnsaved = (): boolean => runState() === 'complete' && !resultsKept();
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
/** The run's per-session kernel check, set when its loop ends; null before. */
const [sessionCheck, setSessionCheck] = createSignal<SessionKernelCheck | null>(null);
/** The per-subset medians the per-session check read, for the session views; null before it. */
const [checkedSubsets, setCheckedSubsets] = createSignal<SubsetKernelMedian[] | null>(null);
/** Which fit limit the run's kernel rests on, set when its loop ends; null before or without a kernel. */
const [kernelLimits, setKernelLimits] = createSignal<KernelLimits | null>(null);
/** The all-data steps of the final pass, set after it; null before, or when the run stopped first. */
const [allDataSteps, setAllDataSteps] = createSignal<AllDataStepReadout | null>(null);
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
  setResultsKept(false);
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
  setSessionCheck(null);
  setCheckedSubsets(null);
  setKernelLimits(null);
  setAllDataSteps(null);
}

/**
 * Snapshot the per-subset entries of perTraceResults into the iteration history (the stitched
 * full-length rows are left out; `stitchCellResult` rebuilds one on demand). Safe as a shallow
 * copy: entries are replaced wholesale, never mutated. The oldest iterations are dropped beyond
 * `MAX_HISTORY_ITERATIONS` or `HISTORY_BYTE_BUDGET`.
 */
function snapshotIteration(iteration: number, tauRise: number, tauDecay: number): void {
  const all = perTraceResults();
  setIterationHistory((prev) => {
    const last = prev.length > 0 ? prev[prev.length - 1].results : {};
    const results: Record<string, TraceResultEntry> = {};
    let bytes = 0;
    for (const [key, e] of Object.entries(all)) {
      if (e.subsetIdx === -1) continue;
      results[key] = e;
      const before = last[key];
      if (before?.sCounts !== e.sCounts) bytes += e.sCounts.byteLength;
      if (e.filteredTrace && before?.filteredTrace !== e.filteredTrace)
        bytes += e.filteredTrace.byteLength;
    }
    const next = [...prev, { iteration, results, tauRise, tauDecay, bytes }].slice(
      -MAX_HISTORY_ITERATIONS,
    );
    let total = next.reduce((a, h) => a + h.bytes, 0);
    while (next.length > 1 && total > HISTORY_BYTE_BUDGET) total -= next.shift()!.bytes;
    return next;
  });
}

/**
 * Cell `cell`'s result over all `frames` stitched from its per-subset entries in `results`,
 * as the run loop stitches the live row: windows written in subset order (a later subset wins
 * where two overlap), zeros elsewhere, scalars from the last subset. null when the cell has no
 * subset entry.
 */
export function stitchCellResult(
  results: Record<string, TraceResultEntry>,
  cell: number,
  windows: readonly { tStart: number }[],
  frames: number,
): TraceResultEntry | null {
  const mine = Object.values(results)
    .filter((e) => e.cellIndex === cell && e.subsetIdx >= 0 && windows[e.subsetIdx])
    .sort((a, b) => a.subsetIdx - b.subsetIdx);
  if (mine.length === 0) return null;
  const sCounts = new Float32Array(frames);
  const hasFiltered = mine.some((e) => e.filteredTrace);
  const filteredTrace = hasFiltered ? new Float32Array(frames) : undefined;
  for (const e of mine) {
    const t0 = windows[e.subsetIdx].tStart;
    sCounts.set(e.sCounts.subarray(0, Math.max(0, frames - t0)), t0);
    if (filteredTrace && e.filteredTrace)
      filteredTrace.set(e.filteredTrace.subarray(0, Math.max(0, frames - t0)), t0);
  }
  const lastEntry = mine[mine.length - 1];
  return { ...lastEntry, subsetIdx: -1, sCounts, filteredTrace };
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
  markResultsKept,
  resultsUnsaved,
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
  sessionCheck,
  setSessionCheck,
  checkedSubsets,
  kernelLimits,
  setKernelLimits,
  allDataSteps,
  setAllDataSteps,
  setCheckedSubsets,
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
  perTraceResults,
  cellSubsetKey,
};
