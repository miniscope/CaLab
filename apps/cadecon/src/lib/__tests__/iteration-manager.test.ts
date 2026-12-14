/**
 * Tests for iteration-manager state transitions and dispatch sequencing.
 *
 * The module holds internal state (worker pool, pause resolver, job counter)
 * across calls, so each test calls `resetRun()` in afterEach to leave the
 * module clean for the next test. Stores are also module singletons; we reset
 * the iteration store explicitly and only touch data-store / subset-store in
 * the mocked-pool integration tests.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock the worker-pool factory before importing iteration-manager so the
// module picks up the fake pool on its first reference.
vi.mock('../cadecon-pool.ts', () => {
  return { createCaDeconWorkerPool: () => createFakePool() };
});

import type { CaDeconPoolJob } from '../cadecon-pool.ts';
import type { KernelResult, SegmentsResult, TraceResult } from '../../workers/cadecon-types.ts';
import {
  pauseRun,
  resumeRun,
  stopRun,
  resetRun,
  startRun,
  subsetCellJobs,
  finalizationCells,
  finalEntry,
  capMismatch,
} from '../iteration-manager.ts';
import type { SessionSpan } from '../session-store.ts';
import {
  runState,
  setRunState,
  runPhase,
  setRunPhase,
  currentIteration,
  setCurrentIteration,
  convergenceHistory,
  convergedAtIteration,
  currentTauRise,
  currentTauDecay,
  resetIterationState,
  runError,
  failedJobs,
  cellResultLookup,
  kernelVote,
} from '../iteration-store.ts';
import { buildCaDeconResultsPayload } from '../export-utils.ts';
import { setSessionTable } from '../session-store.ts';
import {
  parsedData,
  setParsedData,
  setDimensionsConfirmed,
  setSamplingRate,
  setSwapped,
  resetImport,
} from '../data-store.ts';
import { setNumSubsets } from '../subset-store.ts';
import {
  setMaxIterations,
  setConvergenceTol,
  kernelFistaMaxIters,
  setKernelFistaMaxIters,
} from '../algorithm-store.ts';

// ── Fake pool ──────────────────────────────────────────────────────────────

type DispatchedJob = CaDeconPoolJob;

interface FakePool {
  dispatch(job: DispatchedJob): void;
  cancelAll(): void;
  dispose(): void;
  jobs: DispatchedJob[];
  /** Jobs parked by `jobBehavior` returning 'hold'; settled (cancelled) by dispose(). */
  held: DispatchedJob[];
  cancelCount: number;
  disposeCount: number;
}

let fakePool: FakePool | null = null;

/**
 * Per-job override of how the fake pool settles a job: 'complete' (default),
 * 'error' (onError), 'hold' (never settles until dispose), or 'throw' (the
 * dispatch call itself throws, modelling an unexpected bug in the run loop).
 */
type JobBehavior = 'complete' | 'error' | 'hold' | 'throw';
let jobBehavior: ((job: DispatchedJob, index: number) => JobBehavior) | null = null;

/**
 * Per-call override for the fake pool's kernel results, so a test can hand
 * individual subsets a chosen `fitMode` / tau. Receives the 0-based index of
 * the kernel job across the whole run: the first `numSubsets` calls are the
 * seed phase, and each iteration consumes `numSubsets` more.
 */
let kernelResultOverride: ((callIndex: number) => Partial<KernelResult>) | null = null;
let kernelCallCount = 0;
/** Kernel-fit result by route (plain fit = false, realigned = true); null = the default. */
let kernelByRealign: ((realign: boolean) => Partial<KernelResult>) | null = null;

function createFakePool(): FakePool {
  const pool: FakePool = {
    jobs: [],
    held: [],
    cancelCount: 0,
    disposeCount: 0,
    dispatch(job) {
      const behavior = jobBehavior?.(job, pool.jobs.length) ?? 'complete';
      if (behavior === 'throw') throw new Error('dispatch exploded');
      pool.jobs.push(job);
      if (behavior === 'hold') {
        pool.held.push(job);
        return;
      }
      // Like the Rust solver, reject a trace with any non-finite sample.
      const nonFinite =
        (job.kind === 'trace' || job.kind === 'seed-trace') &&
        job.trace.some((v) => !Number.isFinite(v));
      // Resolve on a microtask so the iteration manager can continue its async
      // loop naturally (no synchronous re-entry from inside dispatch).
      queueMicrotask(() =>
        behavior === 'error' || nonFinite
          ? job.onError(`job ${job.jobId} failed`)
          : completeJob(job),
      );
    },
    cancelAll() {
      pool.cancelCount++;
    },
    dispose() {
      pool.disposeCount++;
      // Like the real pool: disposing settles outstanding jobs as cancelled.
      const held = pool.held.splice(0);
      for (const job of held) job.onCancelled();
    },
  };
  fakePool = pool;
  return pool;
}

/** The fake pool's trace result: one spike mid-trace, alpha 1. */
function fakeTrace(trace: Float32Array): TraceResult {
  const n = trace.length;
  const sCounts = new Float32Array(n);
  sCounts[Math.floor(n / 2)] = 1;
  return {
    sCounts,
    filteredTrace: new Float32Array(trace),
    alpha: 1,
    baseline: 0,
    threshold: 0.1,
    pve: 0.9,
    iterations: 10,
    converged: true,
  };
}

/** What the fake trace-kernel job returns; reset before each test. */
let traceKernelResult: { kernel: [number, number] | null; brackets: boolean } = {
  kernel: null,
  brackets: false,
};

function completeJob(job: DispatchedJob): void {
  if (job.kind === 'segments') {
    // Like the Rust solver: a segment with a non-finite sample is skipped (null).
    let at = 0;
    const segments = Array.from(job.lengths, (len) => {
      const seg = job.trace.subarray(at, at + len);
      at += len;
      return seg.every((v) => Number.isFinite(v)) ? fakeTrace(new Float32Array(seg)) : null;
    });
    const result: SegmentsResult = {
      segments,
      prescales: segments.map((x) => (x ? 1 : null)),
      spikeSize: 1,
      sizeSegment: segments.findIndex((x) => x !== null),
      capLimited: false,
      noSizeFit: false,
      spikeSizeBusiestAlone: 1,
    };
    job.onComplete(result);
  } else if (job.kind === 'trace') {
    const n = job.trace.length;
    // Emit a plausible but simple result: small sparse spike, alpha=1
    const sCounts = new Float32Array(n);
    sCounts[Math.floor(n / 2)] = 1;
    job.onComplete({
      sCounts,
      filteredTrace: new Float32Array(job.trace),
      alpha: 1,
      baseline: 0,
      threshold: 0.1,
      pve: 0.9,
      iterations: 10,
      converged: true,
    });
  } else if (job.kind === 'kernel') {
    const hFree = new Float32Array(job.kernelLength);
    hFree[1] = 1;
    const override = {
      ...(kernelResultOverride?.(kernelCallCount++) ?? {}),
      ...(kernelByRealign?.(job.realign ?? true) ?? {}),
    };
    job.onComplete({
      hFree,
      tauRise: 0.05,
      tauDecay: 0.4,
      beta: 1,
      residual: 0.01,
      tauRiseFast: 0.05,
      tauDecayFast: 0.4,
      betaFast: 1,
      fitMode: 'TwoComponent',
      ...override,
    });
  } else if (job.kind === 'seed-trace') {
    const n = job.trace.length;
    const sCounts = new Float32Array(n);
    sCounts[1] = 1;
    job.onComplete({ sCounts, alpha: 1, baseline: 0 });
  } else if (job.kind === 'trace-kernel') {
    // No trace-only kernel unless a test supplies one: the plain loop's kernel then stands.
    job.onComplete(traceKernelResult);
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────

function seedMinimalRun(opts?: {
  numCells?: number;
  numTimepoints?: number;
  fs?: number;
  /** Independent noise per frame in place of the smooth bump pattern. */
  frameNoise?: boolean;
}): void {
  const numCells = opts?.numCells ?? 2;
  const numTimepoints = opts?.numTimepoints ?? 60;
  const fs = opts?.fs ?? 30;
  const data = new Float64Array(numCells * numTimepoints);
  // Simple bump pattern so the fake pool sees non-trivial input
  for (let i = 0; i < data.length; i++) data[i] = Math.sin(i * 0.1);
  if (opts?.frameNoise) {
    let x = 12345;
    for (let i = 0; i < data.length; i++) {
      x = (x * 1664525 + 1013904223) % 4294967296;
      data[i] = x / 4294967296;
    }
  }
  setParsedData({ data, shape: [numCells, numTimepoints], dtype: '<f8', fortranOrder: false });
  setDimensionsConfirmed(true);
  setSwapped(false);
  setSamplingRate(fs);
  setNumSubsets(1);
  setMaxIterations(2);
  setConvergenceTol(0.01);
}

// ── State transition tests (no pool) ───────────────────────────────────────

describe('iteration-manager: state transitions', () => {
  beforeEach(() => {
    resetIterationState();
  });

  afterEach(() => {
    resetRun();
  });

  describe('pauseRun', () => {
    it('transitions running → paused', () => {
      setRunState('running');
      pauseRun();
      expect(runState()).toBe('paused');
    });

    it.each(['idle', 'paused', 'stopping', 'complete'] as const)('is a no-op from %s', (state) => {
      setRunState(state);
      pauseRun();
      expect(runState()).toBe(state);
    });
  });

  describe('resumeRun', () => {
    it('transitions paused → running', () => {
      setRunState('paused');
      resumeRun();
      expect(runState()).toBe('running');
    });

    it.each(['idle', 'running', 'stopping', 'complete'] as const)('is a no-op from %s', (state) => {
      setRunState(state);
      resumeRun();
      expect(runState()).toBe(state);
    });
  });

  describe('stopRun', () => {
    it('sets runState to stopping and runPhase to idle', () => {
      setRunState('running');
      setRunPhase('inference');
      stopRun();
      expect(runState()).toBe('stopping');
      expect(runPhase()).toBe('idle');
    });

    it('is safe when no pool has been created', () => {
      setRunState('idle');
      expect(() => stopRun()).not.toThrow();
      expect(runState()).toBe('stopping');
    });
  });

  describe('resetRun', () => {
    it('clears iteration state back to defaults', () => {
      setRunState('complete');
      setRunPhase('finalization');
      setCurrentIteration(5);
      resetRun();
      expect(runState()).toBe('idle');
      expect(runPhase()).toBe('idle');
      expect(currentIteration()).toBe(0);
      expect(convergenceHistory()).toEqual([]);
      expect(convergedAtIteration()).toBeNull();
    });
  });
});

// ── startRun early exits ───────────────────────────────────────────────────

describe('iteration-manager: startRun prerequisites', () => {
  beforeEach(() => {
    resetIterationState();
    resetImport();
  });

  afterEach(() => {
    resetRun();
    resetImport();
  });

  it('exits immediately when no data is loaded', async () => {
    await startRun();
    expect(runState()).toBe('idle');
    expect(fakePool).toBeNull(); // pool was never created
  });
});

// ── startRun integration with mocked pool ──────────────────────────────────

describe('iteration-manager: startRun dispatch sequence', () => {
  beforeEach(() => {
    resetIterationState();
    resetImport();
  });

  afterEach(() => {
    resetRun();
    resetImport();
    fakePool = null;
    kernelResultOverride = null;
    kernelCallCount = 0;
  });

  it('runs through seed → iterate → finalize and reaches complete', async () => {
    seedMinimalRun();
    await startRun();

    expect(runState()).toBe('complete');
    expect(runPhase()).toBe('idle');
    expect(fakePool).not.toBeNull();
    // Jobs were dispatched: seed-trace + kernel seed + at least one iteration
    // of trace/kernel jobs + finalization trace jobs.
    const kinds = fakePool!.jobs.map((j) => j.kind);
    expect(kinds).toContain('seed-trace');
    expect(kinds).toContain('kernel');
    expect(kinds).toContain('trace');
    expect(kinds).toContain('segments');
    // Convergence history records iteration 0 + at least one iteration
    expect(convergenceHistory().length).toBeGreaterThanOrEqual(2);

    // Snapshots carry the shape coordinate; the constant-kernel fake pool
    // resolves to a well-defined (non-degenerate) shape and is not rise-clamped.
    const last = convergenceHistory().at(-1)!;
    expect(last.tPeak).not.toBeNull();
    expect(last.fwhm).not.toBeNull();
    expect(last.riseUnresolved).toBe(false);

    // Asymptote signals populate: R² = 1 - residual(0.01)/||h||²(1) = 0.99,
    // median PVE = 0.9 (fake pool), and stability is defined by iteration 2.
    expect(last.kernelFitR2!).toBeCloseTo(0.99, 2);
    expect(last.medianPve!).toBeCloseTo(0.9, 5);
    expect(last.traceStability).not.toBeNull();
    expect(last.traceStability!).toBeCloseTo(0, 5);

    // Final kernel comes from the median-of-tail shape selection; the fake pool
    // reports tauRise=0.05, tauDecay=0.4, so the round-tripped selection lands near it.
    expect(currentTauRise()!).toBeGreaterThan(0.045);
    expect(currentTauRise()!).toBeLessThan(0.055);
    expect(currentTauDecay()!).toBeGreaterThan(0.38);
    expect(currentTauDecay()!).toBeLessThan(0.42);
  });

  it('converges early when the kernel shape stabilises (patience streak)', async () => {
    // The fake pool always returns the same tauRise/tauDecay, so every
    // iteration's kernel is identical → kernelRmse ~ 0 < convTol. After
    // `patience` consecutive stable iterations (past minIters) the loop stops and
    // records the FIRST iteration of the confirming window.
    seedMinimalRun();
    setMaxIterations(10);
    setConvergenceTol(0.1);
    await startRun();
    expect(convergedAtIteration()).not.toBeNull();
    // Default minIters=2, patience=3 → first stable iteration is 2, in each loop. The loops
    // are numbered one after another and the run reports where the last one converged.
    const v = kernelVote()!;
    const first = v.routes[0];
    expect(first.convergedAt!).toBeLessThanOrEqual(3);
    expect(v.routes[1].convergedAt! - first.iterations).toBeLessThanOrEqual(3);
    expect(convergedAtIteration()).toBe(v.routes[1].convergedAt);
  });

  it('stopRun mid-run transitions through stopping into complete', async () => {
    seedMinimalRun();
    setMaxIterations(50);
    const runPromise = startRun();
    // Give the microtask queue a chance to dispatch the seed jobs
    await Promise.resolve();
    stopRun();
    await runPromise;
    expect(runState()).toBe('complete');
    expect(fakePool!.cancelCount).toBeGreaterThan(0);
  });

  it('disposes the pool when the run completes, and resetRun does not double-dispose', async () => {
    seedMinimalRun();
    await startRun();
    const pool = fakePool!;
    expect(pool.disposeCount).toBe(1);
    resetRun();
    expect(pool.disposeCount).toBe(1);
    expect(runState()).toBe('idle');
  });
});

// ── Fit provenance ─────────────────────────────────────────────────────────

describe('iteration-manager: only fits that resolved something get a vote', () => {
  beforeEach(() => {
    resetIterationState();
    resetImport();
  });

  afterEach(() => {
    resetRun();
    resetImport();
    fakePool = null;
    kernelResultOverride = null;
    kernelCallCount = 0;
  });

  /**
   * Half the subsets report a `Degenerate` fit with a wildly different
   * tau_decay. A plain median over four values, two of which are 3.0, lands at
   * 1.7 — a number no subset measured and no kernel has. Excluding the
   * degenerate pair leaves the 0.4 the real fits agree on.
   */
  it('keeps a degenerate subset out of the reported tau', async () => {
    const subsets = 4;
    seedMinimalRun({ numCells: 8, numTimepoints: 120 });
    setNumSubsets(subsets);
    setMaxIterations(2);

    kernelResultOverride = (i) => {
      if (i < subsets) return {}; // seed phase: all healthy
      return (i - subsets) % subsets < 2
        ? {}
        : { tauDecay: 3.0, tauRise: 0.3, beta: -1, fitMode: 'Degenerate' as const };
    };

    await startRun();
    expect(runState()).toBe('complete');

    const last = convergenceHistory().at(-1)!;
    expect(last.tauDecay).toBeCloseTo(0.4, 3);
    expect(last.tauDecay).toBeLessThan(1.0);

    // The count is still reported over every subset — filtering the vote must
    // not hide the fact that half the subsets failed.
    expect(last.degenerateSubsets).toBe(2);
    expect(last.totalSubsetFits).toBe(subsets);
  });

  /**
   * `Empty` carries an infinite residual, which reaches both the residual
   * median and `1 - residual/||h||²`.
   *
   * Two of four, not one: a median over four values absorbs a single
   * infinity, so a one-bad-subset fixture passes with or without the fix and
   * proves nothing. At two the median is the mean of the middle pair, one of
   * which is infinite, and both signals go to Infinity / -Infinity — which is
   * what the asymptote charts were then asked to plot.
   */
  it('keeps empty fits out of the residual median and the kernel-fit R²', async () => {
    const subsets = 4;
    seedMinimalRun({ numCells: 8, numTimepoints: 120 });
    setNumSubsets(subsets);
    setMaxIterations(2);

    kernelResultOverride = (i) => {
      if (i < subsets) return {};
      return (i - subsets) % subsets < 2
        ? { residual: Number.POSITIVE_INFINITY, beta: 0, fitMode: 'Empty' as const }
        : {};
    };

    await startRun();

    const last = convergenceHistory().at(-1)!;
    expect(last.kernelFitR2).not.toBeNull();
    expect(Number.isFinite(last.kernelFitR2!)).toBe(true);
    // The two healthy subsets: 1 - 0.01/1 = 0.99.
    expect(last.kernelFitR2!).toBeCloseTo(0.99, 2);
    expect(Number.isFinite(last.residual)).toBe(true);
    expect(last.residual).toBeCloseTo(0.01, 5);
  });

  /**
   * When nothing is trustworthy there is no honest kernel to report, but the
   * run still has to finish and record what happened. The snapshot says so by
   * having every subset counted as degenerate.
   */
  it('still completes, and says so, when no subset resolved a fit', async () => {
    const subsets = 2;
    seedMinimalRun({ numCells: 4, numTimepoints: 120 });
    setNumSubsets(subsets);
    setMaxIterations(2);

    kernelResultOverride = (i) => (i < subsets ? {} : { beta: -1, fitMode: 'Degenerate' as const });

    await startRun();
    expect(runState()).toBe('complete');

    const last = convergenceHistory().at(-1)!;
    expect(last.degenerateSubsets).toBe(last.totalSubsetFits);
    expect(last.totalSubsetFits).toBeGreaterThan(0);
    // The fallback has to produce a real number: filtering every subset out
    // and then taking a median of nothing would yield NaN and poison the
    // convergence metric from here on.
    expect(Number.isFinite(last.tauDecay)).toBe(true);
    expect(last.tauDecay).toBeGreaterThan(0);
    expect(last.tauRise).toBeLessThan(last.tauDecay);
  });
});

// ── Failure safety ─────────────────────────────────────────────────────────

describe('iteration-manager: startRun is failure-safe', () => {
  beforeEach(() => {
    resetIterationState();
    resetImport();
  });

  afterEach(() => {
    resetRun();
    resetImport();
    fakePool = null;
    jobBehavior = null;
    kernelResultOverride = null;
    kernelCallCount = 0;
    setKernelFistaMaxIters(200);
  });

  /** Let queued microtasks (fake job completions) and their continuations run. */
  async function flush(): Promise<void> {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }

  it('a thrown error ends in runState "error" with a message and a disposed pool', async () => {
    seedMinimalRun();
    jobBehavior = () => 'throw';
    await expect(startRun()).resolves.toBeUndefined(); // never rejects

    expect(runState()).toBe('error');
    expect(runPhase()).toBe('idle');
    expect(runError()).toContain('dispatch exploded');
    expect(fakePool!.disposeCount).toBe(1);
  });

  it('aborts with an error instead of falling back when every seed job fails', async () => {
    seedMinimalRun();
    jobBehavior = (job) => (job.kind === 'seed-trace' ? 'error' : 'complete');
    await startRun();

    expect(runState()).toBe('error');
    const seedJobs = fakePool!.jobs.length;
    expect(seedJobs).toBeGreaterThan(0);
    expect(runError()).toContain(`${seedJobs} of ${seedJobs} seed-trace jobs failed`);
    expect(failedJobs()).toBe(seedJobs);
    // The run stopped at the seed phase: no kernel/trace jobs were dispatched.
    expect(fakePool!.jobs.every((j) => j.kind === 'seed-trace')).toBe(true);
    expect(fakePool!.disposeCount).toBe(1);
  });

  it('aborts when more than half of a later phase fails', async () => {
    seedMinimalRun({ numCells: 4 });
    jobBehavior = (job) => (job.kind === 'trace' ? 'error' : 'complete');
    await startRun();

    expect(runState()).toBe('error');
    expect(runError()).toMatch(/(\d+) of \1 trace inference jobs failed/);
    // Aborted in iteration 1: finalization never ran.
    expect(convergenceHistory()).toHaveLength(1);
  });

  it('tolerates a minority of failed jobs and reports the count', async () => {
    seedMinimalRun({ numCells: 4 });
    let seedJobs = 0;
    jobBehavior = (job) => (job.kind === 'seed-trace' && seedJobs++ === 0 ? 'error' : 'complete');
    await startRun();

    expect(runState()).toBe('complete');
    expect(runError()).toBeNull();
    expect(failedJobs()).toBe(1);
  });

  it('resetRun during a run: the old loop does not resume', async () => {
    seedMinimalRun();
    jobBehavior = () => 'hold';
    const runPromise = startRun();
    await flush();
    expect(fakePool!.jobs.length).toBeGreaterThan(0);
    const pool = fakePool!;
    const dispatchedBeforeReset = pool.jobs.length;

    resetRun();
    await runPromise;
    await flush();

    expect(runState()).toBe('idle');
    expect(runError()).toBeNull();
    expect(convergenceHistory()).toEqual([]);
    // Disposing settled the held jobs; the superseded loop dispatched nothing more.
    expect(pool.jobs.length).toBe(dispatchedBeforeReset);
    expect(pool.disposeCount).toBeGreaterThanOrEqual(1);
  });

  it('resetRun while stopping is safe', async () => {
    seedMinimalRun();
    jobBehavior = () => 'hold';
    const runPromise = startRun();
    await flush();
    stopRun();
    expect(runState()).toBe('stopping');

    resetRun();
    await runPromise;
    expect(runState()).toBe('idle');
  });

  it('resetRun while paused wakes the loop and it unwinds', async () => {
    seedMinimalRun();
    setMaxIterations(5);
    let paused = false;
    jobBehavior = (job) => {
      // Pause as soon as the seed phase is done so the loop parks on the pause gate.
      if (!paused && job.kind === 'kernel') {
        paused = true;
        queueMicrotask(pauseRun);
      }
      return 'complete';
    };
    const runPromise = startRun();
    await flush();
    expect(runState()).toBe('paused');
    const dispatched = fakePool!.jobs.length;

    resetRun();
    await runPromise;
    expect(runState()).toBe('idle');
    expect(fakePool!.jobs.length).toBe(dispatched);
  });

  it('snapshots solver settings at start: mid-run changes do not leak into the run', async () => {
    seedMinimalRun();
    setMaxIterations(3);
    const original = kernelFistaMaxIters();
    jobBehavior = (job) => {
      // Change the setting as soon as the first job is dispatched.
      if (job.kind === 'seed-trace') setKernelFistaMaxIters(original + 123);
      return 'complete';
    };
    await startRun();

    const kernelJobs = fakePool!.jobs.filter((j) => j.kind === 'kernel');
    expect(kernelJobs.length).toBeGreaterThan(0);
    for (const j of kernelJobs) {
      if (j.kind === 'kernel') expect(j.maxIters).toBe(original);
    }
  });

  it('stopping during the seed traces skips the seed kernel phase', async () => {
    seedMinimalRun();
    jobBehavior = (job) => {
      if (job.kind === 'seed-trace') queueMicrotask(stopRun);
      return 'complete';
    };
    await startRun();
    expect(runState()).toBe('complete');
    expect(fakePool!.jobs.some((j) => j.kind === 'kernel')).toBe(false);
  });
});

// ── Cells with non-finite samples are skipped, not failed ──────────────────

describe('iteration-manager: cells with NaN/Inf samples', () => {
  const rect = { tStart: 0, tEnd: 10, cellStart: 0, cellEnd: 4, idx: 0, session: 0 };
  const span = (o: Partial<SessionSpan> = {}): SessionSpan => ({
    ref: '',
    start: 0,
    frames: 10,
    fs: 30,
    kernelRows: null,
    nonFinite: null,
    ...o,
  });

  it('subsetCellJobs drops the rows of skipped cells from a rectangle', () => {
    const one = [span({ nonFinite: new Uint32Array([0, 5, 0, 1]) })];
    const jobs = subsetCellJobs([rect, { ...rect, cellStart: 2, cellEnd: 4, idx: 1 }], one);
    expect(jobs.map((j) => [j.cell, j.subsetIdx])).toEqual([
      [0, 0],
      [2, 0],
      [2, 1],
    ]);
    expect(subsetCellJobs([rect], [span()]).map((j) => j.cell)).toEqual([0, 1, 2, 3]);
  });

  it("subsetCellJobs keeps only the pairs that pass QC and are finite in the subset's session", () => {
    const two = [
      span({ kernelRows: Uint8Array.of(1, 0, 1, 1) }),
      span({ start: 10, nonFinite: Uint32Array.of(0, 0, 3, 0) }),
    ];
    const rects = [rect, { ...rect, tStart: 10, tEnd: 20, idx: 1, session: 1 }];
    expect(subsetCellJobs(rects, two).map((j) => [j.cell, j.subsetIdx])).toEqual([
      [0, 0],
      [2, 0],
      [3, 0],
      [0, 1],
      [1, 1],
      [3, 1],
    ]);
  });

  it('finalizationCells keeps every cell finite in at least one session', () => {
    expect(finalizationCells(4, [span({ nonFinite: new Uint32Array([1, 0, 0, 2]) })])).toEqual([
      1, 2,
    ]);
    expect(finalizationCells(3, [span()])).toEqual([0, 1, 2]);
    const two = [
      span({ nonFinite: Uint32Array.of(1, 1, 0) }),
      span({ start: 10, nonFinite: Uint32Array.of(1, 0, 0) }),
    ];
    expect(finalizationCells(3, two)).toEqual([1, 2]);
  });

  it('capMismatch refuses sessions whose per-frame caps differ', () => {
    expect(capMismatch([span({ fs: 30 })], 300)).toBeNull();
    expect(capMismatch([span({ fs: 30 }), span({ fs: 30.2 })], 300)).toBeNull();
    expect(capMismatch([span({ fs: 30 }), span({ fs: 20 })], 300)).toMatch(/\(10, 15\)/);
  });

  it('finalEntry passes one session through and stitches several, with each fit kept', () => {
    const seg = (n: number, alpha: number): TraceResult => ({
      ...fakeTrace(new Float32Array(n).fill(alpha)),
      alpha,
    });
    const base = {
      prescales: [],
      spikeSize: 2,
      capLimited: true,
      noSizeFit: false,
      spikeSizeBusiestAlone: 2.5,
    };
    const single = seg(6, 3);
    const one = finalEntry(4, { ...base, segments: [single], sizeSegment: 0 }, [
      span({ frames: 6 }),
    ]);
    expect(one.sCounts).toBe(single.sCounts);
    expect(one.filteredTrace).toBe(single.filteredTrace);
    expect([one.alpha, one.spikeSize, one.sizeSession]).toEqual([3, 2, 0]);

    const spans = [
      span({ frames: 4 }),
      span({ start: 4, frames: 6 }),
      span({ start: 10, frames: 2 }),
    ];
    const two = finalEntry(
      1,
      { ...base, segments: [seg(4, 1), null, seg(2, 5)], sizeSegment: 2 },
      spans,
    );
    expect(two.sCounts.length).toBe(12);
    expect(Array.from(two.sCounts)).toEqual([0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(two.sessions!.map((f) => f?.alpha ?? null)).toEqual([1, null, 5]);
    expect(two.alpha).toBe(5);
    expect(two.spikeSizeBusiestAlone).toBe(2.5);
  });

  it('finalEntry joins the activity fit of each session, zeros where a session was not solved', () => {
    const seg = (fit: number[] | undefined): TraceResult => ({
      ...fakeTrace(new Float32Array(fit?.length ?? 2)),
      activityFit: fit ? Float32Array.from(fit) : undefined,
    });
    const base = {
      prescales: [],
      spikeSize: 2,
      capLimited: false,
      noSizeFit: false,
      spikeSizeBusiestAlone: 2,
      sizeSegment: 0,
    };
    const spans = [
      span({ frames: 2 }),
      span({ start: 2, frames: 3 }),
      span({ start: 5, frames: 2 }),
    ];
    const two = finalEntry(0, { ...base, segments: [seg([0.5, 1]), null, seg([0, 2])] }, spans);
    expect(Array.from(two.activityFit!)).toEqual([0.5, 1, 0, 0, 0, 0, 2]);
    const one = seg([1, 0]);
    expect(finalEntry(0, { ...base, segments: [one] }, [span({ frames: 2 })]).activityFit).toBe(
      one.activityFit,
    );
    // A session without a fit leaves the cell without one, never a part-filled fit.
    const part = finalEntry(0, { ...base, segments: [seg([1, 1]), null, seg(undefined)] }, spans);
    expect(part.activityFit).toBeUndefined();
  });

  describe('a full run', () => {
    beforeEach(() => {
      resetIterationState();
      resetImport();
    });

    afterEach(() => {
      resetRun();
      resetImport();
      fakePool = null;
    });

    it('never dispatches a skipped cell, completes, and gives it no result', async () => {
      const numCells = 3;
      const numTimepoints = 60;
      const data = new Float64Array(numCells * numTimepoints);
      for (let i = 0; i < data.length; i++) data[i] = Math.sin(i * 0.1);
      data[1 * numTimepoints + 7] = NaN; // cell 1 has a dropped frame
      setParsedData({ data, shape: [numCells, numTimepoints], dtype: '<f8', fortranOrder: false });
      setDimensionsConfirmed(true);
      setSwapped(false);
      setSamplingRate(30);
      setNumSubsets(1);
      setMaxIterations(2);
      setConvergenceTol(0.01);

      await startRun();

      expect(runState()).toBe('complete');
      expect(runError()).toBeNull();
      expect(failedJobs()).toBe(0);
      const traces = fakePool!.jobs.filter((j) => j.kind === 'trace' || j.kind === 'seed-trace');
      expect(traces.length).toBeGreaterThan(0);
      for (const j of traces) {
        if (j.kind === 'trace' || j.kind === 'seed-trace') {
          expect(j.trace.every((v) => Number.isFinite(v))).toBe(true);
        }
      }
      const lookup = cellResultLookup();
      expect(lookup.has(1)).toBe(false);
      expect(lookup.get(0)?.subsetIdx).toBe(-1);
      expect(lookup.get(2)?.subsetIdx).toBe(-1);
    });
  });
});

// ── Median of the three kernel routes ──────────────────────────────────────

describe('iteration-manager: median of the kernel routes', () => {
  const PLAIN = { tauRise: 0.05, tauDecay: 0.4 };
  const REALIGNED = { tauRise: 0.3, tauDecay: 4.0 };

  beforeEach(() => {
    resetIterationState();
    resetImport();
    kernelByRealign = (realign) => (realign ? REALIGNED : PLAIN);
  });

  afterEach(() => {
    resetRun();
    resetImport();
    fakePool = null;
    kernelByRealign = null;
    traceKernelResult = { kernel: null, brackets: false };
  });

  it('runs the plain loop, then the realigned loop, and one trace-kernel job', async () => {
    seedMinimalRun({ numTimepoints: 400, frameNoise: true });
    await startRun();
    expect(runState()).toBe('complete');
    const jobs = fakePool!.jobs;
    expect(jobs.filter((j) => j.kind === 'trace-kernel')).toHaveLength(1);
    const realign = jobs.flatMap((j) => (j.kind === 'kernel' ? [j.realign] : []));
    expect(realign).toContain(false);
    expect(realign).toContain(true);
    // Plain route first, never revisited once the realigned route starts.
    expect(realign.lastIndexOf(false)).toBeLessThan(realign.indexOf(true));
  });

  it('lets the trace-only kernel break the tie between the two loops', async () => {
    seedMinimalRun({ numTimepoints: 400, frameNoise: true });
    traceKernelResult = { kernel: [0.05, 0.42], brackets: true };
    await startRun();
    // Trace kernel agrees with the plain loop: the realigned loop's wide kernel is outvoted.
    expect(currentTauDecay()!).toBeLessThan(0.5);
    expect(currentTauRise()!).toBeLessThan(0.1);
  });

  it('keeps the plain loop kernel when the trace-only kernel may not vote', async () => {
    // No bracket.
    seedMinimalRun({ numTimepoints: 400, frameNoise: true });
    traceKernelResult = { kernel: [0.3, 4.2], brackets: false };
    await startRun();
    expect(currentTauDecay()!).toBeCloseTo(PLAIN.tauDecay, 2);
    resetRun();
    resetImport();
    // Frames that share noise (smooth input): the frame-noise test is positive.
    seedMinimalRun({ numTimepoints: 400 });
    traceKernelResult = { kernel: [0.3, 4.2], brackets: true };
    await startRun();
    expect(currentTauDecay()!).toBeCloseTo(PLAIN.tauDecay, 2);
  });

  it('follows the realigned loop when the trace-only kernel agrees with it', async () => {
    seedMinimalRun({ numTimepoints: 400, frameNoise: true });
    traceKernelResult = { kernel: [0.3, 4.2], brackets: true };
    await startRun();
    expect(currentTauDecay()!).toBeGreaterThan(3.5);
  });

  it('numbers both loops in one store, records the vote, and exports the picked loop fit', async () => {
    kernelByRealign = (realign) => (realign ? { ...REALIGNED, beta: 2 } : { ...PLAIN, beta: 1 });
    seedMinimalRun({ numTimepoints: 400, frameNoise: true });
    traceKernelResult = { kernel: [0.3, 4.2], brackets: true };
    await startRun();
    const h = convergenceHistory();
    // One seed snapshot, iterations strictly increasing across the loops, every later one tagged.
    expect(h.filter((s) => s.iteration === 0)).toHaveLength(1);
    for (let i = 1; i < h.length; i++) expect(h[i].iteration).toBeGreaterThan(h[i - 1].iteration);
    const routes = h.slice(1).map((s) => s.route);
    expect(routes).toContain('plain');
    expect(routes.lastIndexOf('plain')).toBeLessThan(routes.indexOf('realigned'));
    const v = kernelVote()!;
    expect(v.routes.map((r) => r.route)).toEqual(['plain', 'realigned']);
    expect(v.routes[0].iterations + v.routes[1].iterations).toBe(h.length - 1);
    expect(v.picked).toBe('realigned');
    expect(v.trace).not.toBeNull();
    expect(v.traceWithheld).toBeNull();
    expect(v.frameNoise!).toBeLessThanOrEqual(0);
    const p = buildCaDeconResultsPayload() as Record<string, unknown>;
    expect(p.beta).toBe(2);
    expect(p.num_iterations).toBe(h.length);
    expect((p.kernel_vote as { picked: string }).picked).toBe('realigned');
    const conv = v.routes.every((r) => r.convergedAt !== null) ? v.routes[1].convergedAt : null;
    expect(convergedAtIteration()).toBe(conv);
  });

  it('exports the plain loop fit when the vote picks it, though the realigned loop ran last', async () => {
    kernelByRealign = (realign) => (realign ? { ...REALIGNED, beta: 2 } : { ...PLAIN, beta: 1 });
    seedMinimalRun({ numTimepoints: 400, frameNoise: true });
    // The trace-only kernel lies beyond the plain loop from the realigned one, so the plain
    // loop's kernel is the median.
    traceKernelResult = { kernel: [0.03, 0.2], brackets: true };
    await startRun();
    expect(kernelVote()!.picked).toBe('plain');
    const p = buildCaDeconResultsPayload() as Record<string, unknown>;
    expect(p.beta).toBe(1);
    expect(p.tau_decay as number).toBeLessThan(0.5);
  });

  it('reports no loop fit when the kernel is not a loop kernel', async () => {
    kernelByRealign = (realign) => (realign ? { ...REALIGNED, beta: 2 } : { ...PLAIN, beta: 1 });
    seedMinimalRun({ numTimepoints: 400, frameNoise: true });
    // Between the two loops in shape space: the median is the trace kernel or lies between.
    traceKernelResult = { kernel: [0.12, 1.3], brackets: true };
    await startRun();
    expect(['trace', 'interior']).toContain(kernelVote()!.picked);
    const p = buildCaDeconResultsPayload() as Record<string, unknown>;
    expect(p.beta).toBeNull();
    expect(p.residual).toBeNull();
    expect(p.h_free).toEqual([]);
  });

  it('records why the trace-only kernel did not vote', async () => {
    seedMinimalRun({ numTimepoints: 400, frameNoise: true });
    traceKernelResult = { kernel: [0.3, 4.2], brackets: false };
    await startRun();
    expect(kernelVote()!.traceWithheld).toBe('no_bracket');
    expect(kernelVote()!.trace).toBeNull();
    expect(kernelVote()!.picked).toBe('plain');
  });

  it('keeps cells with non-finite samples out of the trace-kernel job', async () => {
    seedMinimalRun({ numCells: 3, numTimepoints: 400, frameNoise: true });
    const d = Float64Array.from(parsedData()!.data as Float64Array);
    d[1 * 400 + 7] = NaN;
    setParsedData({ data: d, shape: [3, 400], dtype: '<f8', fortranOrder: false });
    await startRun();
    const tk = fakePool!.jobs.filter((j) => j.kind === 'trace-kernel');
    expect(tk).toHaveLength(1);
    const job = tk[0] as Extract<
      NonNullable<typeof fakePool>['jobs'][number],
      { kind: 'trace-kernel' }
    >;
    expect(job.nCells).toBe(2);
    expect(job.tracesFlat.length).toBe(2 * 400);
    expect(Array.from(job.tracesFlat).every((x) => Number.isFinite(x))).toBe(true);
  });

  it('runs a multi-session recording on the plain loop alone, as main does', async () => {
    seedMinimalRun({ numCells: 3, numTimepoints: 800, frameNoise: true });
    setSessionTable(parsedData(), [
      { ref: 's0/a', start: 0, frames: 400, fs: 30, kernelRows: null, nonFinite: null },
      { ref: 's1/a', start: 400, frames: 400, fs: 30, kernelRows: null, nonFinite: null },
    ]);
    await startRun();
    expect(runState()).toBe('complete');
    const jobs = fakePool!.jobs;
    expect(jobs.filter((j) => j.kind === 'trace-kernel')).toHaveLength(0);
    const realign = jobs.flatMap((j) => (j.kind === 'kernel' ? [j.realign] : []));
    expect(realign.length).toBeGreaterThan(0);
    expect(realign.every((r) => r === false)).toBe(true);
    expect(kernelVote()).toBeNull();
    expect(convergenceHistory().every((s) => s.route === undefined)).toBe(true);
    setSessionTable(null, null);
  });
});
