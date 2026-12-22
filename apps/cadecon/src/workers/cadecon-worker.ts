// CaDecon pool worker: WASM-backed InDeCa solver.
// Handles trace-job (spike inference), segments-job (spike inference for one
// cell over several segments with one spike size), kernel-job (kernel
// estimation + biexp fit), normal-job (the kernel fit's normal equations of a
// set of traces), normal-fit-job (kernel estimation from summed normal
// equations + biexp fit), seed-trace-job (peak detection) and overview-job.
//
// Cancellation is NOT cooperative mid-job: each handler makes synchronous WASM
// calls, so a `cancel` message is not processed until the current job returns.
// Each handler resets `cancelled` on entry, so its `if (cancelled)` checks can
// never fire: a cancel sent for an in-flight job is effectively a no-op and
// that job delivers its normal result. Only queued jobs are cancelled (by the
// pool, without reaching the worker). Stopping a run therefore waits for
// in-flight jobs; resetRun / pool.dispose() terminates the workers outright.

import {
  initWasm,
  indeca_solve_trace,
  indeca_solve_trace_segments,
  indeca_estimate_kernel,
  indeca_estimate_kernel_valid,
  indeca_kernel_normal_valid,
  indeca_estimate_kernel_normal,
  indeca_fit_biexponential,
  seed_trace,
  overview_cell,
} from '@calab/core/wasm';
import { cellOverviewFromJson, type CellOverviewJson } from '@calab/core';
import type {
  CaDeconWorkerInbound,
  CaDeconWorkerOutbound,
  FitMode,
  TraceResult,
  WarmBiexp,
} from './cadecon-types.ts';

let cancelled = false;
const EMPTY_F32 = new Float32Array(0);

const workerScope = globalThis as unknown as {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
};

function post(msg: CaDeconWorkerOutbound, transfer: Transferable[] = []): void {
  workerScope.postMessage(msg, transfer);
}

/** The serialized Rust InDecaResult. */
interface JsTraceResult {
  s_counts: number[];
  filtered_trace: number[] | null;
  alpha: number;
  baseline: number;
  threshold: number;
  pve: number;
  iterations: number;
  converged: boolean;
  noise_var_processed: number;
  chain_noise_gain: number;
  cap_limited?: boolean;
  no_size_fit?: boolean;
  peak_outlier_ratio?: number;
  dropped_spikes?: number;
  rectified_input?: boolean;
  s_fit?: number[];
}

/** Convert a serialized InDecaResult; pushes its typed arrays' buffers onto
 *  `transfers`. */
function toTraceResult(js: JsTraceResult, transfers: ArrayBuffer[]): TraceResult {
  const sCounts = new Float32Array(js.s_counts);
  const filteredTrace = js.filtered_trace ? new Float32Array(js.filtered_trace) : undefined;
  transfers.push(sCounts.buffer);
  if (filteredTrace) transfers.push(filteredTrace.buffer);
  const activityFit = js.s_fit ? new Float32Array(js.s_fit) : undefined;
  if (activityFit) transfers.push(activityFit.buffer);
  return {
    sCounts,
    activityFit,
    filteredTrace,
    alpha: js.alpha,
    baseline: js.baseline,
    threshold: js.threshold,
    pve: js.pve,
    iterations: js.iterations,
    converged: js.converged,
    noiseVarProcessed: js.noise_var_processed,
    chainNoiseGain: js.chain_noise_gain,
    capLimited: js.cap_limited,
    noSizeFit: js.no_size_fit,
    peakOutlierRatio: js.peak_outlier_ratio,
    droppedSpikes: js.dropped_spikes,
    rectifiedInput: js.rectified_input,
  };
}

function handleTraceJob(req: Extract<CaDeconWorkerInbound, { type: 'trace-job' }>): void {
  try {
    cancelled = false;

    const jsResult = indeca_solve_trace(
      req.trace,
      req.tauRise,
      req.tauDecay,
      req.fs,
      req.maxFiringRate,
      req.maxIters,
      req.tol,
      req.hpEnabled,
      req.lpEnabled,
      req.warmCounts ?? EMPTY_F32,
      req.lambda,
    ) as JsTraceResult;

    if (cancelled) {
      post({ type: 'cancelled', jobId: req.jobId });
      return;
    }

    const transfers: ArrayBuffer[] = [];
    const result = toTraceResult(jsResult, transfers);
    post({ type: 'trace-complete', jobId: req.jobId, result }, transfers);
  } catch (err) {
    post({ type: 'error', jobId: req.jobId, message: String(err) });
  }
}

function handleSegmentsJob(req: Extract<CaDeconWorkerInbound, { type: 'segments-job' }>): void {
  try {
    cancelled = false;

    const js = indeca_solve_trace_segments(
      req.trace,
      req.lengths,
      req.fs,
      req.gains,
      req.tauRise,
      req.tauDecay,
      req.maxFiringRate,
      req.maxIters,
      req.tol,
      req.hpEnabled,
      req.lpEnabled,
      req.lambda,
    ) as {
      segments: (JsTraceResult | null)[];
      prescales: (number | null)[];
      spike_size: number;
      size_segment: number | null;
      cap_limited: boolean;
      no_size_fit: boolean;
      spike_size_busiest_alone: number;
    };

    if (cancelled) {
      post({ type: 'cancelled', jobId: req.jobId });
      return;
    }

    const transfers: ArrayBuffer[] = [];
    post(
      {
        type: 'segments-complete',
        jobId: req.jobId,
        result: {
          segments: js.segments.map((r) => (r ? toTraceResult(r, transfers) : null)),
          prescales: js.prescales,
          spikeSize: js.spike_size,
          sizeSegment: js.size_segment,
          capLimited: js.cap_limited,
          noSizeFit: js.no_size_fit,
          spikeSizeBusiestAlone: js.spike_size_busiest_alone,
        },
      },
      transfers,
    );
  } catch (err) {
    post({ type: 'error', jobId: req.jobId, message: String(err) });
  }
}

function handleKernelJob(req: Extract<CaDeconWorkerInbound, { type: 'kernel-job' }>): void {
  try {
    cancelled = false;

    // Step 1: Free-form kernel estimation
    const validTauD = req.validTauD ?? 0;
    let validWindowFallback = false;
    let hFree: ArrayLike<number>;
    if (validTauD > 0) {
      const fit = indeca_estimate_kernel_valid(
        req.tracesFlat,
        req.spikesFlat,
        req.traceLengths,
        req.alphas,
        req.baselines,
        req.kernelLength,
        req.maxIters,
        req.tol,
        req.warmKernel ?? EMPTY_F32,
        req.smoothLambda,
        validTauD,
        req.fs,
      ) as { kernel: number[]; valid_rows: number; fell_back: boolean };
      hFree = fit.kernel;
      validWindowFallback = fit.fell_back;
    } else {
      hFree = indeca_estimate_kernel(
        req.tracesFlat,
        req.spikesFlat,
        req.traceLengths,
        req.alphas,
        req.baselines,
        req.kernelLength,
        req.maxIters,
        req.tol,
        req.warmKernel ?? EMPTY_F32,
        req.smoothLambda,
      );
    }

    if (cancelled) {
      post({ type: 'cancelled', jobId: req.jobId });
      return;
    }

    postKernelFit(
      req.jobId,
      new Float32Array(hFree),
      req.fs,
      req.refine,
      req.biexpSkip,
      req.warmBiexp,
      validWindowFallback,
    );
  } catch (err) {
    post({ type: 'error', jobId: req.jobId, message: String(err) });
  }
}

/** Fit the bi-exponential to `hFreeArr` (warm-started when `w` is set) and post the result. */
function postKernelFit(
  jobId: number,
  hFreeArr: Float32Array,
  fs: number,
  refine: boolean,
  biexpSkip: number,
  w: WarmBiexp | undefined,
  validWindowFallback: boolean,
): void {
  const biexpJs = indeca_fit_biexponential(
    hFreeArr,
    fs,
    refine,
    biexpSkip,
    w?.tauRise ?? 0,
    w?.tauDecay ?? 0,
    w?.tauRiseFast ?? 0,
    w?.tauDecayFast ?? 0,
    w?.beta ?? 0,
    w?.betaFast ?? 0,
    w?.residual ?? 0,
    w != null,
  ) as {
    tau_rise: number;
    tau_decay: number;
    beta: number;
    residual: number;
    tau_rise_fast: number;
    tau_decay_fast: number;
    beta_fast: number;
    fit_mode: string;
  };

  post(
    {
      type: 'kernel-complete',
      jobId,
      result: {
        hFree: hFreeArr,
        tauRise: biexpJs.tau_rise,
        tauDecay: biexpJs.tau_decay,
        beta: biexpJs.beta,
        residual: biexpJs.residual,
        tauRiseFast: biexpJs.tau_rise_fast,
        tauDecayFast: biexpJs.tau_decay_fast,
        betaFast: biexpJs.beta_fast,
        fitMode: biexpJs.fit_mode as FitMode,
        validWindowFallback,
      },
    },
    [hFreeArr.buffer],
  );
}

function handleNormalJob(req: Extract<CaDeconWorkerInbound, { type: 'normal-job' }>): void {
  try {
    const n = indeca_kernel_normal_valid(
      req.tracesFlat,
      req.spikesFlat,
      req.traceLengths,
      req.alphas,
      req.baselines,
      req.kernelLength,
      req.validTauD,
      req.fs,
    ) as { gram: number[]; rhs: number[]; valid_rows: number };
    const gram = new Float64Array(n.gram);
    const rhs = new Float64Array(n.rhs);
    post(
      {
        type: 'normal-complete',
        jobId: req.jobId,
        result: { gram, rhs, validRows: n.valid_rows },
      },
      [gram.buffer, rhs.buffer],
    );
  } catch (err) {
    post({ type: 'error', jobId: req.jobId, message: String(err) });
  }
}

function handleNormalFitJob(req: Extract<CaDeconWorkerInbound, { type: 'normal-fit-job' }>): void {
  try {
    const hFree = indeca_estimate_kernel_normal(
      req.gram,
      req.rhs,
      req.kernelLength,
      req.maxIters,
      req.tol,
      EMPTY_F32,
      req.smoothLambda,
    );
    postKernelFit(
      req.jobId,
      new Float32Array(hFree),
      req.fs,
      req.refine,
      req.biexpSkip,
      undefined,
      false,
    );
  } catch (err) {
    post({ type: 'error', jobId: req.jobId, message: String(err) });
  }
}

function handleSeedTraceJob(req: Extract<CaDeconWorkerInbound, { type: 'seed-trace-job' }>): void {
  try {
    cancelled = false;

    const jsResult = seed_trace(req.trace, req.fs) as {
      s_counts: number[];
      alpha: number;
      baseline: number;
    };

    if (cancelled) {
      post({ type: 'cancelled', jobId: req.jobId });
      return;
    }

    const sCounts = new Float32Array(jsResult.s_counts);
    post(
      {
        type: 'seed-trace-complete',
        jobId: req.jobId,
        result: { sCounts, alpha: jsResult.alpha, baseline: jsResult.baseline },
      },
      [sCounts.buffer],
    );
  } catch (err) {
    post({ type: 'error', jobId: req.jobId, message: String(err) });
  }
}

/** Overview pass: one model-free `overview_cell` call per cell of the chunk. */
function handleOverviewJob(req: Extract<CaDeconWorkerInbound, { type: 'overview-job' }>): void {
  try {
    const cells = [];
    for (let c = 0; c < req.nCells; c++) {
      const trace = req.tracesFlat.subarray(c * req.nTimepoints, (c + 1) * req.nTimepoints);
      const json = overview_cell(
        trace,
        req.fs,
        req.minSeparationSamples,
        req.isDff,
        req.baselineBins,
      ) as CellOverviewJson;
      cells.push(cellOverviewFromJson(json));
    }
    post({ type: 'overview-complete', jobId: req.jobId, cells });
  } catch (err) {
    post({ type: 'error', jobId: req.jobId, message: String(err) });
  }
}

// Each handler catches its own errors; the outer try/catch is a backstop so a
// job always gets a terminal message instead of leaving the pool waiting.
onmessage = (e: MessageEvent<CaDeconWorkerInbound>) => {
  const msg = e.data;
  try {
    switch (msg.type) {
      case 'cancel':
        cancelled = true;
        break;
      case 'trace-job':
        handleTraceJob(msg);
        break;
      case 'segments-job':
        handleSegmentsJob(msg);
        break;
      case 'kernel-job':
        handleKernelJob(msg);
        break;
      case 'normal-job':
        handleNormalJob(msg);
        break;
      case 'normal-fit-job':
        handleNormalFitJob(msg);
        break;
      case 'seed-trace-job':
        handleSeedTraceJob(msg);
        break;
      case 'overview-job':
        handleOverviewJob(msg);
        break;
    }
  } catch (err) {
    if (msg.type !== 'cancel') post({ type: 'error', jobId: msg.jobId, message: String(err) });
  }
};

// Initialize WASM on startup
initWasm()
  .then(() => {
    post({ type: 'ready' });
  })
  .catch((err) => {
    console.error('CaDecon WASM initialization failed:', err);
    // Pool-level protocol message (WorkerInitErrorMessage in @calab/compute):
    // lets the pool fail this worker's jobs instead of queueing them forever.
    workerScope.postMessage({ type: 'init-error', message: String(err) });
  });
