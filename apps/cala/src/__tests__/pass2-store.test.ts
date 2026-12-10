import { describe, expect, it } from 'vitest';
import type { CellStore } from '../lib/cell-store.ts';
import type { FlatFieldMap } from '../lib/flat-field.ts';
import type { PipelineClient } from '../lib/frame-client.ts';
import type { PipelineStepResult } from '../lib/pipeline-types.ts';
import type { PipelinePlan } from '../lib/pipeline-plan.ts';
import type { FactorInfo, FactorState } from '../lib/compress-store.ts';
import type { FactorExtractPort, FactorJob } from '../lib/factor-extract.ts';
import { EXTRACT_FILE_REASON } from '../lib/factor-run.ts';
import { createPass2Store } from '../lib/pass2-store.ts';
import type { FovProjections } from '../lib/fov-projection.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { RunRecord } from '../lib/run-record.ts';
import type { LibraryView } from '../workers/slow-types.ts';
import { stepBatch } from './step-fixtures.ts';
import { DEFAULT_PARAMS } from './params-fixtures.ts';

const PLAN: PipelinePlan = {
  frameCount: 100,
  batchSize: 4,
  calibrationFrames: 4,
  motionWarmupFrames: 4,
  previewMaxSide: 32,
  boundaries: [],
  sessionFix: true,
  params: DEFAULT_PARAMS,
};
const IDS = Uint32Array.of(3, 8);

function batch(start: number, count: number, ids = IDS, withSigned = true): PipelineStepResult {
  const traces = new Float32Array(count * ids.length);
  for (let f = 0; f < count; f++)
    for (let c = 0; c < ids.length; c++) traces[f * ids.length + c] = 10 * (start + f) + c;
  // Signed: the traces minus 1000 (made-up values; only where they land matters).
  const signed = withSigned ? traces.map((v) => v - 1000) : undefined;
  return stepBatch(start, count, {
    previews: {} as never,
    stageBusyMs: [1, 1, 1],
    cells: {
      version: 5,
      ids,
      traces,
      ...(signed ? { signed } : {}),
      swapMs: 0,
      solveMs: 0,
      forwardMs: 0,
      discovering: false,
      forwardedFrames: 0,
      droppedFrames: 0,
      forwardWaits: 0,
      forwardWaitMs: 0,
      slowFrame: 0,
      qcOn: false,
    },
  });
}

function setup(
  opts: {
    final?: boolean;
    frames?: number;
    status?: string;
    flatMap?: FlatFieldMap | null;
    noSigned?: boolean;
    discoverProjection?: FovProjections | null;
    /** A recording or Joint run on the factor route (`pipeline.factorFileRun()`). */
    factorFileRun?: boolean;
  } = {},
) {
  const rec = new RunRecord();
  const frames = opts.frames ?? 8;
  for (let t = 0; t < frames; t++) rec.push(t, [t], [-t], [0], [0.5], [0.01]);
  rec.noteSession(1, [0.25, 2, -3]);
  const started: { options: unknown; cells: unknown; replay: unknown }[] = [];
  const steps: PipelineStepResult[] = [
    batch(0, 4, IDS, !opts.noSigned),
    batch(4, 4, IDS, !opts.noSigned),
    { kind: 'done' },
  ];
  const client: PipelineClient = {
    async startPipeline(options, cells, replay) {
      started.push({ options, cells, replay });
      return PLAN;
    },
    async stepPipeline() {
      return steps.shift() ?? { kind: 'done' };
    },
    async stopPipeline() {},
  };
  const view = { version: 5, ids: IDS, centers: new Float32Array(4) } as unknown as LibraryView;
  const pipeline = {
    status: () => opts.status ?? 'done',
    record: () => rec,
    plan: () => PLAN,
    flatFieldMap: () => opts.flatMap ?? null,
    discoverProjection: () => opts.discoverProjection ?? null,
    factorFileRun: () => opts.factorFileRun ?? false,
  } as unknown as PipelineStore;
  const cells = {
    library: () => view,
    libraryBytes: () => Uint8Array.of(1, 2, 3),
    status: () => ({ final: opts.final ?? true }),
  } as unknown as CellStore;
  return {
    store: createPass2Store(client, pipeline, cells),
    started,
    steps,
    client,
    pipeline,
    cells,
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe('Extract (pass 2) store', () => {
  it('replays the recorded frames with the final library and gathers the traces', async () => {
    const { store, started } = setup();
    expect(store.blockedReason()).toBeNull();
    await store.run();
    await settle();
    expect(store.status()).toBe('done');
    expect(started).toHaveLength(1);
    expect(started[0].cells).toEqual({
      session: 0,
      discover: false,
      qc: false,
      signed: true,
      projection: true,
      library: Uint8Array.of(1, 2, 3),
    });
    expect(started[0].options).toEqual({
      resolvedParams: DEFAULT_PARAMS,
      batchSize: 4,
      calibrationFrames: 4,
      motionWarmupFrames: 4,
      previewMaxSide: 32,
    });
    const replay = started[0].replay as ReturnType<RunRecord['snapshot']> & {
      frameCount: number;
    };
    expect(replay.frameCount).toBe(8);
    expect(replay.dy[3]).toBe(3);
    expect(replay.dx[3]).toBe(-3);
    expect(replay.flags).toEqual(new Uint8Array(8));
    expect(replay.flickerOffset).toEqual(new Float32Array(8).fill(0.5));
    expect(replay.flickerGain).toEqual(new Float32Array(8).fill(0.01));
    expect(replay.sessionTransforms?.[1]).toEqual([0.25, 2, -3]);
    const r = store.result()!;
    expect(r.frames).toBe(8);
    expect(r.cells).toBe(2);
    // Frame-major: frame f, cell c at f * 2 + c.
    expect([...(await r.traces.readFrames(5, 6))]).toEqual([50, 51]);
    // The signed traces, in a file of their own with the same layout.
    expect(r.signed).not.toBeNull();
    expect([...(await r.signed!.readFrames(5, 6))]).toEqual([-950, -949]);
    expect(store.processed()).toBe(8);
  });

  it('is an Extract error when the solver returns no signed traces', async () => {
    const { store } = setup({ noSigned: true });
    await store.run();
    await settle();
    expect(store.status()).toBe('error');
    expect(store.error()).toContain('no signed traces');
    expect(store.result()).toBeNull();
  });

  it('replays with the flat-field map of pass 1 (applied from frame 0), or none', async () => {
    const map: FlatFieldMap = {
      gain: new Float32Array(4).fill(1.02),
      offset: new Float32Array(0),
      dark: 1,
      binsUsed: 3,
      framesUsed: 500,
      gainSd: 0.04,
    };
    const withMap = setup({ flatMap: map });
    await withMap.store.run();
    await settle();
    const replay = withMap.started[0].replay as { flatField?: FlatFieldMap };
    expect(replay.flatField).toBe(map);
    const without = setup();
    await without.store.run();
    await settle();
    expect('flatField' in (without.started[0].replay as object)).toBe(false);
  });

  it('says why it cannot run', () => {
    expect(setup({ status: 'running' }).store.blockedReason()).toMatch(/after Discover finishes/);
    expect(setup({ status: 'idle' }).store.blockedReason()).toMatch(/after Discover finishes/);
    expect(setup({ final: false }).store.blockedReason()).toMatch(/final library/);
    expect(setup({ frames: 2 }).store.blockedReason()).toMatch(/calibration/);
  });

  it('stops with an error when the traces are for another library', async () => {
    const { store, steps } = setup();
    steps[0] = batch(0, 4, Uint32Array.of(3, 9));
    await store.run();
    await settle();
    expect(store.status()).toBe('error');
    expect(store.error()).toMatch(/final library/);
    expect(store.result()).toBeNull();
  });
});

/**
 * A port to a run's factors: the test moves `state` and feeds the job's windows. `run`
 * 'stream' is a live stream's; 'file' a recording's factor route (the port is not active).
 */
function factorSetup(
  initial: FactorState = 'ready',
  run: 'stream' | 'file' = 'stream',
  discoverProjection: FovProjections | null = null,
) {
  let state = initial;
  let wake: (() => void) | null = null;
  const info: FactorInfo = {
    folder: 'run-a',
    tiling: 'offset',
    windows: [{ index: 0, start: 0, frames: 8 }],
    frames: 8,
    meanRank: 3,
  };
  const calls = { runs: 0, cancels: 0, changed: 0 };
  let onWindow: Parameters<FactorExtractPort['run']>[2] = () => {};
  let finish: (frames?: number) => void = () => {};
  const port: FactorExtractPort = {
    active: () => run === 'stream',
    state: () => state,
    blocked: () => (state === 'ready' ? null : 'Waiting for the last windows to be compressed.'),
    changed: () => {
      calls.changed++;
      return new Promise<void>((r) => (wake = r));
    },
    info: () => info,
    run(_version, _library, on): FactorJob {
      calls.runs++;
      onWindow = on;
      return {
        done: new Promise(
          (resolve) => (finish = (frames = 8) => resolve({ frames, msPerFrame: 1 })),
        ),
        cancel: () => void calls.cancels++,
      };
    },
  };
  const s = setup({ discoverProjection, factorFileRun: run === 'file' });
  // `setup` builds a port-less store: rebuild with the port over the same fakes.
  const store = createPass2Store(s.client, s.pipeline, s.cells, undefined, port);
  return {
    store,
    started: s.started,
    calls,
    set: (v: FactorState) => {
      state = v;
      wake?.();
    },
    window: (start: number, count: number) => {
      const traces = new Float32Array(count * 2);
      for (let f = 0; f < count; f++)
        for (let c = 0; c < 2; c++) traces[f * 2 + c] = 10 * (start + f) + c;
      onWindow(
        start,
        count,
        IDS,
        traces,
        traces.map((v) => v - 1000),
      );
    },
    finish: (frames?: number) => finish(frames),
    noSignedWindow: (start: number, count: number) =>
      onWindow(start, count, IDS, new Float32Array(count * 2), undefined as never),
  };
}

describe("Extract on a stream's factors", () => {
  it("runs the port's job with the final library, appends each window and never replays", async () => {
    const t = factorSetup();
    expect(t.store.blockedReason()).toBeNull();
    const done = t.store.run();
    await settle();
    expect(t.calls.runs).toBe(1);
    t.window(0, 4);
    t.window(4, 4);
    t.finish();
    await done;
    await settle();
    expect(t.store.status()).toBe('done');
    expect(t.started).toHaveLength(0);
    const r = t.store.result()!;
    expect(r.source).toBe('factors');
    expect(r.frames).toBe(8);
    expect(r.factors?.folder).toBe('run-a');
    expect([...(await r.traces.readFrames(5, 6))]).toEqual([50, 51]);
    expect([...(await r.signed!.readFrames(5, 6))]).toEqual([-950, -949]);
    expect(r.projection).toBeUndefined();
  });

  it('ends with an error and cancels the job when a window has no signed traces, or the frame count differs', async () => {
    const t = factorSetup();
    const done = t.store.run();
    await settle();
    t.noSignedWindow(0, 4);
    expect(t.calls.cancels).toBe(1);
    t.finish();
    await done;
    expect(t.store.status()).toBe('error');
    expect(t.store.error()).toContain('no signed traces');
    expect(t.store.result()).toBeNull();

    const short = factorSetup();
    const d2 = short.store.run();
    await settle();
    short.window(0, 4);
    short.finish(4);
    await d2;
    expect(short.store.status()).toBe('error');
    expect(short.store.error()).toContain('4 of 8 frames');
  });

  it("carries Discover's FOV images, as the factors hold no frames before the floor", async () => {
    const images: FovProjections = {
      width: 1,
      height: 1,
      spans: [{ start: 0, frames: 8, mean: Float32Array.of(3), max: Float32Array.of(9) }],
      pass: 'discover',
    };
    const t = factorSetup('ready', 'stream', images);
    const done = t.store.run();
    await settle();
    t.window(0, 8);
    t.finish();
    await done;
    await settle();
    expect(t.store.result()!.projection).toBe(images);
  });

  it('waits while the factors compress, and Cancel while it waits ends cancelled without a job', async () => {
    const t = factorSetup('compressing');
    void t.store.run();
    await settle();
    expect(t.store.status()).toBe('running');
    expect(t.store.waiting()).toMatch(/Waiting for the last windows/);
    t.store.cancel();
    expect(t.store.status()).toBe('cancelled');
    t.set('ready');
    await settle();
    expect(t.calls.runs).toBe(0);
    expect(t.store.status()).toBe('cancelled');
  });

  it('ends with an error when the factors become unusable while it waits', async () => {
    const t = factorSetup('compressing');
    void t.store.run();
    await settle();
    t.set('unusable');
    await settle();
    expect(t.store.status()).toBe('error');
    expect(t.calls.runs).toBe(0);
  });
});

describe('Extract of a recording on the factor route (GPU or ?factors=file)', () => {
  for (const state of ['ready', 'compressing', 'unusable'] as const)
    it(`factors ${state}: replays the file at once with the reason, and never solves on the factors`, async () => {
      const t = factorSetup(state, 'file');
      expect(t.store.blockedReason()).toBeNull();
      await t.store.run();
      await settle();
      expect(t.calls.runs).toBe(0);
      expect(t.calls.changed).toBe(0);
      expect(t.started).toHaveLength(1); // the replay pipeline
      expect(t.store.waiting()).toBeNull();
      expect(t.store.fileReason()).toBe(EXTRACT_FILE_REASON);
      expect(t.store.status()).toBe('done');
      expect(t.store.result()).toMatchObject({ source: 'file', sourceReason: EXTRACT_FILE_REASON });
    });

  it('a run without factors (?factors=0) replays the file and names no source', async () => {
    const { store } = setup();
    await store.run();
    await settle();
    expect(store.fileReason()).toBeNull();
    expect(store.result()?.source).toBeUndefined();
  });
});
