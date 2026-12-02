/**
 * Where motion correction runs when cala may choose (no `?gpu=` in the URL;
 * Firefox only, `frame-client.ts`). WebGPU is not always the faster one: in
 * Firefox its readbacks make the GPU path slower than the CPU's (12.8 against
 * 10.3 ms a frame on an M1 Max), while in Chrome the GPU is twice as fast (4.8
 * against 9.2 ms). So a Discover run starts on the GPU, times a few batches
 * there and a few on the CPU, and keeps the faster for the rest of the run and
 * for later runs of frames the same size
 * (results/2026-12-02-firefox-stage-messages.md).
 */

/** The motion worker's choice, shared by its successive stages. */
export interface MotionChoice {
  /** Decided for frames of `px` pixels (null: not yet). */
  decided: 'gpu' | 'cpu' | null;
  px: number;
  /** Batches of the trial (tests shorten it). */
  trial?: TrialPlan;
}

/** A trial: `skip` GPU batches untimed (shaders, warm caches), then `batches` timed on each side. */
export interface TrialPlan {
  skip: number;
  batches: number;
}

export const MOTION_TRIAL: TrialPlan = { skip: 4, batches: 6 };

/** The CPU only when clearly faster: the GPU path keeps the motion worker's thread freer. */
export const CPU_MARGIN = 0.9;

const median = (a: readonly number[]): number => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The faster side from per-frame milliseconds of each (the GPU when either is empty). */
export function pickMotion(gpuMs: readonly number[], cpuMs: readonly number[]): 'gpu' | 'cpu' {
  if (gpuMs.length === 0 || cpuMs.length === 0) return 'gpu';
  return median(cpuMs) < CPU_MARGIN * median(gpuMs) ? 'cpu' : 'gpu';
}

/** One Discover run's trial: which side each process batch runs on, and their times. */
export class MotionTrial {
  private n = 0;
  readonly gpuMs: number[] = [];
  readonly cpuMs: number[] = [];

  constructor(private readonly plan: TrialPlan = MOTION_TRIAL) {}

  /** The next batch: where it runs, and whether its time counts. Null: the trial is over. */
  next(): { on: 'gpu' | 'cpu'; timed: boolean } | null {
    const { skip, batches } = this.plan;
    const i = this.n++;
    if (i < skip) return { on: 'gpu', timed: false };
    if (i < skip + batches) return { on: 'gpu', timed: true };
    if (i < skip + 2 * batches) return { on: 'cpu', timed: true };
    return null;
  }

  record(on: 'gpu' | 'cpu', msPerFrame: number): void {
    if (Number.isFinite(msPerFrame)) (on === 'gpu' ? this.gpuMs : this.cpuMs).push(msPerFrame);
  }

  pick(): 'gpu' | 'cpu' {
    return pickMotion(this.gpuMs, this.cpuMs);
  }
}
