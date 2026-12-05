// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FrameReader, MotionBackend } from '../lib/pipeline-types.ts';
import {
  FrontStage,
  MotionStage,
  type ReplayInput,
  type StageJob,
} from '../lib/pipeline-stages.ts';
import type { MotionChoice } from '../lib/motion-choice.ts';
import { StagePool } from '../lib/stage-pool.ts';
import { blobMovie } from './blob-movie.ts';
import { installFakeGpu, type FakeGpu } from './fake-gpu-motion.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// The GPU prefilter needs a large DoG sigma, which the corrector caps at a sixteenth of the side.
const W = 128;
const H = 128;
const FRAMES = 84;
const OPTIONS = { calibrationFrames: 20, motionWarmupFrames: 20, batchSize: 8, previewMaxSide: 32 };

/** A seeded blob movie that drifts by a pixel every 10 frames. */
function makeMovie(): FrameReader {
  return blobMovie({
    width: W,
    height: H,
    frames: FRAMES,
    seed: 5,
    blobs: 40,
    frame: (f, blobs) => {
      const s = Math.floor(f / 10) % 3;
      return (y, x) => {
        let v = 110;
        for (const b of blobs) {
          const d2 = (y - s - b.y) ** 2 + (x + s - b.x) ** 2;
          if (d2 < 40) v += b.a * Math.exp(-d2 / 6);
        }
        return v + ((f * 31 + y * 7 + x * 13) % 5);
      };
    },
  });
}

interface Done {
  start: number;
  backend: MotionBackend | undefined;
  corrected: Float32Array;
  dy: Float32Array;
  dx: Float32Array;
  flags: Uint32Array;
}

/**
 * Run stages A and B as the motion worker does: the `front` buffer goes back
 * (here: overwritten with NaN) as soon as `handleStaged` returns, before the
 * job's `finish`. Returns every process batch.
 */
async function runMotion(
  gpu: boolean | MotionChoice,
  replay?: ReplayInput,
  onBatch?: (n: number) => void,
  repeatable = false,
) {
  const len = OPTIONS.batchSize * W * H;
  const frontPool = new StagePool(3, len);
  const outPool = new StagePool(3, len);
  const a = new FrontStage(makeMovie(), OPTIONS, () => frontPool.acquire(), replay);
  const b = new MotionStage(
    repeatable ? { ...a.setup, repeatable: true } : a.setup,
    () => outPool.acquire(),
    gpu,
  );
  const batches: Done[] = [];
  try {
    for (;;) {
      const job: StageJob | null = await a.next();
      if (!job) break;
      const staged = await b.handleStaged(job);
      const front = job.front;
      front?.fill(NaN);
      const done = await staged.finish;
      if (front) frontPool.release(front);
      if (done.step.phase === 'process') {
        const n = done.step.count * W * H;
        batches.push({
          start: done.step.start,
          backend: done.motionBackend,
          corrected: done.corrected!.slice(0, n),
          dy: done.dy!.slice(),
          dx: done.dx!.slice(),
          flags: done.flags!.slice(),
        });
        onBatch?.(batches.length);
      }
      if (done.corrected) outPool.release(done.corrected);
    }
  } finally {
    a.dispose();
    b.dispose();
  }
  return batches;
}

/** The recorded shifts of a Discover run, as Extract replays them. */
function replayOf(batches: Done[]): ReplayInput {
  const n = batches.reduce((s, b) => s + b.dy.length, 0);
  const start = batches[0].start;
  const dy = new Float32Array(start + n);
  const dx = new Float32Array(start + n);
  const flags = new Uint8Array(start + n);
  for (const b of batches) {
    dy.set(b.dy, b.start);
    dx.set(b.dx, b.start);
    flags.set(b.flags, b.start);
  }
  return {
    frameCount: start + n,
    dy,
    dx,
    flags,
    flickerOffset: new Float32Array(start + n),
    flickerGain: new Float32Array(start + n).fill(1),
  };
}

const allFinite = (a: Float32Array) => a.every(Number.isFinite);
const anyNonZero = (a: Float32Array) => a.some((v) => v !== 0);

describe('GPU motion failover', () => {
  let cpu: Done[];
  beforeAll(async () => {
    cpu = await runMotion(false);
  });

  it('runs the fake device on the GPU path when nothing fails', async () => {
    installFakeGpu();
    const gpu = await runMotion(true);
    expect(gpu.length).toBe(cpu.length);
    expect(gpu.every((b) => b.backend === 'webgpu')).toBe(true);
  });

  it('an object the GPU refuses at setup gives the CPU path, not zero frames recorded as webgpu', async () => {
    const fake = installFakeGpu({ invalidBindGroup: true });
    const gpu = await runMotion(true);
    expect(gpu.length).toBe(cpu.length);
    for (let i = 0; i < gpu.length; i++) {
      expect(gpu[i].backend).toBe('wasm-failed');
      // The CPU path from the first batch on: the same frames as a CPU run.
      expect(gpu[i].corrected).toEqual(cpu[i].corrected);
    }
    expect(fake.uncaptured).toEqual([]);
  });

  it('a failed warp readback is redone on the CPU and the run goes on there', async () => {
    // Discover maps the prefilter readback, then the warp readback, of each batch: the 6th map is batch 3's warp.
    installFakeGpu({ mapError: (_, n) => (n === 6 ? new Error('device lost') : null) });
    const gpu = await runMotion(true);
    expect(gpu.length).toBe(cpu.length);
    expect(gpu.slice(0, 2).map((b) => b.backend)).toEqual(['webgpu', 'webgpu']);
    for (const b of gpu.slice(2)) {
      expect(b.backend).toBe('wasm-failed');
      expect(allFinite(b.corrected)).toBe(true);
      expect(anyNonZero(b.corrected)).toBe(true);
    }
  });

  it.each([false, true])(
    'a lost device moves the next batch to the CPU (readbacks resolve after the loss: %s)',
    async (lostMapsResolve) => {
      let fake: FakeGpu | null = null;
      fake = installFakeGpu({ lostMapsResolve });
      const gpu = await runMotion(true, undefined, (n) => {
        if (n === 2) fake!.lose('the GPU process crashed');
      });
      expect(gpu.length).toBe(cpu.length);
      expect(gpu.slice(0, 2).map((b) => b.backend)).toEqual(['webgpu', 'webgpu']);
      for (const b of gpu.slice(2)) {
        expect(b.backend).toBe('wasm-failed');
        expect(anyNonZero(b.corrected)).toBe(true);
      }
    },
  );

  it('a device lost during a warp readback that still resolves: the batch is redone on the CPU', async () => {
    // Discover's 6th map is batch 3's warp readback: the device is lost as it is mapped, and the map resolves.
    const fake = installFakeGpu({
      lostMapsResolve: true,
      mapError: (_, n) => {
        if (n === 6) fake.lose('the GPU process crashed');
        return null;
      },
    });
    const gpu = await runMotion(true);
    expect(gpu.length).toBe(cpu.length);
    expect(gpu.slice(0, 2).map((b) => b.backend)).toEqual(['webgpu', 'webgpu']);
    for (const b of gpu.slice(2)) {
      expect(b.backend).toBe('wasm-failed');
      expect(allFinite(b.corrected)).toBe(true);
      expect(anyNonZero(b.corrected)).toBe(true);
    }
  });

  it('Extract: a failed warp readback is redone on the CPU with the recorded shifts', async () => {
    const replay = replayOf(cpu);
    const ref = await runMotion(false, replay);
    // Extract maps only the warp readbacks.
    installFakeGpu({ mapError: (_, n) => (n === 3 ? new Error('device lost') : null) });
    const gpu = await runMotion(true, replay);
    expect(gpu.length).toBe(ref.length);
    expect(gpu.slice(0, 2).map((b) => b.backend)).toEqual(['webgpu', 'webgpu']);
    for (let i = 2; i < gpu.length; i++) {
      expect(gpu[i].backend).toBe('wasm-failed');
      // The redone batch and every later one: the CPU replay's frames exactly.
      expect(gpu[i].corrected).toEqual(ref[i].corrected);
    }
  });

  // One untimed GPU batch, two timed on each side, then the choice.
  const TRIAL = { skip: 1, batches: 2 };

  it('auto: a GPU slower than the CPU is timed, left, and the choice kept for the next run', async () => {
    installFakeGpu({ mapDelayMs: 25 });
    const decided: MotionChoice[] = [];
    const choice: MotionChoice = {
      decided: null,
      px: 0,
      trial: TRIAL,
      onDecide: (c) => decided.push({ ...c }),
    };
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const first = await runMotion(choice);
    expect(choice).toMatchObject({ decided: 'cpu', px: W * H });
    expect(decided).toHaveLength(1);
    expect(decided[0].gpuMs).toBeGreaterThan(decided[0].cpuMs!);
    // One untimed and two timed GPU batches, two timed CPU batches (still `webgpu`), then the CPU.
    const backends = first.map((b) => b.backend);
    expect(backends.slice(0, 5)).toEqual(Array(5).fill('webgpu'));
    expect(backends.length).toBeGreaterThan(5);
    expect(backends.slice(5).every((b) => b === 'wasm-faster')).toBe(true);
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/^Motion correction: the CPU/));
    for (const b of first) expect(allFinite(b.corrected)).toBe(true);
    // The next run starts on the CPU without a trial: a CPU run's frames.
    const next = await runMotion(choice);
    expect(next.every((b) => b.backend === 'wasm-faster')).toBe(true);
    for (let i = 0; i < next.length; i++) expect(next[i].corrected).toEqual(cpu[i].corrected);
  });

  it('auto: a decided GPU runs without a trial; another frame size decides again', async () => {
    installFakeGpu();
    const choice: MotionChoice = { decided: 'gpu', px: W * H, trial: TRIAL };
    const gpu = await runMotion(choice);
    expect(gpu.every((b) => b.backend === 'webgpu')).toBe(true);
    const other: MotionChoice = { decided: 'cpu', px: 1, trial: TRIAL };
    installFakeGpu({ mapDelayMs: 25 });
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const again = await runMotion(other);
    expect(other.px).toBe(W * H);
    expect(again[0].backend).toBe('webgpu');
    expect(other.decided).toBe('cpu');
  });

  it('auto: Extract does not time; with no choice yet it runs on the GPU', async () => {
    installFakeGpu();
    const choice: MotionChoice = { decided: null, px: 0, trial: TRIAL };
    const gpu = await runMotion(choice, replayOf(cpu));
    expect(gpu.every((b) => b.backend === 'webgpu')).toBe(true);
    expect(choice.decided).toBeNull();
  });

  it('auto: a repeatable run neither times nor follows an earlier CPU choice', async () => {
    installFakeGpu({ mapDelayMs: 25 });
    const choice: MotionChoice = { decided: 'cpu', px: W * H, trial: TRIAL };
    const gpu = await runMotion(choice, undefined, undefined, true);
    expect(gpu.every((b) => b.backend === 'webgpu')).toBe(true);
    const fresh: MotionChoice = { decided: null, px: 0, trial: TRIAL };
    const again = await runMotion(fresh, undefined, undefined, true);
    expect(again.every((b) => b.backend === 'webgpu')).toBe(true);
    expect(fresh.decided).toBeNull();
  });
});
