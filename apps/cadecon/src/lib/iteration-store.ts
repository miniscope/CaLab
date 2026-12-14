import { createSignal, createMemo } from 'solid-js';
import { rectifiedCellIndices } from './rectified-input.ts';
import type { SessionKernelCheck, SubsetKernelMedian } from './session-check.ts';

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

/** The two kernel loops of a single-session run: the plain shape fit and the realigned one. */
export type KernelRoute = 'plain' | 'realigned';

export interface KernelSnapshot {
  /**
   * Iteration index in the run's numbering. A run with several kernel routes numbers its
   * loops one after another (the second loop continues where the first stopped) and records
   * a single iteration 0, the first loop's seed.
   */
  iteration: number;
  /** The loop this snapshot belongs to; absent when the run has one loop. */
  route?: KernelRoute;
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
  /**
   * Median frames the subsets' bi-exponential fits moved the counts before fitting
   * the shape (positive = later, i.e. they were placed early). Diagnostic only;
   * null on snapshots without kernel fits (iteration 0).
   */
  countShiftFrames?: number | null;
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
/** One loop's result in a run with several kernel routes. */
export interface KernelVoteRoute {
  route: KernelRoute;
  /** The loop's final kernel (median of its converged tail), seconds. */
  tauRise: number;
  tauDecay: number;
  /** Iterations this loop ran. */
  iterations: number;
  /** Iteration (run numbering) at which this loop converged; null if it hit the cap. */
  convergedAt: number | null;
}

/** Why the trace-only kernel did not vote. */
export type TraceKernelWithheld =
  'frame_noise' | 'frame_noise_unreadable' | 'no_cells' | 'no_kernel' | 'no_bracket';

/** How the kernel of a single-session run was chosen from its routes. */
export interface KernelVote {
  routes: KernelVoteRoute[];
  /** The trace-only kernel when it voted, else null (see `traceWithheld`). */
  trace: { tauRise: number; tauDecay: number } | null;
  traceWithheld: TraceKernelWithheld | null;
  /** Frame-noise statistic (median lag-1 autocorrelation of second differences); null if unreadable. */
  frameNoise: number | null;
  /** The route the kernel is, or 'interior' when the median lies between the three. */
  picked: KernelRoute | 'trace' | 'interior';
  /** The kernel the final pass solved with, seconds. */
  tauRise: number;
  tauDecay: number;
}

/** How a run with several kernel routes chose its kernel; null for a run with one loop or before the vote. */
const [kernelVote, setKernelVote] = createSignal<KernelVote | null>(null);

/** The run's per-session kernel check, set when its loop ends; null before. */
const [sessionCheck, setSessionCheck] = createSignal<SessionKernelCheck | null>(null);
/** The per-subset medians the per-session check read, for the session views; null before it. */
const [checkedSubsets, setCheckedSubsets] = createSignal<SubsetKernelMedian[] | null>(null);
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
  setKernelVote(null);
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

/**
 * The snapshot whose bi-exponential fit the run reports (beta, fast part, residual, h_free,
 * count shift): the last one; in a run with several kernel routes, the last one of the loop
 * whose kernel was picked. Null when the picked kernel is not a loop's (the trace-only kernel
 * or a median between the routes): no fit was made at that kernel.
 */
export function kernelFitSnapshot(): KernelSnapshot | null {
  const h = convergenceHistory();
  const vote = kernelVote();
  if (!vote) return h.length > 0 ? h[h.length - 1] : null;
  if (vote.picked !== 'plain' && vote.picked !== 'realigned') return null;
  for (let i = h.length - 1; i >= 0; i--) if (h[i].route === vote.picked) return h[i];
  return null;
}

/** Kernel a run reports: the one its final pass solved with, plus the bi-exponential fit terms of `kernelFitSnapshot`. */
export interface RunKernel {
  /** Slow rise time constant (s) of the kernel the final pass solved with; null before any fit. */
  tauRise: number | null;
  /** Slow decay time constant (s) of the kernel the final pass solved with; null before any fit. */
  tauDecay: number | null;
  /** Fit terms of `kernelFitSnapshot` (null when the kernel is not a loop's); the final pass does not use them. */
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
  const fit = kernelFitSnapshot();
  return {
    tauRise: currentTauRise() ?? last?.tauRise ?? null,
    tauDecay: currentTauDecay() ?? last?.tauDecay ?? null,
    beta: fit?.beta ?? null,
    tauRiseFast: fit?.tauRiseFast ?? null,
    tauDecayFast: fit?.tauDecayFast ?? null,
    betaFast: fit?.betaFast ?? null,
    residual: fit ? fit.residual : null,
  };
}

/** `kernelVote` as results.json and the project run record write it (snake case); null for a run with one loop. */
export interface KernelVoteRecord {
  routes: Array<{
    route: KernelRoute;
    tau_rise: number;
    tau_decay: number;
    iterations: number;
    converged_at_iteration: number | null;
  }>;
  trace_kernel: { tau_rise: number; tau_decay: number } | null;
  trace_kernel_withheld: TraceKernelWithheld | null;
  frame_noise_statistic: number | null;
  picked: KernelVote['picked'];
}

export function kernelVoteRecord(): KernelVoteRecord | null {
  const v = kernelVote();
  if (!v) return null;
  return {
    routes: v.routes.map((r) => ({
      route: r.route,
      tau_rise: r.tauRise,
      tau_decay: r.tauDecay,
      iterations: r.iterations,
      converged_at_iteration: r.convergedAt,
    })),
    trace_kernel: v.trace ? { tau_rise: v.trace.tauRise, tau_decay: v.trace.tauDecay } : null,
    trace_kernel_withheld: v.traceWithheld,
    frame_noise_statistic: v.frameNoise,
    picked: v.picked,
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
  setCheckedSubsets,
  kernelVote,
  setKernelVote,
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
