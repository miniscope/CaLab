// --- CaDecon Worker Message Protocol ---

/** Results from InDeCa trace inference (mirrors Rust InDecaResult). */
export interface TraceResult {
  sCounts: Float32Array;
  /** Continuous fit before counting (Rust `s_fit`): per frame max(x, 0) / a,
   *  the relaxed mass over the picked spike size, same length as sCounts, zero
   *  in the edge zones. One unknown scale per cell, not spikes/s. Output only. */
  activityFit?: Float32Array;
  filteredTrace?: Float32Array;
  alpha: number;
  baseline: number;
  threshold: number;
  pve: number;
  iterations: number;
  converged: boolean;
  /** Per-sample noise variance of the processed working trace (the trace
   *  `filteredTrace` reports): raw high-band noise variance through the
   *  bandpass times `chainNoiseGain`; 0 without a measurable noise floor.
   *  PVE ceiling = 1 - noiseVarProcessed / var(filteredTrace). */
  noiseVarProcessed?: number;
  /** Gain of the rolling-quantile baseline stage on the noise energy
   *  (the factor the selection's noise budget carries; 1 when not measured). */
  chainNoiseGain?: number;
  /** Diagnostics (display only, never change results). The binarization hit the
   *  per-frame cap (max firing rate) so the busiest frames are clipped. */
  capLimited?: boolean;
  /** No spike size passed the one-standard-error test (the best-fitting size was used, usually the floor). */
  noSizeFit?: boolean;
  /** Tallest event peak relative to the typical event peak; large = one outlier
   *  event sets the spike size for the whole trace. */
  peakOutlierRatio?: number;
  /** Spikes that could not be placed (no frame with room) and were dropped. */
  droppedSpikes?: number;
  /** The input trace looks rectified at zero (non-negative, many exact zeros:
   *  clipped or already denoised). Unsupported input; a warning only. */
  rectifiedInput?: boolean;
}

/** One cell solved over several segments (recording sessions) with one spike
 *  size shared by all of them (mirrors Rust SegmentsResult). */
export interface SegmentsResult {
  /** Per segment, in input order: its result, with the shared spike size in
   *  place of its own pick (`alpha` and `baseline` fitted on the segment;
   *  `capLimited` and `noSizeFit` are the cell's). `null` for a segment
   *  holding a non-finite sample: not solved, no part in the spike size. */
  segments: (TraceResult | null)[];
  /** Per segment, the working scale its relaxed problem was solved at (the
   *  peak-to-trough of its working trace, trace units); `null` when skipped. */
  prescales: (number | null)[];
  /** The shared spike size in trace units (the fluorescence of one spike at
   *  gain 1); 0 when no segment has an event. */
  spikeSize: number;
  /** Index of the segment holding the busiest frame, which sets the floor of
   *  the size search; `null` when no segment has an event. */
  sizeSegment: number | null;
  /** The size ended at the floor: the cap set it. */
  capLimited: boolean;
  /** No size passed the one-standard-error test on the summed error. */
  noSizeFit: boolean;
  /** The size the busiest segment alone would get, trace units (a readout). */
  spikeSizeBusiestAlone: number;
}

/** Results from peak-seeded spike detection on a single trace. */
export interface SeedTraceResult {
  sCounts: Float32Array;
  alpha: number;
  baseline: number;
}

/** Results from kernel estimation + bi-exponential fitting. */
/** Outcome of the bi-exponential fit; mirrors the Rust FitMode enum. */
export type FitMode = 'TwoComponent' | 'SlowOnly' | 'Degenerate' | 'Empty';

export interface KernelResult {
  hFree: Float32Array;
  tauRise: number;
  tauDecay: number;
  beta: number;
  residual: number;
  tauRiseFast: number;
  tauDecayFast: number;
  betaFast: number;
  fitMode: FitMode;
  /** The valid-window kernel fit had fewer valid rows than kernel lags and used the plain fit. */
  validWindowFallback?: boolean;
}

/** Previous biexponential result for warm-starting the next fit (fit_mode not needed). */
export type WarmBiexp = Omit<KernelResult, 'hFree' | 'fitMode' | 'validWindowFallback'>;

/** Normal equations of the valid-window kernel fit of a set of traces (mirrors Rust KernelNormal). */
export interface KernelNormal {
  /** G = S^T S, row-major kernelLength x kernelLength. */
  gram: Float64Array;
  /** b = S^T y, kernelLength entries. */
  rhs: Float64Array;
  /** Rows kept, summed over the set's traces. */
  validRows: number;
}

/** Model-free per-cell overview metrics (display only; never fed to the solver). */
export type { CellOverview } from '@calab/core';

/** Messages sent TO a CaDecon worker. */
export type CaDeconWorkerInbound =
  | {
      type: 'trace-job';
      jobId: number;
      trace: Float32Array;
      tauRise: number;
      tauDecay: number;
      fs: number;
      /** Highest burst rate (spikes/s): caps spikes per frame at max(1, round(rate / fs)). */
      maxFiringRate: number;
      maxIters: number;
      tol: number;
      hpEnabled: boolean;
      lpEnabled: boolean;
      /** L1 sparsity penalty on spike solution. */
      lambda: number;
      /** Previous iteration s_counts (per native frame) for warm-start. */
      warmCounts?: Float32Array;
    }
  | {
      type: 'kernel-job';
      jobId: number;
      tracesFlat: Float32Array;
      spikesFlat: Float32Array;
      traceLengths: Uint32Array;
      alphas: Float64Array;
      baselines: Float64Array;
      kernelLength: number;
      fs: number;
      maxIters: number;
      tol: number;
      refine: boolean;
      /** TV-L1 smoothness penalty weight for kernel estimation. */
      smoothLambda: number;
      /** Number of early free-kernel samples to skip in bi-exponential fitting. */
      biexpSkip: number;
      /** Previous iteration's free kernel for warm-start. */
      warmKernel?: Float32Array;
      /** Previous biexp result for warm-starting the fit. */
      warmBiexp?: WarmBiexp;
      /** tau_decay the trace jobs used; > 0 fits the kernel only on each trace's valid window (frames the counted events fully explain). */
      validTauD?: number;
    }
  | {
      /** The normal equations of a set of traces (`indeca_kernel_normal_valid`); fields as
       *  in `kernel-job`. */
      type: 'normal-job';
      jobId: number;
      tracesFlat: Float32Array;
      spikesFlat: Float32Array;
      traceLengths: Uint32Array;
      alphas: Float64Array;
      baselines: Float64Array;
      kernelLength: number;
      fs: number;
      /** tau_decay the solves used; > 0 keeps only each trace's valid window. */
      validTauD: number;
    }
  | {
      /** Kernel estimation from summed normal equations, then the bi-exponential fit of
       *  `kernel-job` (cold start). Answered with `kernel-complete`. */
      type: 'normal-fit-job';
      jobId: number;
      gram: Float64Array;
      rhs: Float64Array;
      kernelLength: number;
      fs: number;
      maxIters: number;
      tol: number;
      refine: boolean;
      smoothLambda: number;
      biexpSkip: number;
    }
  | {
      /** One cell over several segments with one spike size
       *  (`indeca_solve_trace_segments`). */
      type: 'segments-job';
      jobId: number;
      /** The segments one after another. */
      trace: Float32Array;
      /** Frames per segment; sums to `trace.length`. */
      lengths: Uint32Array;
      /** Frame rate per segment (Hz); all must give the same per-frame cap. */
      fs: Float64Array;
      /** Gain per segment: one spike's fluorescence there is gain times the
       *  shared size. 1 for every segment unless a gain is measured. */
      gains: Float64Array;
      tauRise: number;
      tauDecay: number;
      maxFiringRate: number;
      maxIters: number;
      tol: number;
      hpEnabled: boolean;
      lpEnabled: boolean;
      lambda: number;
    }
  | {
      type: 'seed-trace-job';
      jobId: number;
      trace: Float32Array;
      fs: number;
    }
  | {
      /** Dataset overview pass: model-free metrics for a chunk of cells. */
      type: 'overview-job';
      jobId: number;
      /** nCells traces of nTimepoints samples each, cell-major. */
      tracesFlat: Float32Array;
      nCells: number;
      nTimepoints: number;
      fs: number;
      minSeparationSamples: number;
      isDff: boolean;
      baselineBins: number;
    }
  | { type: 'cancel' };

/** Messages sent FROM a CaDecon worker. */
export type CaDeconWorkerOutbound =
  | { type: 'ready' }
  | { type: 'trace-complete'; jobId: number; result: TraceResult }
  | { type: 'segments-complete'; jobId: number; result: SegmentsResult }
  | { type: 'kernel-complete'; jobId: number; result: KernelResult }
  | { type: 'normal-complete'; jobId: number; result: KernelNormal }
  | { type: 'seed-trace-complete'; jobId: number; result: SeedTraceResult }
  | { type: 'overview-complete'; jobId: number; cells: import('@calab/core').CellOverview[] }
  | { type: 'cancelled'; jobId: number }
  | { type: 'error'; jobId: number; message: string };
