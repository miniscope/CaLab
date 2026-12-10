// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import { TraceLibrary, TraceLibraryBuilder } from '../lib/cala-wasm.ts';
import { FastLoop } from '../lib/fast-loop.ts';
import { FovProjector, type FovProjections } from '../lib/fov-projection.ts';
import type { FrameReader, PipelineStepResult } from '../lib/pipeline-types.ts';
import {
  BackStage,
  FrontStage,
  MotionStage,
  type FrontReplay,
  type ReplayInput,
  restoreFrontReplay,
  SolveStage,
  type StageJob,
} from '../lib/pipeline-stages.ts';
import { RunRecord } from '../lib/run-record.ts';
import { StagePool } from '../lib/stage-pool.ts';
import { traceBackend } from '../lib/trace-backend.ts';
import { blobMovie } from './blob-movie.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

const W = 64;
const H = 48;
const FRAMES = 70;
const OPTIONS = { calibrationFrames: 20, motionWarmupFrames: 20, batchSize: 8, previewMaxSide: 32 };

/**
 * A seeded blob movie with a jump in field of view at frame 4 and a global flicker. The jump falls
 * in the first batch, so Discover's keep region shrinks there, before any cell's trace is solved.
 */
function makeMovie(frames: number): FrameReader {
  return blobMovie({
    width: W,
    height: H,
    frames,
    seed: 11,
    blobs: 40,
    frame: (f, blobs) => {
      const sy = f < 4 ? 0 : 2;
      const sx = f < 4 ? 0 : -3;
      const gain = 1 + 0.04 * Math.sin((2 * Math.PI * f) / 5);
      // Blobs flash on and off so the traces are not constant.
      const on = (k: number) => (Math.floor(f / 9) + k) % 3 === 0;
      return (y, x) => {
        let v = 110;
        blobs.forEach((b, k) => {
          const d2 = (y - sy - b.y) ** 2 + (x - sx - b.x) ** 2;
          if (d2 < 40) v += (on(k) ? 1.6 : 0.6) * b.a * Math.exp(-d2 / 6);
        });
        return gain * (v + ((f * 31 + y * 7 + x * 13) % 5));
      };
    },
  });
}

/** A library of Gaussian footprints at the given centres (row, column). */
function makeLibrary(centres: [number, number][]): { bytes: Uint8Array; version: number } {
  const b = new TraceLibraryBuilder(W, H);
  const R = 6;
  centres.forEach(([cy, cx], i) => {
    const size = 2 * R + 1;
    const v = new Float32Array(size * size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) v[y * size + x] = Math.exp(-((y - R) ** 2 + (x - R) ** 2) / 9);
    b.addFootprint(i + 1, cy - R, cx - R, size, size, v);
  });
  const lib = b.buildUnfiltered();
  const out = { bytes: lib.toBytes(), version: Number(lib.version) };
  lib.free();
  return out;
}

type Batch = Extract<PipelineStepResult, { kind: 'batch' }>;

/** Run the three stages in-process (CPU motion) and return every batch result. */
async function run(
  options: {
    library: Uint8Array;
    /** Replace the library by this one when batch `at` starts (a slow-loop publish). */
    swap?: { at: number; bytes: Uint8Array; version: number };
    replay?: ReplayInput;
    /** Also return the signed traces (as Extract does). */
    signed?: boolean;
    fused?: boolean;
    qc?: boolean;
    /** No fast loop: Stage C runs the back half alone. */
    noFast?: boolean;
    /** Extract's split: Stage C runs the back half alone and a `SolveStage` solves its batches. */
    split?: boolean;
    /**
     * Extract with a front helper on a reader of its own, answering after a varying delay so its
     * batches finish out of turn; stage A runs up to 3 steps ahead. `batches` counts its batches.
     */
    helper?: { batches: number };
    /** Collects every batch's frames after the back half (copies). */
    outputs?: Float32Array[];
    /**
     * `stage` goes to Stage C as its projector; `reference` is fed each batch the plain way
     * (`addRegistered` before Stage C, `addOutput` after), from copies of the frames. `got`:
     * `stage`'s images, taken before Stage C frees it.
     */
    images?: { stage: FovProjector; reference: FovProjector; got?: FovProjections };
  },
  onBatch?: (b: Batch) => void,
): Promise<Batch[]> {
  const len = OPTIONS.batchSize * W * H;
  const frontPool = new StagePool(options.helper ? 4 : 3, len);
  const outPool = new StagePool(3, len);
  const a = new FrontStage(makeMovie(FRAMES), OPTIONS, () => frontPool.acquire(), options.replay);
  const helped = options.helper;
  let helperPre = null as { free(): void } | null;
  if (helped) {
    const reader = makeMovie(FRAMES);
    let front: FrontReplay | null = null;
    a.frontHelper = {
      init(init) {
        // As the helper worker gets it: a structured clone.
        ({ replay: front, pre: helperPre } = restoreFrontReplay(reader, structuredClone(init)));
      },
      async run(start, count, out) {
        await new Promise((r) => setTimeout(r, (start * 7) % 3));
        const r = await front!.run(start, count, out);
        helped.batches++;
        return { ...r, front: out, busyMs: 1 };
      },
    };
  }
  const ahead: Promise<StageJob>[] = [];
  let ended = false;
  const nextJob = async (): Promise<StageJob | null> => {
    if (!helped) return a.next();
    while (!ended && ahead.length < 3) {
      const s = await a.nextStaged();
      if (s) ahead.push(s.finish);
      else ended = true;
    }
    return ahead.shift() ?? null;
  };
  const b = new MotionStage(a.setup, () => outPool.acquire());
  // Extract solves under Discover's final keep region, from frame 0, with a library within it
  // (as the slow loop's last publish is).
  const keep = options.replay?.keep?.mask;
  const library = keep
    ? croppedTo(options.library, keep, options.replay!.keep!.updates)
    : options.library;
  const fast = new FastLoop(
    {
      ...a.fastSetup,
      session: 1,
      discover: false,
      qc: options.qc ?? false,
      noiseEvery: 16,
      qcEveryS: 0.4,
      initialLibrary: library,
      signed: options.signed ?? false,
      ...(keep ? { keep } : {}),
    },
    null,
    options.fused === false ? { ...traceBackend, backAndTrace: undefined } : traceBackend,
  );
  if (options.noFast) fast.dispose();
  const solve = options.split ? new SolveStage(fast) : null;
  const c = new BackStage(
    a.setup,
    options.noFast || options.split ? null : fast,
    options.images?.stage ?? null,
    0,
    keep ?? null,
  );
  const batches: Batch[] = [];
  let n = 0;
  for (;;) {
    const job: StageJob | null = await nextJob();
    if (!job) break;
    const done = await b.handle(job);
    if (done.front) frontPool.release(done.front);
    if (options.swap && job.step.phase === 'process' && n === options.swap.at)
      fast.handleSlow({
        type: 'library',
        session: 1,
        version: options.swap.version,
        bytes: options.swap.bytes,
      });
    const process = options.images && done.step.phase === 'process';
    const registered = process ? done.corrected!.slice(0, done.step.count * W * H) : null;
    let r = c.handle(done);
    if (solve) r = solve.handle(r, done.corrected);
    if (options.outputs && r.kind === 'batch')
      options.outputs.push(done.corrected!.slice(0, r.count * W * H));
    if (process) {
      const { start, count } = done.step;
      options.images!.reference.addRegistered(registered!, start, count);
      options.images!.reference.addOutput(done.corrected!.slice(0, count * W * H), start, count);
    }
    if (done.corrected) outPool.release(done.corrected);
    if (r.kind === 'batch') {
      n++;
      batches.push(r);
      onBatch?.(r);
    }
  }
  if (options.images) options.images.got = options.images.stage.result();
  helperPre?.free();
  a.dispose();
  b.dispose();
  c.dispose();
  solve?.dispose();
  return batches;
}

/** The values of whole frames `frames` at the pixels of `keep` (1 = kept), frame after frame. */
function insideKeep(frames: Float32Array, keep: Uint8Array): number[] {
  return Array.from(frames).filter((_, p) => keep[p % keep.length] !== 0);
}

/** `bytes`' library cropped to keep region `keep` of version `version`, as bytes. */
function croppedTo(bytes: Uint8Array, keep: Uint8Array, version: number): Uint8Array {
  const lib = TraceLibrary.fromBytes(bytes);
  const c = lib.cropped(keep, version);
  try {
    return c.toBytes();
  } finally {
    lib.free();
    c.free();
  }
}

function recordOf(batches: Batch[]): RunRecord {
  const rec = new RunRecord(3);
  for (const b of batches) {
    if (b.keep) rec.noteKeep(b.keep);
    rec.push(b.start, b.dy, b.dx, b.flags, b.flickerOffset, b.flickerGain);
  }
  return rec;
}

function replayOf(rec: RunRecord, frames: number): ReplayInput {
  return { frameCount: frames, ...rec.snapshot() };
}

describe('pass 2', () => {
  let libA: ReturnType<typeof makeLibrary>;
  beforeAll(() => {
    libA = makeLibrary([
      [20, 20],
      [24, 40],
      [34, 30],
    ]);
  });

  it.each([false, true])('fused Stage C matches separate calls (QC=%s)', async (qc) => {
    const separate = await run({ library: libA.bytes, signed: true, qc, fused: false });
    const fused = await run({ library: libA.bytes, signed: true, qc });
    expect(fused.length).toBe(separate.length);
    for (let i = 0; i < fused.length; i++) {
      expect(fused[i].previews).toEqual(separate[i].previews);
      expect(fused[i].cells?.traces).toEqual(separate[i].cells?.traces);
      expect(fused[i].cells?.signed).toEqual(separate[i].cells?.signed);
      const a = fused[i].cells?.qc;
      const b = separate[i].cells?.qc;
      expect(!!a).toBe(!!b);
      if (a && b) {
        const { buildMs: _a, ...qa } = a;
        const { buildMs: _b, ...qb } = b;
        expect(qa).toEqual(qb);
      }
    }
  });

  it.each([
    ['fused', { qc: false }],
    ['fused with QC', { qc: true }],
    ['separate calls', { fused: false }],
    ['no fast loop', { noFast: true }],
  ] as const)(
    'Stage C folds the FOV images bit for bit as the plain projector does (%s)',
    async (_, how) => {
      const bits = (a: Float32Array) => Array.from(new Uint32Array(a.buffer.slice(0)));
      const plain = await run({ library: libA.bytes, signed: true, ...how });
      const images: Parameters<typeof run>[0]['images'] = {
        stage: new FovProjector(W, H),
        reference: new FovProjector(W, H),
      };
      const folded = await run({ library: libA.bytes, signed: true, ...how, images });
      const got = images!.got!;
      const want = images!.reference.result();
      images!.reference.free();
      expect(got.spans.map((s) => [s.start, s.frames])).toEqual([[0, FRAMES]]);
      expect(want.spans.map((s) => [s.start, s.frames])).toEqual([[0, FRAMES]]);
      expect(bits(got.spans[0].mean)).toEqual(bits(want.spans[0].mean));
      expect(bits(got.spans[0].max)).toEqual(bits(want.spans[0].max));
      // Not a trivial comparison: the images hold data, and the max is not the mean.
      expect(got.spans[0].mean.some((v) => Number.isFinite(v) && v !== 0)).toBe(true);
      expect(bits(got.spans[0].max)).not.toEqual(bits(got.spans[0].mean));
      // Folding the images changes nothing else.
      expect(folded.length).toBe(plain.length);
      for (let i = 0; i < folded.length; i++) {
        expect(folded[i].previews).toEqual(plain[i].previews);
        expect(folded[i].cells?.traces).toEqual(plain[i].cells?.traces);
        expect(folded[i].cells?.signed).toEqual(plain[i].cells?.signed);
      }
    },
  );

  it('folds the FOV images exactly once when the first library arrives mid-run', async () => {
    const bits = (a: Float32Array) => Array.from(new Uint32Array(a.buffer.slice(0)));
    const empty = makeLibrary([]);
    const images: Parameters<typeof run>[0]['images'] = {
      stage: new FovProjector(W, H),
      reference: new FovProjector(W, H),
    };
    const batches = await run({
      library: empty.bytes,
      swap: { at: 2, bytes: libA.bytes, version: empty.version + 1 },
      images,
    });
    // Separate calls before the library, the fused call after it.
    expect(batches[1].cells!.ids.length).toBe(0);
    expect(batches[2].cells!.ids.length).toBe(3);
    const got = images!.got!.spans;
    const want = images!.reference.result().spans;
    images!.reference.free();
    expect(got[0].frames).toBe(FRAMES);
    expect(bits(got[0].mean)).toEqual(bits(want[0].mean));
    expect(bits(got[0].max)).toEqual(bits(want[0].max));
  });

  it('reproduces pass 1 bit for bit with the same library', async () => {
    const pass1 = await run({ library: libA.bytes });
    expect(pass1.length).toBe(Math.ceil(FRAMES / 8));
    const rec = recordOf(pass1);
    expect(rec.frames).toBe(FRAMES);
    expect(rec.complete).toBe(true);

    // The motion and flicker the replay is fed are not trivial.
    expect(Math.max(...pass1.flatMap((b) => [...b.dx].map(Math.abs)))).toBeGreaterThan(1);
    expect(Math.max(...pass1.flatMap((b) => [...b.flickerGain].map(Math.abs)))).toBeGreaterThan(0);

    // Pass 2 over the first 56 frames only (a pass 1 that was finished early).
    const N = 56;
    const outputs1: Float32Array[] = [];
    const outputs2: Float32Array[] = [];
    await run({ library: libA.bytes, outputs: outputs1 });
    const pass2 = await run({ library: libA.bytes, replay: replayOf(rec, N), outputs: outputs2 });
    // The jump in the first batch shrinks keep there; sub-pixel shifts shrink it once more later.
    const keep = rec.keep!;
    expect(keep.updates).toBeGreaterThan(0);
    expect(keep.areaPx).toBeLessThan(keep.fovPx);
    expect(pass2.length).toBe(N / 8);
    let compared = 0;
    for (let i = 0; i < pass2.length; i++) {
      const o = pass1[i];
      const s = pass2[i];
      expect(s.start).toBe(o.start);
      expect(s.count).toBe(o.count);
      for (const k of ['dy', 'dx', 'flags', 'flickerOffset', 'flickerGain'] as const)
        expect(s[k], `${k} of batch ${i}`).toEqual(o[k]);
      expect(s.cells?.ids).toEqual(o.cells?.ids);
      expect(s.cells?.traces, `traces of batch ${i}`).toEqual(o.cells?.traces);
      // Extract runs under Discover's final keep from frame 0: the same values inside it, 0
      // outside it (Discover had a larger keep before its last change).
      expect(
        insideKeep(outputs2[i], keep.mask),
        `frames after the back half of batch ${i}, inside keep`,
      ).toEqual(insideKeep(outputs1[i], keep.mask));
      expect(outputs2[i].every((v, p) => keep.mask[p % keep.mask.length] !== 0 || v === 0)).toBe(
        true,
      );
      // Extract shows no frames: it makes no previews.
      expect(s.previews).toBeUndefined();
      compared += s.count;
    }
    expect(compared).toBe(N);
    // Not a trivial comparison: the cells have signal.
    const tr = pass2[pass2.length - 1].cells!.traces;
    expect(Math.max(...tr)).toBeGreaterThan(0);
  });

  it('matches pass 1 after a library swap, once the solver has converged', async () => {
    const libB = makeLibrary([
      [20, 20],
      [24, 40],
      [34, 30],
      [12, 50],
    ]);
    expect(libB.version).toBeGreaterThan(libA.version);
    const SWAP = 3;
    const pass1 = await run({ library: libA.bytes, swap: { at: SWAP, ...libB } });
    expect(pass1[SWAP - 1].cells!.ids.length).toBe(3);
    expect(pass1[SWAP].cells!.ids.length).toBe(4);
    const pass2 = await run({ library: libB.bytes, replay: replayOf(recordOf(pass1), FRAMES) });
    expect(pass2.length).toBe(pass1.length);

    // Frames solved by the same (final) library in both passes.
    let worst = 0;
    let scale = 0;
    let frames = 0;
    for (let i = SWAP; i < pass1.length; i++) {
      const a = pass1[i].cells!.traces;
      const b = pass2[i].cells!.traces;
      expect(b.length).toBe(a.length);
      for (let k = 0; k < a.length; k++) {
        worst = Math.max(worst, Math.abs(a[k] - b[k]));
        scale = Math.max(scale, Math.abs(b[k]));
      }
      frames += pass1[i].count;
    }
    expect(frames).toBe(FRAMES - SWAP * 8);
    // Warm-start differences only: a small fraction of the trace scale.
    expect(worst / scale).toBeLessThan(0.02);
    console.info(
      `pass 1 vs pass 2 after a swap: max |diff| ${worst.toExponential(2)} of scale ${scale.toFixed(2)} over ${frames} frames`,
    );
  });

  it('returns signed traces with Extract, leaving the traces bit for bit the same', async () => {
    const plain = await run({ library: libA.bytes });
    const withSigned = await run({ library: libA.bytes, signed: true });
    expect(withSigned.length).toBe(plain.length);
    let clipped = 0;
    let negative = 0;
    let worstActive = 0;
    for (let i = 0; i < plain.length; i++) {
      const a = plain[i].cells!;
      const b = withSigned[i].cells!;
      expect(a.signed).toBeUndefined();
      expect(b.traces, `traces of batch ${i}`).toEqual(a.traces);
      const s = b.signed!;
      expect(s.length).toBe(b.traces.length);
      for (let k = 0; k < s.length; k++) {
        if (b.traces[k] === 0) {
          clipped++;
          if (s[k] < 0) negative++;
        } else {
          worstActive = Math.max(worstActive, Math.abs(s[k] - b.traces[k]) / b.traces[k]);
        }
      }
    }
    // The clipped samples come back as (mostly) negative values; active ones barely move.
    expect(clipped).toBeGreaterThan(0);
    expect(negative / clipped).toBeGreaterThan(0.7);
    expect(worstActive).toBeLessThan(0.1);
  });

  it('solves Extract apart from Stage C bit for bit as the fused Stage C does', async () => {
    const bits = (a: Float32Array) => Array.from(new Uint32Array(a.buffer.slice(0)));
    const replay = replayOf(recordOf(await run({ library: libA.bytes })), FRAMES);
    const imagesOf = () => ({ stage: new FovProjector(W, H), reference: new FovProjector(W, H) });
    const fusedImages: Parameters<typeof run>[0]['images'] = imagesOf();
    const splitImages: Parameters<typeof run>[0]['images'] = imagesOf();
    const fused = await run({ library: libA.bytes, signed: true, replay, images: fusedImages });
    const split = await run({
      library: libA.bytes,
      signed: true,
      replay,
      images: splitImages,
      split: true,
    });
    fusedImages!.reference.free();
    splitImages!.reference.free();
    expect(split.length).toBe(fused.length);
    for (let i = 0; i < split.length; i++) {
      const f = fused[i].cells!;
      const s = split[i].cells!;
      expect(s.ids).toEqual(f.ids);
      expect(bits(s.traces), `traces of batch ${i}`).toEqual(bits(f.traces));
      expect(bits(s.signed!), `signed traces of batch ${i}`).toEqual(bits(f.signed!));
      // The solve's busy time is the fourth stage's.
      expect(fused[i].stageBusyMs).toHaveLength(3);
      expect(split[i].stageBusyMs).toHaveLength(4);
    }
    const a = fusedImages!.got!.spans[0];
    const b = splitImages!.got!.spans[0];
    expect(bits(b.mean)).toEqual(bits(a.mean));
    expect(bits(b.max)).toEqual(bits(a.max));
    // Not a trivial comparison: the cells have signal.
    expect(Math.max(...split[split.length - 1].cells!.traces)).toBeGreaterThan(0);
  });

  it('runs Extract with a front helper bit for bit as stage A alone, with and without a flat field', async () => {
    const bits = (a: Float32Array) => Array.from(new Uint32Array(a.buffer.slice(0)));
    const rec = replayOf(recordOf(await run({ library: libA.bytes })), FRAMES);
    const gain = new Float32Array(W * H).map((_, i) => 1 + 0.05 * Math.sin(i / 17));
    const flatField = {
      gain,
      offset: new Float32Array(W * H).fill(0.5),
      dark: 3,
      binsUsed: 1,
      framesUsed: 1,
      gainSd: 0.03,
    };
    const traces: number[][] = [];
    for (const replay of [rec, { ...rec, flatField }]) {
      const one = await run({ library: libA.bytes, signed: true, replay, split: true });
      traces.push(bits(one[one.length - 1].cells!.traces));
      const helper = { batches: 0 };
      const two = await run({ library: libA.bytes, signed: true, replay, split: true, helper });
      expect(helper.batches).toBe(Math.floor(one.length / 2));
      expect(two.length).toBe(one.length);
      for (let i = 0; i < two.length; i++) {
        expect(two[i].start).toBe(one[i].start);
        expect(two[i].cells!.ids).toEqual(one[i].cells!.ids);
        expect(bits(two[i].cells!.traces), `traces of batch ${i}`).toEqual(
          bits(one[i].cells!.traces),
        );
        expect(bits(two[i].cells!.signed!), `signed traces of batch ${i}`).toEqual(
          bits(one[i].cells!.signed!),
        );
        expect(bits(two[i].flickerGain)).toEqual(bits(one[i].flickerGain));
        // The helper's busy time is the fifth stage's, after the solve worker's.
        expect(two[i].stageBusyMs).toHaveLength(5);
        expect(two[i].stageBusyMs![4] > 0).toBe(i % 2 === 1);
      }
    }
    // The flat field was applied (by both workers).
    expect(traces[1]).not.toEqual(traces[0]);
  });

  it('refuses a replay longer than the recording or a short record', () => {
    const rec = recordOf([]);
    const frontPool = new StagePool(1, 8);
    expect(
      () =>
        new FrontStage(
          makeMovie(FRAMES),
          OPTIONS,
          () => frontPool.acquire(),
          replayOf(rec, FRAMES + 1),
        ),
    ).toThrow(/The replay \(Extract\) covers/);
    expect(
      () =>
        new FrontStage(makeMovie(FRAMES), OPTIONS, () => frontPool.acquire(), replayOf(rec, 10)),
    ).toThrow(/fewer values/);
  });
});
