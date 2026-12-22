import {
  createWorkerPool,
  type BaseJob,
  type MessageRouter,
  type WorkerPool,
} from '@calab/compute';
import type {
  CaDeconWorkerOutbound,
  TraceResult,
  SegmentsResult,
  KernelResult,
  KernelNormal,
  SeedTraceResult,
  WarmBiexp,
} from '../workers/cadecon-types.ts';
import type { OverviewJob } from '@calab/ui/dataset';

// --- Pool Job Types ---

interface TraceJobFields {
  kind: 'trace';
  trace: Float32Array;
  tauRise: number;
  tauDecay: number;
  fs: number;
  maxFiringRate: number;
  maxIters: number;
  tol: number;
  hpEnabled: boolean;
  lpEnabled: boolean;
  lambda: number;
  warmCounts?: Float32Array;
  onComplete(result: TraceResult): void;
}

/** One cell over several segments with one spike size; the fields are
 *  those of the `segments-job` message. */
interface SegmentsJobFields {
  kind: 'segments';
  trace: Float32Array;
  lengths: Uint32Array;
  fs: Float64Array;
  gains: Float64Array;
  tauRise: number;
  tauDecay: number;
  maxFiringRate: number;
  maxIters: number;
  tol: number;
  hpEnabled: boolean;
  lpEnabled: boolean;
  lambda: number;
  onComplete(result: SegmentsResult): void;
}

interface KernelJobFields {
  kind: 'kernel';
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
  smoothLambda: number;
  biexpSkip: number;
  warmKernel?: Float32Array;
  warmBiexp?: WarmBiexp;
  validTauD?: number;
  onComplete(result: KernelResult): void;
}

/** The normal equations of a set of traces; fields as in the `normal-job` message. The arrays
 *  must own their whole buffers: they are transferred to the worker. */
interface NormalJobFields {
  kind: 'normal';
  tracesFlat: Float32Array;
  spikesFlat: Float32Array;
  traceLengths: Uint32Array;
  alphas: Float64Array;
  baselines: Float64Array;
  kernelLength: number;
  fs: number;
  validTauD: number;
  onComplete(result: KernelNormal): void;
}

/** Kernel estimation and fit from summed normal equations; fields as in `normal-fit-job`. */
interface NormalFitJobFields {
  kind: 'normal-fit';
  gram: Float64Array;
  rhs: Float64Array;
  kernelLength: number;
  fs: number;
  maxIters: number;
  tol: number;
  refine: boolean;
  smoothLambda: number;
  biexpSkip: number;
  onComplete(result: KernelResult): void;
}

interface SeedTraceJobFields {
  kind: 'seed-trace';
  trace: Float32Array;
  fs: number;
  onComplete(result: SeedTraceResult): void;
}

type OverviewJobFields = Omit<OverviewJob, keyof BaseJob> & { kind: 'overview' };

export type CaDeconPoolJob = BaseJob &
  (
    | TraceJobFields
    | SegmentsJobFields
    | KernelJobFields
    | NormalJobFields
    | NormalFitJobFields
    | SeedTraceJobFields
    | OverviewJobFields
  );

// --- Message Router ---

const caDeconRouter: MessageRouter<CaDeconPoolJob, CaDeconWorkerOutbound> = {
  isReady(msg) {
    return msg.type === 'ready';
  },

  getJobId(msg) {
    if ('jobId' in msg) return msg.jobId;
    return undefined;
  },

  routeMessage(job, msg, finish) {
    switch (msg.type) {
      case 'trace-complete':
        finish();
        if (job.kind === 'trace') job.onComplete(msg.result);
        break;
      case 'segments-complete':
        finish();
        if (job.kind === 'segments') job.onComplete(msg.result);
        break;
      case 'kernel-complete':
        finish();
        if (job.kind === 'kernel' || job.kind === 'normal-fit') job.onComplete(msg.result);
        break;
      case 'normal-complete':
        finish();
        if (job.kind === 'normal') job.onComplete(msg.result);
        break;
      case 'seed-trace-complete':
        finish();
        if (job.kind === 'seed-trace') job.onComplete(msg.result);
        break;
      case 'overview-complete':
        finish();
        if (job.kind === 'overview') job.onComplete(msg.cells);
        break;
      case 'cancelled':
        finish();
        job.onCancelled();
        break;
      case 'error':
        finish();
        job.onError(msg.message);
        break;
    }
  },

  buildDispatch(job) {
    if (job.kind === 'overview') {
      return [
        {
          type: 'overview-job',
          jobId: job.jobId,
          tracesFlat: job.tracesFlat,
          nCells: job.nCells,
          nTimepoints: job.nTimepoints,
          fs: job.fs,
          minSeparationSamples: job.minSeparationSamples,
          isDff: job.isDff,
          baselineBins: job.baselineBins,
        },
        [job.tracesFlat.buffer],
      ];
    }
    if (job.kind === 'segments') {
      // The arrays may be views of shared buffers: copy to detach.
      const trace = new Float32Array(job.trace);
      const lengths = new Uint32Array(job.lengths);
      const fs = new Float64Array(job.fs);
      const gains = new Float64Array(job.gains);
      return [
        {
          type: 'segments-job',
          jobId: job.jobId,
          trace,
          lengths,
          fs,
          gains,
          tauRise: job.tauRise,
          tauDecay: job.tauDecay,
          maxFiringRate: job.maxFiringRate,
          maxIters: job.maxIters,
          tol: job.tol,
          hpEnabled: job.hpEnabled,
          lpEnabled: job.lpEnabled,
          lambda: job.lambda,
        },
        [trace.buffer, lengths.buffer, fs.buffer, gains.buffer],
      ];
    }
    if (job.kind === 'normal') {
      // The arrays are built for this job alone (whole buffers): transferred without a copy.
      const { tracesFlat, spikesFlat, traceLengths, alphas, baselines } = job;
      return [
        {
          type: 'normal-job',
          jobId: job.jobId,
          tracesFlat,
          spikesFlat,
          traceLengths,
          alphas,
          baselines,
          kernelLength: job.kernelLength,
          fs: job.fs,
          validTauD: job.validTauD,
        },
        [
          tracesFlat.buffer as ArrayBuffer,
          spikesFlat.buffer as ArrayBuffer,
          traceLengths.buffer as ArrayBuffer,
          alphas.buffer as ArrayBuffer,
          baselines.buffer as ArrayBuffer,
        ],
      ];
    }
    if (job.kind === 'normal-fit') {
      // The caller may reuse its sums: copy to detach.
      const gram = new Float64Array(job.gram);
      const rhs = new Float64Array(job.rhs);
      return [
        {
          type: 'normal-fit-job',
          jobId: job.jobId,
          gram,
          rhs,
          kernelLength: job.kernelLength,
          fs: job.fs,
          maxIters: job.maxIters,
          tol: job.tol,
          refine: job.refine,
          smoothLambda: job.smoothLambda,
          biexpSkip: job.biexpSkip,
        },
        [gram.buffer, rhs.buffer],
      ];
    }
    if (job.kind === 'seed-trace') {
      return [
        { type: 'seed-trace-job', jobId: job.jobId, trace: job.trace, fs: job.fs },
        [job.trace.buffer],
      ];
    } else if (job.kind === 'trace') {
      // warmCounts may be a .subarray() sharing a parent buffer — must copy to detach
      const warmCopy = job.warmCounts ? new Float32Array(job.warmCounts) : undefined;
      const transfers: ArrayBuffer[] = [job.trace.buffer as ArrayBuffer];
      if (warmCopy) transfers.push(warmCopy.buffer);
      return [
        {
          type: 'trace-job',
          jobId: job.jobId,
          trace: job.trace,
          tauRise: job.tauRise,
          tauDecay: job.tauDecay,
          fs: job.fs,
          maxFiringRate: job.maxFiringRate,
          maxIters: job.maxIters,
          tol: job.tol,
          hpEnabled: job.hpEnabled,
          lpEnabled: job.lpEnabled,
          lambda: job.lambda,
          warmCounts: warmCopy,
        },
        transfers,
      ];
    } else {
      const tracesCopy = new Float32Array(job.tracesFlat);
      const spikesCopy = new Float32Array(job.spikesFlat);
      const lengthsCopy = new Uint32Array(job.traceLengths);
      const alphasCopy = new Float64Array(job.alphas);
      const baselinesCopy = new Float64Array(job.baselines);
      const warmCopy = job.warmKernel ? new Float32Array(job.warmKernel) : undefined;
      const transfers: ArrayBuffer[] = [
        tracesCopy.buffer,
        spikesCopy.buffer,
        lengthsCopy.buffer,
        alphasCopy.buffer,
        baselinesCopy.buffer,
      ];
      if (warmCopy) transfers.push(warmCopy.buffer);
      return [
        {
          type: 'kernel-job',
          jobId: job.jobId,
          tracesFlat: tracesCopy,
          spikesFlat: spikesCopy,
          traceLengths: lengthsCopy,
          alphas: alphasCopy,
          baselines: baselinesCopy,
          kernelLength: job.kernelLength,
          fs: job.fs,
          maxIters: job.maxIters,
          tol: job.tol,
          refine: job.refine,
          smoothLambda: job.smoothLambda,
          biexpSkip: job.biexpSkip,
          warmKernel: warmCopy,
          warmBiexp: job.warmBiexp,
          validTauD: job.validTauD,
        },
        transfers,
      ];
    }
  },
};

/** `onFatal` fires once if every worker dies (e.g. WASM failed to initialize). */
export function createCaDeconWorkerPool(
  poolSize?: number,
  options?: { onFatal?(message: string): void },
): WorkerPool<CaDeconPoolJob> {
  return createWorkerPool<CaDeconPoolJob, CaDeconWorkerOutbound>(
    () => new Worker(new URL('../workers/cadecon-worker.ts', import.meta.url), { type: 'module' }),
    caDeconRouter,
    poolSize,
    options,
  );
}
