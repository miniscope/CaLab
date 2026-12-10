import { describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import type { WorkerLike } from '../lib/frame-client.ts';
import { stepBatch } from './step-fixtures.ts';
import { frameClientOn } from './fake-workers.ts';
import { MAX_FRAMES_PER_READ } from '../lib/frame-source.ts';
import type { PaceStats } from '../lib/frame-pacer.ts';
import type { PipelineStepResult } from '../lib/pipeline-types.ts';
import { makePlan, PipelineCursor, type PipelineStep } from '../lib/pipeline-plan.ts';
import { createPipelineStore, MAX_IN_FLIGHT, ThroughputMeter } from '../lib/pipeline-store.ts';
import { downsampleFrame, previewFactor } from '../lib/preview.ts';
import { createRunHistory } from '../lib/run-history.ts';
import type { FlatFieldEvent, FlatFieldMap } from '../lib/flat-field.ts';
import type { LookbackFeed } from '../lib/lookback-client.ts';
import { FINAL_SETTLE_LEVEL_DEFAULT } from '../lib/settle.ts';
import type { FrameRequest, FrameResponse } from '../workers/frame-types.ts';
import { runAtPlayback, testPlan } from './params-fixtures.ts';
import { readConfig, type LoadedConfig } from '../lib/config-file.ts';
import { VISIT_RATE } from '../lib/visit-rate.ts';

function walk(cursor: PipelineCursor): PipelineStep[] {
  const steps: PipelineStep[] = [];
  for (let s = cursor.next(); s; s = cursor.next()) steps.push(s);
  return steps;
}

describe('pipeline plan', () => {
  it('clamps the warm-ups to the recording and the batch to one read', () => {
    const p = testPlan(50, { batchSize: 1000 });
    expect(p.calibrationFrames).toBe(50);
    expect(p.motionWarmupFrames).toBe(50);
    expect(p.batchSize).toBe(MAX_FRAMES_PER_READ);
    expect(() => testPlan(0)).toThrow(RangeError);
    expect(() => testPlan(10, { batchSize: 0 })).toThrow(RangeError);
  });

  it('walks calibrate, motion warm-up, then every frame in batches', () => {
    const plan = testPlan(150, { calibrationFrames: 130, motionWarmupFrames: 20, batchSize: 64 });
    const cursor = new PipelineCursor(plan);
    const steps = walk(cursor);
    expect(steps).toEqual([
      { phase: 'calibrate', start: 0, count: 64, last: false },
      { phase: 'calibrate', start: 64, count: 64, last: false },
      { phase: 'calibrate', start: 128, count: 2, last: true },
      { phase: 'motion-warmup', start: 0, count: 20, last: true },
      { phase: 'process', start: 0, count: 64, last: false },
      { phase: 'process', start: 64, count: 64, last: false },
      { phase: 'process', start: 128, count: 22, last: true },
    ]);
    expect(cursor.done).toBe(true);
    expect(cursor.next()).toBeNull();
  });

  it('ends the recording early when truncated', () => {
    const cursor = new PipelineCursor(testPlan(100, { calibrationFrames: 8, batchSize: 8 }));
    let processed = 0;
    for (let s = cursor.next(); s; s = cursor.next()) {
      if (s.phase !== 'process') continue;
      processed += s.count;
      if (processed === 24) cursor.truncate();
    }
    expect(processed).toBe(24);
    expect(cursor.done).toBe(true);
    expect(cursor.next()).toBeNull();
  });

  it('cuts process batches at session boundaries, so each session starts a batch', () => {
    const plan = testPlan(
      30,
      { batchSize: 8, calibrationFrames: 4, motionWarmupFrames: 4 },
      [13, 13, 0, 40, 21],
    );
    expect(plan.boundaries).toEqual([13, 21]);
    const c = new PipelineCursor(plan);
    const process: [number, number][] = [];
    for (let s = c.next(); s; s = c.next())
      if (s.phase === 'process') process.push([s.start, s.count]);
    expect(process).toEqual([
      [0, 8],
      [8, 5],
      [13, 8],
      [21, 8],
      [29, 1],
    ]);
    // Warm-ups are not cut.
    expect(testPlan(30, {}, [3]).boundaries).toEqual([3]);
  });

  it('processes each frame exactly once, in order, never more than a batch at a time', () => {
    const plan = testPlan(1001, { batchSize: 7 });
    const process = walk(new PipelineCursor(plan)).filter((s) => s.phase === 'process');
    let next = 0;
    for (const s of process) {
      expect(s.start).toBe(next);
      expect(s.count).toBeLessThanOrEqual(7);
      next += s.count;
    }
    expect(next).toBe(1001);
    expect(process.filter((s) => s.last)).toHaveLength(1);
  });
});

describe('preview downsampling', () => {
  it('picks the smallest integer factor that fits', () => {
    expect(previewFactor(600, 600, 320)).toBe(2);
    expect(previewFactor(100, 50, 320)).toBe(1);
    expect(previewFactor(641, 10, 320)).toBe(3);
  });

  it('box-averages one frame of a batch, with partial edge blocks', () => {
    // Two 3x2 frames; take the second.
    const batch = new Float32Array([0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6]);
    const img = downsampleFrame(batch, 1, 3, 2, 2);
    expect(img.width).toBe(2);
    expect(img.height).toBe(1);
    expect(Array.from(img.data)).toEqual([(1 + 2 + 4 + 5) / 4, (3 + 6) / 2]);
  });

  it('skips non-finite pixels', () => {
    const img = downsampleFrame(new Float32Array([NaN, 2, Infinity, 4]), 0, 2, 2, 2);
    expect(Array.from(img.data)).toEqual([3]);
  });
});

describe('throughput', () => {
  it('measures frames per second over a sliding window', () => {
    const m = new ThroughputMeter(1000);
    expect(m.record(0, 8)).toBe(0);
    expect(m.record(500, 8)).toBe(16);
    expect(m.record(1000, 8)).toBe(16);
    // The window drops the events older than 1000 ms: 8 frames over 1000 ms.
    expect(m.record(2000, 8)).toBeCloseTo(8);
  });
});

type Deferred = { resolve: (r: PipelineStepResult) => void; reject: (e: Error) => void };

/** A pipeline client whose steps resolve only when the test says so. */
function manualClient() {
  const steps: Deferred[] = [];
  return {
    steps,
    client: {
      startPipeline: vi.fn(async () => testPlan(100)),
      stepPipeline: vi.fn(
        () => new Promise<PipelineStepResult>((resolve, reject) => steps.push({ resolve, reject })),
      ),
      stopPipeline: vi.fn(async () => {}),
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function batch(start: number, count: number): PipelineStepResult {
  return stepBatch(start, count, {
    dy: new Float32Array(count).fill(1),
    dx: new Float32Array(count).fill(-2),
    timings: {
      readMs: count,
      preprocessMs: 2 * count,
      motionMs: 3 * count,
      otherMs: 0,
      traceMs: 0,
    },
  });
}

describe('pipeline store backpressure', () => {
  it('keeps at most MAX_IN_FLIGHT steps outstanding and refills as they finish', async () => {
    const { client, steps } = manualClient();
    await createRoot(async (dispose) => {
      const history = createRunHistory();
      const store = createPipelineStore(
        client,
        {},
        undefined,
        undefined,
        true,
        undefined,
        {},
        history,
      );
      await store.start();
      expect(store.status()).toBe('running');
      expect(client.stepPipeline).toHaveBeenCalledTimes(MAX_IN_FLIGHT);
      await flush();
      expect(client.stepPipeline).toHaveBeenCalledTimes(MAX_IN_FLIGHT);

      steps[0].resolve(batch(0, 8));
      await flush();
      expect(client.stepPipeline).toHaveBeenCalledTimes(MAX_IN_FLIGHT + 1);
      expect(store.inFlight()).toBe(MAX_IN_FLIGHT);
      expect(store.processed()).toBe(8);
      // The batch's shifts reach the run history (stream time; 20 fps without a recording rate).
      expect(history.history().at('shift_dx', 0.1)?.mean).toBe(-2);
      expect(history.now()).toBeCloseTo(8 / 20);
      expect(store.stageMs().motionMs).toBe(3);
      dispose();
    });
  });

  it('tells the frame worker the playback pace, and pause and resume, without holding requests itself', async () => {
    const { client, steps } = manualClient();
    const setPace = vi.fn(async () => {});
    await createRoot(async (dispose) => {
      client.startPipeline.mockImplementation(async () => makePlan(100, runAtPlayback('2x')));
      const store = createPipelineStore({ ...client, setPace });
      await store.start();
      // 2x the run's 20 fps.
      expect(setPace).toHaveBeenLastCalledWith({ fps: 40, paused: false });
      expect(store.paceTarget()).toBe(40);
      // The main thread keeps its requests outstanding as without a pace: the worker's gate waits.
      expect(client.stepPipeline).toHaveBeenCalledTimes(MAX_IN_FLIGHT);
      store.pause();
      expect(setPace).toHaveBeenLastCalledWith({ paused: true });
      store.resume();
      expect(setPace).toHaveBeenLastCalledWith({ paused: false });
      store.setPaceFps(0);
      expect(setPace).toHaveBeenLastCalledWith({ fps: 0, paused: false });
      void steps;
      dispose();
    });
  });

  it('runs at full speed by default', async () => {
    const { client } = manualClient();
    const setPace = vi.fn(async () => {});
    await createRoot(async (dispose) => {
      const store = createPipelineStore({ ...client, setPace });
      await store.start();
      expect(store.paceTarget()).toBe(0);
      expect(store.targetNow()).toBe(0);
      dispose();
    });
  });

  it('lets ?debug&pacefps win over the playback speed, and never paces a live run', async () => {
    const { client } = manualClient();
    await createRoot(async (dispose) => {
      const setPace = vi.fn(async () => {});
      const store = createPipelineStore({ ...client, setPace });
      client.startPipeline.mockImplementation(async () => makePlan(100, runAtPlayback('4x')));
      store.setPaceFps(30, 'url');
      await store.start();
      expect(setPace).toHaveBeenLastCalledWith({ fps: 30, paused: false });
      expect(store.targetNow()).toBe(30);
      dispose();
    });
    createRoot((dispose) => {
      const store = createPipelineStore(
        { ...client, setPace: vi.fn(async () => {}) },
        {},
        undefined,
        undefined,
        true,
        undefined,
        { identity: () => ({ live: true }) as never },
      );
      store.setPaceFps(30);
      expect(store.targetNow()).toBe(0);
      dispose();
    });
  });

  it('never leaves the gate held: pause, pace off, resume, pace on', async () => {
    const { client } = manualClient();
    const setPace = vi.fn(async () => {});
    await createRoot(async (dispose) => {
      const store = createPipelineStore({ ...client, setPace });
      await store.start();
      store.setPaceFps(30);
      store.pause();
      store.setPaceFps(0);
      store.resume();
      expect(setPace).toHaveBeenLastCalledWith({ paused: false });
      store.setPaceFps(20);
      expect(setPace).toHaveBeenLastCalledWith({ fps: 20, paused: false });
      // Paused with no pace, then a pace: the gate starts held.
      store.setPaceFps(0);
      store.pause();
      store.setPaceFps(15);
      expect(setPace).toHaveBeenLastCalledWith({ fps: 15, paused: true });
      dispose();
    });
  });

  it('sends no pace message when no pace is set', async () => {
    const { client } = manualClient();
    const setPace = vi.fn(async () => {});
    await createRoot(async (dispose) => {
      const store = createPipelineStore({ ...client, setPace });
      await store.start();
      store.pause();
      store.resume();
      expect(setPace).not.toHaveBeenCalled();
      dispose();
    });
  });

  it("drops pacing readouts of another session or an older gate run, keeps a stopped run's last one", async () => {
    const { client } = manualClient();
    let listener: ((s: PaceStats) => void) | null = null;
    const stats = (session: number, released: number, epoch = 5): PaceStats => ({
      session,
      epoch,
      target: 30,
      waitMs: 0,
      lateMs: 0,
      reanchors: 0,
      released,
    });
    await createRoot(async (dispose) => {
      const store = createPipelineStore({
        ...client,
        subscribePaceStats: (l: (s: PaceStats) => void) => {
          listener = l;
          return () => {};
        },
      });
      await store.start();
      // The session the frame worker was started with: the one `startPipeline` was given.
      const session = (
        client.startPipeline.mock.calls[0] as unknown as [unknown, { session: number }]
      )[1].session;
      listener!(stats(session - 1, 99));
      expect(store.paceStats()).toBeNull();
      listener!(stats(session, 16));
      expect(store.paceStats()?.released).toBe(16);
      // An older gate run of the same session (a late readout before a replay began).
      listener!(stats(session, 99, 4));
      expect(store.paceStats()?.released).toBe(16);
      store.stop();
      expect(store.paceStats()?.released).toBe(16);
      // The stopped run's final readout (the worker flushes it on stop) lands.
      listener!(stats(session, 24));
      expect(store.paceStats()?.released).toBe(24);
      // A new start clears it; the old session's readouts no longer count.
      await store.start();
      expect(store.paceStats()).toBeNull();
      listener!(stats(session, 30));
      expect(store.paceStats()).toBeNull();
      dispose();
    });
  });

  it('estimates the fast loop top speed from the busy time of its stages', async () => {
    const { client, steps } = manualClient();
    await createRoot(async (dispose) => {
      const store = createPipelineStore(client);
      await store.start();
      expect(store.maxFps()).toBe(0);
      // batch(): 1 + 2 + 3 ms a frame in series: 6 ms a frame.
      steps[0].resolve(batch(0, 8));
      await flush();
      expect(store.maxFps()).toBeCloseTo(1000 / 6);
      store.stop();
      expect(store.maxFps()).toBe(0);
      dispose();
    });
  });

  it('keeps whole-run timing averages over a long batch and resets them on stop', async () => {
    const { client, steps } = manualClient();
    await createRoot(async (dispose) => {
      const store = createPipelineStore(client);
      await store.start();
      const count = 40_000;
      steps[0].resolve(batch(0, count));
      await flush();
      expect(store.processed()).toBe(count);
      expect(store.stageMs().motionMs).toBe(3);
      expect(store.stageMs().preprocessMs).toBe(2);
      store.stop();
      expect(store.processed()).toBe(0);
      expect(store.stageMs().motionMs).toBe(0);
      dispose();
    });
  });

  it('offers the look-back toggle when the feed says nothing blocks it', () => {
    const { client } = manualClient();
    createRoot((dispose) => {
      let why: string | null = null;
      const feed = {
        blocked: () => why,
        begin: () => true,
        rows: () => {},
        backState: () => {},
        flatField: () => {},
        params: () => {},
        reset: () => {},
      };
      const args = [undefined, undefined, undefined, undefined, {}, undefined, undefined] as const;
      const store = createPipelineStore(client, {}, ...args, feed);
      expect(store.lookbackBlocked()).toBeNull();
      why = 'Open a recording first.';
      expect(store.lookbackBlocked()).toBe('Open a recording first.');
      expect(createPipelineStore(client).lookbackBlocked()).toBe(
        'Look-back is not available here.',
      );
      dispose();
    });
  });

  it('stops requesting while paused and resumes', async () => {
    const { client, steps } = manualClient();
    await createRoot(async (dispose) => {
      const store = createPipelineStore(client);
      await store.start();
      store.pause();
      steps[0].resolve(batch(0, 8));
      steps[1].resolve(batch(8, 8));
      await flush();
      // Answers to steps already sent still count, but nothing new is asked.
      expect(store.processed()).toBe(16);
      expect(client.stepPipeline).toHaveBeenCalledTimes(2);
      expect(store.inFlight()).toBe(0);
      store.resume();
      expect(client.stepPipeline).toHaveBeenCalledTimes(2 + MAX_IN_FLIGHT);
      dispose();
    });
  });

  it('finishes on done and stops asking', async () => {
    const { client, steps } = manualClient();
    await createRoot(async (dispose) => {
      const store = createPipelineStore(client);
      await store.start();
      steps[0].resolve({ kind: 'done' });
      steps[1].resolve({ kind: 'done' });
      await flush();
      expect(store.status()).toBe('done');
      expect(client.stepPipeline).toHaveBeenCalledTimes(2);
      dispose();
    });
  });

  it('reports a worker error and drops answers from a stopped run', async () => {
    const { client, steps } = manualClient();
    await createRoot(async (dispose) => {
      const store = createPipelineStore(client);
      await store.start();
      steps[0].reject(new Error('boom'));
      await flush();
      expect(store.status()).toBe('error');
      expect(store.error()).toBe('boom');

      store.stop();
      expect(client.stopPipeline).toHaveBeenCalledTimes(1);
      steps[1].resolve(batch(0, 8));
      await flush();
      expect(store.processed()).toBe(0);
      expect(store.status()).toBe('idle');
      dispose();
    });
  });
});

/** A fake worker that answers each request through `reply`. */
function fakeWorker(reply: (req: FrameRequest) => FrameResponse) {
  const sent: FrameRequest[] = [];
  const worker: WorkerLike & { emit(msg: FrameResponse): void } = {
    onmessage: null,
    onerror: null,
    postMessage(msg: FrameRequest) {
      sent.push(msg);
      queueMicrotask(() => worker.emit(reply(msg)));
    },
    terminate: vi.fn(),
    emit(msg) {
      worker.onmessage?.call(worker as unknown as Worker, { data: msg } as MessageEvent);
    },
  };
  return { worker, sent };
}

describe('pipeline store: the settle pool', () => {
  function feedSpy() {
    const calls: { pool: number[] } = {
      pool: [],
    };
    const feed: LookbackFeed = {
      blocked: () => null,
      begin: () => true,
      rows: () => {},
      backState: () => {},
      flatField: () => {},
      params: () => {},
      reset: () => {},
      startPool: (session) => {
        calls.pool.push(session);
        return 1;
      },
    };
    return { feed, calls };
  }
  const make = (feed: LookbackFeed, client: ReturnType<typeof manualClient>['client']) =>
    createPipelineStore(
      client,
      {},
      undefined,
      undefined,
      true,
      undefined,
      {},
      undefined,
      undefined,
      feed,
    );

  it('a run never starts the pool before its Final settle; with lbpoolmax it starts with Discover', async () => {
    for (const atMax of [false, true]) {
      const { feed, calls } = feedSpy();
      const { client } = manualClient();
      await createRoot(async (dispose) => {
        const store = make(feed, client);
        const started: [number, number, boolean][] = [];
        store.onPoolStart((workers, frame, forFinal) => started.push([workers, frame, forFinal]));
        store.setLookback(true);
        store.setPoolAtMax(atMax);
        client.startPipeline.mockImplementation(async () => makePlan(100, runAtPlayback('1x')));
        await store.start();
        const session = (
          client.startPipeline.mock.calls[0] as unknown as [unknown, { session: number }]
        )[1].session;
        expect(calls.pool).toEqual(atMax ? [session] : []);
        expect(started).toEqual(atMax ? [[1, 0, false]] : []);
        dispose();
      });
    }
  });

  /**
   * The Final settle's `final`: after Discover's last back state (the `done`
   * step) and after the flat field's last map (its `finished`), in whichever
   * order they come; without an estimator, at `done`.
   */
  describe('final inputs for the Final settle', () => {
    async function finalRun(order: ('done' | 'finished' | 'map')[], flat = true) {
      const log: string[] = [];
      const feed: LookbackFeed = {
        ...feedSpy().feed,
        backState: () => void log.push('back'),
        flatField: () => void log.push('flat'),
        params: () => {},
        final: () => void log.push('final'),
      };
      const { client, steps } = manualClient();
      let listener: ((e: FlatFieldEvent) => void) | null = null;
      const c = flat
        ? {
            ...client,
            subscribeFlatField: (l: (e: FlatFieldEvent) => void) => {
              listener = l;
              return () => {};
            },
          }
        : client;
      await createRoot(async (dispose) => {
        const store = make(feed, c as typeof client);
        store.setLookback(true);
        await store.start();
        const session = (
          client.startPipeline.mock.calls[0] as unknown as [unknown, { session: number }]
        )[1].session;
        log.length = 0;
        for (const ev of order) {
          if (ev === 'done') {
            steps[0].resolve({ kind: 'done', backState: { frame: 9, state: new Uint8Array(1) } });
            await flush();
          } else if (ev === 'map')
            listener!({ type: 'map', session, seq: 1, map: {} as FlatFieldMap, change: null });
          else listener!({ type: 'finished', session });
        }
        dispose();
      });
      return log;
    }

    it('waits for the flat field when it finishes after the last back state', async () => {
      expect(await finalRun(['done', 'map', 'finished'])).toEqual(['back', 'flat', 'final']);
    });

    it('waits for the last back state when the flat field finished first', async () => {
      expect(await finalRun(['map', 'finished', 'done'])).toEqual(['flat', 'back', 'final']);
    });

    it('goes at the last back state when no estimator runs', async () => {
      expect(await finalRun(['done'], false)).toEqual(['back', 'final']);
    });
  });
});

describe('pipeline store: look-back and Final settle are the default (no Refine stage)', () => {
  const feed = (blocked: string | null = null): LookbackFeed => ({
    blocked: () => blocked,
    begin: () => blocked === null,
    rows: () => {},
    backState: () => {},
    flatField: () => {},
    params: () => {},
    reset: () => {},
  });
  const make = (
    f: LookbackFeed,
    client: ReturnType<typeof manualClient>['client'],
    /** A live stream (on the factor route, so it has look-back); default: a recording. */
    live = false,
  ) => {
    const store = createPipelineStore(
      client,
      {},
      undefined,
      undefined,
      true,
      undefined,
      live ? { identity: () => ({ live: true }) as never } : {},
      undefined,
      live ? { reset: () => {}, skip: () => {}, heldBytes: () => 0 } : undefined,
      f,
    );
    if (live) store.setFactorsDefault(true);
    return store;
  };
  const cellsOf = (client: ReturnType<typeof manualClient>['client'], i = 0) =>
    (client.startPipeline.mock.calls[i] as unknown as [unknown, { lookback?: boolean }])[1];

  it('a live stream gets look-back on its factors only: none with `?factors=0`', async () => {
    for (const factorsOn of [true, false]) {
      const { client } = manualClient();
      const begun: number[] = [];
      const told: number[] = [];
      const f: LookbackFeed = {
        ...feed(),
        begin: (session) => {
          begun.push(session);
          return true;
        },
        discoverFactors: (session) => told.push(session),
      };
      await createRoot(async (dispose) => {
        const store = createPipelineStore(
          client,
          {},
          undefined,
          undefined,
          true,
          undefined,
          { identity: () => ({ live: true }) as never },
          undefined,
          { reset: () => {}, skip: () => {}, heldBytes: () => 0 },
          f,
        );
        store.setFactorsDefault(factorsOn);
        await store.start();
        const cells = (
          client.startPipeline.mock.calls[0] as unknown as [
            unknown,
            { lookback?: boolean; lookbackFactors?: boolean; factorSettle?: boolean },
          ]
        )[1];
        if (factorsOn) {
          expect(cells).toMatchObject({
            lookback: true,
            lookbackFactors: true,
            factorSettle: true,
          });
          expect(begun).toHaveLength(1);
          expect(told).toEqual(begun);
          expect(store.lookbackRun()).toBe(true);
        } else {
          expect(cells.lookback).toBeUndefined();
          expect(begun).toEqual([]);
          expect(store.lookbackRun()).toBe(false);
        }
        dispose();
      });
    }
  });

  it('a fresh store has look-back and the Thorough Final settle on', () => {
    const { client } = manualClient();
    createRoot((dispose) => {
      const store = make(feed(), client);
      expect(store.lookback()).toBe(true);
      expect(store.finalSettleLevel()).toBe('thorough');
      expect(FINAL_SETTLE_LEVEL_DEFAULT).toBe('thorough');
      dispose();
    });
  });

  it('a recording Discover starts with look-back and Thorough', async () => {
    const { client } = manualClient();
    await createRoot(async (dispose) => {
      const store = make(feed(), client);
      await store.start();
      const cells = cellsOf(client);
      expect(cells.lookback).toBe(true);
      expect(store.lookbackRun()).toBe(true);
      expect(store.runFinalSettleLevel()).toBe('thorough');
      dispose();
    });
  });

  it('a Final settle level chosen before the first start, or during a run, applies from the next start', async () => {
    // A multi-session run picks the level on its setup screen (before any start); a Separate
    // run starts Discover again per session, so a change mid-session applies to the next one.
    const { client } = manualClient();
    await createRoot(async (dispose) => {
      const store = make(feed(), client);
      store.setFinalSettleLevel('quick');
      await store.start();
      expect(store.runFinalSettleLevel()).toBe('quick');
      store.setFinalSettleLevel('standard');
      expect(store.runFinalSettleLevel()).toBe('quick');
      await store.start();
      expect(store.runFinalSettleLevel()).toBe('standard');
      dispose();
    });
  });

  it('a recording that cannot be re-read runs without look-back', async () => {
    const blocked = manualClient();
    await createRoot(async (dispose) => {
      const store = make(feed('Look-back needs a recording on disk.'), blocked.client);
      await store.start();
      expect(cellsOf(blocked.client).lookback).toBeUndefined();
      expect(store.lookbackRun()).toBe(false);
      dispose();
    });
  });

  /** The params layer the start sent with the frames. */
  const layerOf = (client: ReturnType<typeof manualClient>['client'], i = 0) =>
    (
      client.startPipeline.mock.calls[i] as unknown as [
        { paramsLayer: { lookback?: { enabled?: boolean; rate?: number } } },
      ]
    )[0].paramsLayer;

  it("the Look-back level sets the run's look-back params, from the next start", async () => {
    const { client } = manualClient();
    await createRoot(async (dispose) => {
      const store = make(feed(), client);
      expect(store.lookbackLevel()).toBe('off');
      store.setLookbackLevel('thorough');
      await store.start();
      expect(layerOf(client, 0).lookback).toEqual({ enabled: true, rate: 2 });
      expect(store.runLookbackLevel()).toBe('thorough');
      expect(store.runLookbackRate()).toBe(2);
      // A change during the run applies from the next start.
      store.setLookbackLevel('light');
      expect(store.runLookbackLevel()).toBe('thorough');
      await store.start();
      expect(layerOf(client, 1).lookback).toEqual({ enabled: true, rate: 0.5 });
      expect(store.runLookbackLevel()).toBe('light');
      dispose();
    });
  });

  it('with no level set, a recording runs Off (its Final settle kept) and a live stream Standard', async () => {
    for (const live of [false, true]) {
      const { client } = manualClient();
      let begun = 0;
      await createRoot(async (dispose) => {
        const store = make({ ...feed(), begin: () => (begun++, true) }, client, live);
        expect(store.lookbackLevel()).toBe(live ? 'standard' : 'off');
        expect(store.params.source('/lookback/rate')).toBe('default');
        await store.start();
        // The level resolved at the start reaches the params and the run record's getters.
        expect(layerOf(client).lookback).toEqual({ enabled: true, rate: live ? 1 : 0 });
        expect(store.runLookbackLevel()).toBe(live ? 'standard' : 'off');
        expect(store.runLookbackRate()).toBe(live ? 1 : 0);
        // The look-back worker begins either way: a recording's for its Final settle only.
        expect(cellsOf(client).lookback).toBe(true);
        expect(begun).toBe(1);
        expect(store.lookbackRun()).toBe(true);
        // The Final settle and the slow loop's options as at every level.
        expect(layerOf(client)).toMatchObject({ settle: { final: { level: 'thorough' } } });
        expect((layerOf(client) as { discover?: object }).discover).not.toHaveProperty('cluster');
        // The default is not asked for: no save writes it and the run's request has no rate.
        expect(store.params.source('/lookback/rate')).toBe('default');
        expect(store.params.requested()).not.toHaveProperty('lookback');
        expect(JSON.parse(store.params.saveText()).params).not.toHaveProperty('lookback');
        expect(store.runRequest()!.sources).not.toHaveProperty('/lookback/rate');
        dispose();
      });
    }
  });

  it('a level set by the picker, a config file or a project layer wins over the default, in both modes', async () => {
    const ways: [string, (store: ReturnType<typeof make>, level: 'off' | 'standard') => void][] = [
      ['picker', (store, level) => store.params.set('/lookback/rate', level === 'off' ? 0 : 1)],
      [
        'config file',
        (store, level) =>
          store.params.load(
            readConfig(
              JSON.stringify({ params: { lookback: { rate: level === 'off' ? 0 : 1 } } }),
              'a.json',
            ) as LoadedConfig,
          ),
      ],
      [
        'project layer',
        (store, level) =>
          store.params.setBase([
            { tag: 'project', layer: { lookback: { rate: level === 'off' ? 0 : 1 } } },
          ]),
      ],
      [
        'session layer',
        (store, level) =>
          store.params.setBase([
            { tag: 'stream', layer: { lookback: { rate: level === 'off' ? 0 : 1 } } },
          ]),
      ],
      ['run record', (store, level) => store.setLookbackLevel(level)],
    ];
    for (const live of [false, true]) {
      // The level that is not the mode's default: Standard on a recording, Off on a live stream.
      const level = live ? 'off' : 'standard';
      for (const [way, setLevel] of ways) {
        const { client } = manualClient();
        await createRoot(async (dispose) => {
          const store = make(feed(), client, live);
          setLevel(store, level);
          expect(store.lookbackLevel(), way).toBe(level);
          await store.start();
          expect(layerOf(client).lookback, way).toEqual({
            enabled: true,
            rate: level === 'off' ? 0 : 1,
          });
          expect(store.runLookbackLevel(), way).toBe(level);
          // A set rate is asked for (Save config writes it), even the engine's default 1.
          expect(store.params.source('/lookback/rate'), way).not.toBe('default');
          expect(JSON.parse(store.params.saveText()).params.lookback, way).toEqual({
            rate: level === 'off' ? 0 : 1,
          });
          dispose();
        });
      }
    }
  });

  it("a live stream's project defaults to Standard before its source connects", () => {
    const { client } = manualClient();
    createRoot((dispose) => {
      // No identity yet (the stream has not connected): the open project's kind decides.
      const store = make(feed(), client);
      expect(store.lookbackLevel()).toBe('off');
      store.setStreamOpened(true);
      expect(store.lookbackLevel()).toBe('standard');
      expect(store.params.source('/lookback/rate')).toBe('default');
      store.setStreamOpened(false);
      expect(store.lookbackLevel()).toBe('off');
      dispose();
    });
  });

  it('a level set and then taken away (reset, clear, a layer removed) goes back to the default', () => {
    const { client } = manualClient();
    createRoot((dispose) => {
      const store = make(feed(), client);
      store.params.set('/lookback/rate', 1);
      expect(store.lookbackLevel()).toBe('standard');
      store.params.reset('/lookback/rate');
      expect(store.lookbackLevel()).toBe('off');
      expect(store.params.source('/lookback/rate')).toBe('default');
      store.params.load(
        readConfig(JSON.stringify({ params: { lookback: { rate: 1 } } }), 'a.json') as LoadedConfig,
      );
      expect(store.lookbackLevel()).toBe('standard');
      store.params.clear();
      expect(store.lookbackLevel()).toBe('off');
      store.params.setBase([{ tag: 'project', layer: { lookback: { rate: 1 } } }]);
      expect(store.lookbackLevel()).toBe('standard');
      expect(store.params.source('/lookback/rate')).toBe('project');
      store.params.setBase([]);
      expect(store.lookbackLevel()).toBe('off');
      expect(store.params.source('/lookback/rate')).toBe('default');
      // Reset over a project layer pins the source kind's default (Off), not the engine's rate.
      store.params.setBase([{ tag: 'project', layer: { lookback: { rate: 2 } } }]);
      expect(store.lookbackLevel()).toBe('thorough');
      store.params.reset('/lookback/rate');
      expect(store.lookbackLevel()).toBe('off');
      // An unknown level sets none.
      store.params.clear();
      store.params.setBase([]);
      store.setLookbackLevel('light');
      expect(store.params.source('/lookback/rate')).toBe('ui');
      store.setLookbackLevel('turbo');
      expect(store.params.source('/lookback/rate')).toBe('default');
      dispose();
    });
  });

  it('a recording at Off keeps the look-back worker for its Final settle, at rate 0', async () => {
    const { client } = manualClient();
    let begun = 0;
    await createRoot(async (dispose) => {
      const store = make({ ...feed(), begin: () => (begun++, true) }, client);
      store.setLookbackLevel('off');
      expect(store.lookback()).toBe(true);
      expect(store.finalSettleLevel()).toBe('thorough');
      await store.start();
      // Look-back on in the params (the slow loop's options and the Final settle as at every
      // level), with no Discover look-back reads: rate 0 (the engine hands out no frame then).
      expect(layerOf(client).lookback).toEqual({ enabled: true, rate: 0 });
      expect(layerOf(client)).toMatchObject({ settle: { final: { level: 'thorough' } } });
      expect((layerOf(client) as { discover?: object }).discover).not.toHaveProperty('cluster');
      expect(cellsOf(client).lookback).toBe(true);
      expect(begun).toBe(1);
      expect(store.lookbackRun()).toBe(true);
      expect(store.runLookbackLevel()).toBe('off');
      expect(store.runFinalSettleLevel()).toBe('thorough');
      dispose();
    });
  });

  it('a project or session layer sets the level; a run that cannot re-read keeps it as set', async () => {
    const { client } = manualClient();
    await createRoot(async (dispose) => {
      const store = make(feed('Look-back needs a recording on disk.'), client);
      store.params.setBase([{ tag: 'project', layer: { lookback: { rate: 2 } } }]);
      expect(store.lookbackLevel()).toBe('thorough');
      await store.start();
      expect(layerOf(client).lookback).toEqual({ enabled: false, rate: 2 });
      // Recorded as set (with `lookbackRun` false), so a replay keeps the level.
      expect(store.runLookbackLevel()).toBe('thorough');
      expect(store.lookbackRun()).toBe(false);
      dispose();
    });
  });

  it('a loaded file sets the level through enabled and rate; a rate no level has runs as custom', async () => {
    const { client } = manualClient();
    await createRoot(async (dispose) => {
      const store = make(feed(), client);
      store.params.load(
        readConfig(JSON.stringify({ params: { lookback: { rate: 2 } } }), 'a.json') as LoadedConfig,
      );
      expect(store.lookbackLevel()).toBe('thorough');
      store.params.load(
        readConfig(JSON.stringify({ params: { lookback: { rate: 3 } } }), 'b.json') as LoadedConfig,
      );
      expect(store.lookbackLevel()).toBe('custom');
      await store.start();
      expect(layerOf(client).lookback).toEqual({ enabled: true, rate: 3 });
      expect(store.runLookbackLevel()).toBe('custom');
      // The picker writes a level as the two fields, so Save config carries it.
      store.params.set('/lookback/enabled', true);
      store.params.set('/lookback/rate', 0.5);
      expect(store.lookbackLevel()).toBe('light');
      expect(JSON.parse(store.params.saveText()).params.lookback).toMatchObject({ rate: 0.5 });
      dispose();
    });
  });

  it('lookback.enabled off from a file is Off: look-back at rate 0 with its Final settle', async () => {
    const { client } = manualClient();
    let begun = 0;
    await createRoot(async (dispose) => {
      const store = make({ ...feed(), begin: () => (begun++, true) }, client);
      store.params.load(
        readConfig(
          JSON.stringify({ params: { lookback: { enabled: false, rate: 2 } } }),
          'a.json',
        ) as LoadedConfig,
      );
      expect(store.lookback()).toBe(false);
      expect(store.lookbackLevel()).toBe('off');
      await store.start();
      // Sent as asked (the engine runs it at rate 0), and the run has look-back: its worker,
      // its Final settle and the slow loop's options of every level.
      expect(layerOf(client, 0).lookback).toEqual({ enabled: false, rate: 2 });
      expect(store.runRequest()!.overridden).not.toHaveProperty('/lookback/enabled');
      expect(cellsOf(client, 0).lookback).toBe(true);
      expect(begun).toBe(1);
      expect(store.lookbackRun()).toBe(true);
      expect(store.runLookbackLevel()).toBe('off');
      expect(store.runLookbackRate()).toBe(0);
      // The same start at the level Off: the same cluster replay, merge guard and Final settle.
      store.params.clear();
      store.setLookbackLevel('off');
      await store.start();
      expect(layerOf(client, 1).lookback).toEqual({ enabled: true, rate: 0 });
      const { lookback: _a, ...disabled } = layerOf(client, 0) as Record<string, unknown>;
      const { lookback: _b, ...off } = layerOf(client, 1) as Record<string, unknown>;
      expect(disabled).toEqual(off);
      expect({ ...cellsOf(client, 1), session: 0 }).toEqual({ ...cellsOf(client, 0), session: 0 });
      dispose();
    });
  });

  it('lookback.enabled off is Off over either default: a recording and a live stream run at rate 0', async () => {
    for (const live of [false, true]) {
      const { client } = manualClient();
      await createRoot(async (dispose) => {
        const store = make(feed(), client, live);
        store.params.load(
          readConfig(
            JSON.stringify({ params: { lookback: { enabled: false } } }),
            'a.json',
          ) as LoadedConfig,
        );
        expect(store.lookbackLevel(), String(live)).toBe('off');
        await store.start();
        expect(layerOf(client).lookback, String(live)).toEqual({
          enabled: false,
          rate: live ? 1 : 0,
        });
        expect(store.lookbackRun(), String(live)).toBe(true);
        expect(store.runLookbackLevel(), String(live)).toBe('off');
        expect(store.runLookbackRate(), String(live)).toBe(0);
        dispose();
      });
    }
  });

  it('`?lookback=0` holds the level at Off: a setting or a file cannot change it', async () => {
    const { client } = manualClient();
    await createRoot(async (dispose) => {
      const store = make(feed(), client);
      store.forceLookbackOff('Set by the page address.');
      store.setLookbackLevel('thorough');
      store.params.set('/lookback/enabled', true);
      expect(store.lookback()).toBe(false);
      expect(store.lookbackLevel()).toBe('off');
      expect(store.lookbackForcedOff()).toBe('Set by the page address.');
      await store.start();
      expect(layerOf(client).lookback?.enabled).toBe(false);
      expect(cellsOf(client).lookback).toBe(true);
      expect(store.lookbackRun()).toBe(true);
      expect(store.runLookbackLevel()).toBe('off');
      expect(store.runLookbackRate()).toBe(0);
      dispose();
    });
  });
});

describe('pipeline message protocol', () => {
  it('pairs start/step/stop requests with their responses by id', async () => {
    const plan = testPlan(10);
    const { worker, sent } = fakeWorker((req) => {
      switch (req.type) {
        case 'pipeline-start':
          return { type: 'pipeline-ready', id: req.id, plan };
        case 'pipeline-step':
          return { type: 'pipeline-step', id: req.id, step: { kind: 'done' } };
        case 'pipeline-stop':
          return { type: 'pipeline-stopped', id: req.id };
        default:
          return { type: 'error', id: req.id, message: 'unexpected' };
      }
    });
    const client = frameClientOn(worker);
    expect(await client.startPipeline({ batchSize: 4 })).toEqual(plan);
    expect(await client.stepPipeline()).toEqual({ kind: 'done' });
    await client.stopPipeline();
    const calls = sent.filter((r) => r.type !== 'link');
    expect(calls.map((r) => r.type)).toEqual(['pipeline-start', 'pipeline-step', 'pipeline-stop']);
    expect(calls[0]).toMatchObject({ options: { batchSize: 4 } });
    expect(new Set(sent.map((r) => r.id)).size).toBe(4);
  });

  it('rejects on a worker error or a mismatched response', async () => {
    const { worker } = fakeWorker((req) =>
      req.type === 'pipeline-step'
        ? { type: 'error', id: req.id, message: 'The pipeline is not running.' }
        : { type: 'pipeline-stopped', id: req.id },
    );
    const client = frameClientOn(worker);
    await expect(client.stepPipeline()).rejects.toThrow('not running');
    await expect(client.startPipeline()).rejects.toThrow('Unexpected worker response');
  });
});

describe('pipeline store: the Discover visit-rate readout', () => {
  it('reads the visit rate without ever pacing a full-speed run', async () => {
    await createRoot(async (dispose) => {
      const { client, steps } = manualClient();
      const setPace = vi.fn(async (_p: { fps?: number; paused?: boolean }) => {});
      let now = 0;
      const statusCbs: ((st: never) => void)[] = [];
      const cells = {
        onStatus: (cb: (st: never) => void) => statusCbs.push(cb),
        onError: () => {},
        reset: () => {},
        fps: () => 20,
        setFps: () => {},
      };
      const store = createPipelineStore(
        { ...client, setPace },
        {},
        () => now,
        cells as never,
        true,
        undefined,
        { identity: () => ({ frames: 100000, width: 1, height: 1, folder: 'x' }) as never },
      );
      const targets: number[] = [];
      store.onPaceChange((fps) => targets.push(fps));
      const summaries: number[] = [];
      store.onVisitRate((s) => summaries.push(s.frames_read));
      await store.start();
      expect(store.status()).toBe('running');
      expect(store.visitMode()).toBe('on');
      // 200 fps read, 0.1 visits per frame: below the target, and the run is not slowed.
      let read = 0;
      for (let i = 0; i < 20; i++) {
        now += 250;
        read += 50;
        const st = {
          run: 1,
          frame: read,
          consumed: read,
          observed: read,
          counters: { visits: read * 0.1, adds: 0 },
          visitRate: { cappedFrames: 0, dueTiles: 5 },
        };
        for (const cb of statusCbs) cb(st as never);
      }
      steps[0].resolve(batch(0, 8));
      await flush();
      expect(store.visitAchieved()).toBeCloseTo(0.1, 2);
      expect(store.maxFps()).toBeCloseTo(1000 / 6);
      expect(store.paceFps()).toBe(0);
      expect(setPace).not.toHaveBeenCalled();
      expect(targets.every((t) => t === 0)).toBe(true);
      dispose();
    });
  });

  for (const onArrival of [false, true]) {
    it(`never paces a recording whose visits sit far below the target (a small field${onArrival ? ', ?debug&repeatable=0' : ''})`, async () => {
      await createRoot(async (dispose) => {
        const { client, steps } = manualClient();
        const setPace = vi.fn(async (_p: { fps?: number; paused?: boolean }) => {});
        let now = 0;
        const statusCbs: ((st: never) => void)[] = [];
        const cells = {
          onStatus: (cb: (st: never) => void) => statusCbs.push(cb),
          onError: () => {},
          reset: () => {},
          fps: () => 20,
          setFps: () => {},
        };
        const store = createPipelineStore(
          { ...client, setPace },
          {},
          () => now,
          cells as never,
          true,
          undefined,
          { identity: () => ({ frames: 100000, width: 1, height: 1, folder: 'x' }) as never },
        );
        const targets: number[] = [];
        store.onPaceChange((fps) => targets.push(fps));
        if (onArrival) store.setRepeatableDebug(false);
        await store.start();
        expect(store.repeatableRun()).toBe(!onArrival);
        expect(store.visitMode()).toBe('on');
        steps[0].resolve(batch(0, 8));
        await flush();
        // 200 fps read, 1/32 visits per frame (one zone, a visit applies 32 frames after
        // hand-out), tiles always due.
        let read = 0;
        for (let i = 0; i < 80; i++) {
          now += 250;
          read += 50;
          const st = {
            run: 1,
            frame: read,
            consumed: read,
            observed: read,
            counters: { visits: Math.floor(read / 32), adds: 0 },
            visitRate: { cappedFrames: 0, dueTiles: 1 },
          };
          for (const cb of statusCbs) cb(st as never);
        }
        expect(store.visitAchieved()!).toBeLessThan(VISIT_RATE.target / 2);
        expect(store.paceFps()).toBe(0);
        expect(setPace).not.toHaveBeenCalledWith(
          expect.objectContaining({ fps: expect.any(Number) }),
        );
        expect(targets.every((t) => t === 0)).toBe(true);
        expect(store.maxFps()).toBeCloseTo(1000 / 6);
        dispose();
      });
    });
  }

  it('starts no visit schedule with ?debug&visitrate=off', async () => {
    await createRoot(async (dispose) => {
      const { client, steps } = manualClient();
      let now = 0;
      const statusCbs: ((st: never) => void)[] = [];
      const cells = {
        onStatus: (cb: (st: never) => void) => statusCbs.push(cb),
        onError: () => {},
        reset: () => {},
        fps: () => 20,
        setFps: () => {},
      };
      const store = createPipelineStore(
        { ...client, setPace: vi.fn(async () => {}) },
        {},
        () => now,
        cells as never,
      );
      store.setVisitRateSetting('off');
      await store.start();
      expect(store.visitMode()).toBe('off');
      expect(client.startPipeline).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.not.objectContaining({ visitSchedule: expect.anything() }),
        undefined,
        undefined,
      );
      for (let i = 1; i <= 20; i++) {
        now += 250;
        const st = {
          run: 1,
          frame: i * 50,
          consumed: i * 50,
          observed: i * 50,
          counters: { visits: i * 5, adds: 0 },
        };
        for (const cb of statusCbs) cb(st as never);
      }
      expect(store.visitAchieved()).toBeCloseTo(0.1, 2);
      steps[0].resolve(batch(0, 8));
      await flush();
      expect(store.maxFps()).toBeCloseTo(1000 / 6);
      dispose();
    });
  });

  it('starts the fixed rate by default (Auto on request) and follows the target the engine reports', async () => {
    for (const setting of ['fixed', 'auto'] as const) {
      await createRoot(async (dispose) => {
        const { client } = manualClient();
        let now = 0;
        const statusCbs: ((st: never) => void)[] = [];
        const cells = {
          onStatus: (cb: (st: never) => void) => statusCbs.push(cb),
          onError: () => {},
          reset: () => {},
          fps: () => 20,
          setFps: () => {},
        };
        const store = createPipelineStore(
          { ...client, setPace: vi.fn(async () => {}) },
          {},
          () => now,
          cells as never,
          true,
          undefined,
          { identity: () => ({ frames: 100000, width: 1, height: 1, folder: 'x' }) as never },
        );
        if (setting === 'auto') store.setVisitRateSetting('auto');
        const records: number[] = [];
        store.onVisitRate((s) => records.push(s.target_now ?? 0));
        await store.start();
        expect(client.startPipeline).toHaveBeenLastCalledWith(
          expect.anything(),
          expect.objectContaining({ visitSchedule: setting }),
          undefined,
          undefined,
        );
        expect(store.visitSchedule()).toBe(setting);
        // The engine reports Auto's floor: 200 fps read at 0.04 visits per frame.
        let read = 0;
        let visits = 0;
        for (let i = 0; i < 40; i++) {
          now += 250;
          read += 50;
          visits += 50 * 0.04;
          const st = {
            run: 1,
            frame: read,
            consumed: read,
            observed: read,
            counters: { visits, adds: 0 },
            visitRate: {
              rate: 0.05,
              cappedFrames: 0,
              dueTiles: 5,
              earned: read * 0.05,
              target: 0.0375,
              holdFloor: 0.025,
              yieldSlow: 0.01,
            },
          };
          for (const cb of statusCbs) cb(st as never);
        }
        expect(store.visitTarget()).toBe(0.0375);
        expect(store.visitYield()).toBe(0.01);
        expect(records.at(-1)).toBe(0.0375);
        dispose();
      });
    }
  });
});
