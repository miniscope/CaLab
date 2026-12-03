// --- CaDecon Worker Message Protocol ---

/** Results from InDeCa trace inference (mirrors Rust InDecaResult). */
export interface TraceResult {
  sCounts: Float32Array;
  /** Continuous fit before counting (Rust `s_fit`): relaxed frame mass over the
   *  counting unit, continuous counts per frame, same length as sCounts. Only
   *  from the given-unit (final-pass) solve; output only, never feeds counts. */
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

/** The single-spike unit of every cell of a recording (WASM `blind_units`), in the order the cells were sent. */
export interface BlindUnits {
  /** Index of the recording's shared level-model combination. */
  shared: number;
  /** Size of one spike per cell, raw-trace units; always finite and positive. */
  u: number[];
  /** Count-law parameter per cell (the recording's median for a cell that could not be fitted; NaN if none could). */
  rho: number[];
  /** Measured noise sd over the unit per cell (NaN without a noise reading): start of the counting step's noise scale. */
  s0: number[];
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
}

/** Previous biexponential result for warm-starting the next fit (fit_mode not needed). */
export type WarmBiexp = Omit<KernelResult, 'hFree' | 'fitMode'>;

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
      /** Given size of one spike (raw-trace units); absent = the rate-cap size search. */
      unit?: number;
      /** With `unit`: [shared, rho] from `BlindUnits`, for the noise / event classing and the burst-count rule. */
      occ?: number[];
    }
  | {
      /** The single-spike unit of every cell, from the raw traces and the kernel. */
      type: 'blind-job';
      jobId: number;
      /** nCells traces of nTimepoints samples each, cell-major. */
      tracesFlat: Float32Array;
      nCells: number;
      nTimepoints: number;
      tauRise: number;
      tauDecay: number;
      fs: number;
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
  | { type: 'kernel-complete'; jobId: number; result: KernelResult }
  | { type: 'seed-trace-complete'; jobId: number; result: SeedTraceResult }
  | { type: 'blind-complete'; jobId: number; units: BlindUnits }
  | { type: 'overview-complete'; jobId: number; cells: import('@calab/core').CellOverview[] }
  | { type: 'cancelled'; jobId: number }
  | { type: 'error'; jobId: number; message: string };
