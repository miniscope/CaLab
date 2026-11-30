import { createRoot } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { createCellStore } from '../lib/cell-store.ts';
import type { FrameSourceInfo } from '../lib/frame-source.ts';
import { createMultiRun, type PlannedSession } from '../lib/multi-run.ts';
import { createPipelineStore } from '../lib/pipeline-store.ts';
import type { PipelineStepResult } from '../lib/pipeline-types.ts';
import { createRunHistory } from '../lib/run-history.ts';
import { stageAvailability, type StageActivity } from '../lib/run-stages.ts';
import type { ResultsSink } from '../lib/session-export.ts';
import { createSlowClient, type SlowWorkerLike } from '../lib/slow-client.ts';
import type { SlowToMain } from '../workers/slow-types.ts';
import { testPlan } from './params-fixtures.ts';
import { stepBatch } from './step-fixtures.ts';

/**
 * A slow-worker failure, end to end on the main thread: a fake slow worker under the real slow
 * client, cell store, pipeline store and automatic multi-session run (Separate, two sessions,
 * results written to a recording sink).
 */

const INFO = { frameCount: 100, fps: 20, sessions: undefined } as unknown as FrameSourceInfo;

function session(i: number): PlannedSession {
  return {
    candidate: { name: `s${i}`, dir: `s${i}`, entries: [] } as never,
    info: INFO,
    error: null,
    startMs: i,
    resultsPath: `s${i}`,
    stream: `day${i}/scope`,
  };
}

/** A slow worker that answers only what the test makes it post or throw. */
function fakeSlowWorker() {
  const w: SlowWorkerLike = {
    postMessage: vi.fn(),
    terminate: vi.fn(),
    onmessage: null,
    onerror: null,
  };
  return {
    worker: w,
    post: (msg: SlowToMain) => w.onmessage?.call(w as Worker, { data: msg } as MessageEvent),
    crash: (message: string) => w.onerror?.call(w as Worker, { message } as ErrorEvent),
  };
}

/** A non-final slow-loop status at `frame`, with the fields the cell store reads. */
const status = (frame: number) =>
  ({
    run: 1,
    frame,
    observed: frame,
    skipped: 0,
    cells: 0,
    version: 0,
    final: false,
    batchMs: 1,
    maxStepMs: 1,
    counters: { adds: 0, merges: 0 },
  }) as unknown as Extract<SlowToMain, { type: 'status' }>['status'];

const flush = () => new Promise((r) => setTimeout(r, 0));

function harness(opts: { discoverOnly?: boolean } = {}) {
  const texts: { path: string; text: string }[] = [];
  const sink = {
    root: 'r',
    writeFile: async () => {},
    writeText: async (path: string, text: string) => {
      texts.push({ path, text });
    },
    finish: async () => {},
  } as unknown as ResultsSink;
  const runFiles = () =>
    texts.filter((t) => t.path === 'calab-run.json').map((t) => JSON.parse(t.text));

  const steps: {
    resolve: (r: PipelineStepResult) => void;
    reject: (e: unknown) => void;
  }[] = [];
  const client = {
    startPipeline: vi.fn(async () => testPlan(100)),
    stepPipeline: vi.fn(
      () => new Promise<PipelineStepResult>((resolve, reject) => steps.push({ resolve, reject })),
    ),
    stopPipeline: vi.fn(async () => {}),
  };
  const slowWorker = fakeSlowWorker();
  const history = createRunHistory();
  const openOne = vi.fn();
  let multi!: ReturnType<typeof createMultiRun>;
  let pipeline!: ReturnType<typeof createPipelineStore>;
  let cells!: ReturnType<typeof createCellStore>;
  const dispose = createRoot((d) => {
    cells = createCellStore(undefined, undefined, history);
    const slow = createSlowClient(
      {},
      (msg) => cells.onSlowMessage(msg),
      () => slowWorker.worker,
    );
    pipeline = createPipelineStore(
      client,
      {},
      undefined,
      cells,
      true,
      undefined,
      {},
      history,
      undefined,
      undefined,
      () => slow.ready(),
    );
    pipeline.setBeforeFrames(() => multi.beforeFrames());
    const discover = (): StageActivity => {
      const st = pipeline.status();
      return st === 'starting' || st === 'paused' ? 'running' : st;
    };
    multi = createMultiRun({
      openJoint: async () => {},
      openOne: async (s, i) => {
        openOne(i);
        void pipeline.start();
      },
      stages: () => ({
        discover: discover(),
        extract: 'idle',
        availability: stageAvailability({
          live: false,
          discover: discover(),
          extract: 'idle',
          finalLibrary: cells.status()?.final ?? false,
          cells: cells.library()?.ids.length ?? 0,
          replayBlocked: null,
          liveFactors: false,
        }),
        runs: [],
        errors: { discover: pipeline.error(), extract: null },
      }),
      runExtract: () => {},
      exportInput: () => null,
      info: () => INFO,
      version: 'test',
      // As the app's: a Discover-only run reads `empty` when Discover ended with no cells.
      ...(opts.discoverOnly
        ? {
            discoverOnly: () => true,
            liveResult: () =>
              pipeline.status() === 'done' &&
              (cells.status()?.final ?? true) &&
              (cells.library()?.ids.length ?? 0) === 0
                ? ('empty' as const)
                : ('waiting' as const),
          }
        : {}),
    });
    return d;
  });
  const start = async () => {
    await multi.start({
      sessions: [session(0), session(1)],
      kind: 'separate',
      openRun: async (i: number) => ({
        id: `r${i}_cala`,
        sink,
        folder: `runs/r${i}_cala`,
        project: 'p-1',
      }),
      locationLabel: '',
    });
    await vi.waitFor(() => expect(pipeline.status()).toBe('running'));
  };
  /** Answer the outstanding steps with two batches, then every one left with `done`. */
  const finishFrames = async () => {
    for (let start = 0; start < 16 && steps.length > 0; start += 8) {
      steps.shift()!.resolve(stepBatch(start, 8));
      await flush();
    }
    while (steps.length > 0) {
      steps.shift()!.resolve({ kind: 'done' });
      await flush();
    }
  };
  /** What a stopped plan must show for a slow-worker failure with `message`. */
  const expectStopped = async (message: string) => {
    const cause = `Cell discovery failed: ${message}`;
    expect(pipeline.status()).toBe('error');
    expect(pipeline.error()).toBe(cause);
    await vi.waitFor(() => expect(multi.stopped()).not.toBeNull());
    expect(multi.action().kind).toBe('stopped');
    expect(multi.stopped()).toBe(`Discover stopped with an error: ${cause}`);
    const files = runFiles();
    expect(files.map((f) => f.run.status)).toEqual(['planned', 'stopped']);
    expect(files.at(-1).run.stopped).toBe(`Discover stopped with an error: ${cause}`);
    // The run file's session entry says it failed, and why.
    expect(files.at(-1).results).toHaveLength(1);
    expect(files.at(-1).results[0]).toMatchObject({ stream: 'day0/scope', status: 'failed' });
    expect(files.at(-1).results[0].note).toContain(message);
    expect(multi.records()[0]).toMatchObject({ status: 'failed' });
    expect(multi.records()[0].note).toContain(message);
    const errors = history.events().ofKind('error');
    expect(errors).toHaveLength(1);
    expect(errors[0].detail).toBe(cause);
    // The plan does not go on to the next session.
    expect(openOne.mock.calls).toEqual([[0]]);
  };
  return {
    start,
    finishFrames,
    expectStopped,
    slowWorker,
    cells: () => cells,
    pipeline: () => pipeline,
    history,
    multi: () => multi,
    sessionOf: () => cells.session(),
    dispose,
  };
}

describe('a slow-worker failure ends the run', () => {
  it('a caught throw mid-Discover stops the run, and the frames that still finish do not end it', async () => {
    const h = harness();
    await h.start();
    h.slowWorker.post({ type: 'status', session: h.sessionOf(), status: status(8) });
    h.slowWorker.post({ type: 'error', session: h.sessionOf(), message: 'wasm trap' });
    // The frames already asked for still answer, the last with `done`.
    await h.finishFrames();
    await h.expectStopped('wasm trap');
    h.dispose();
  });

  it('a crash before the first status says the worker failed, not that no cells were found', async () => {
    const h = harness({ discoverOnly: true });
    await h.start();
    h.slowWorker.crash('out of memory');
    await h.finishFrames();
    expect(h.cells().status()).toBeNull();
    await h.expectStopped('out of memory');
    h.dispose();
  });

  it('a failure after the last frame, before the final library, stops the run', async () => {
    const h = harness();
    await h.start();
    h.slowWorker.post({ type: 'status', session: h.sessionOf(), status: status(8) });
    await h.finishFrames();
    // Discover's frames are done; the run waits for the final library.
    expect(h.pipeline().status()).toBe('done');
    expect(h.multi().action().kind).toBe('wait');
    h.slowWorker.post({ type: 'error', session: h.sessionOf(), message: 'settle failed' });
    await h.expectStopped('settle failed');
    h.dispose();
  });

  it('an error once the final library is in does not touch the finished Discover', async () => {
    const h = harness();
    await h.start();
    await h.finishFrames();
    h.slowWorker.post({
      type: 'status',
      session: h.sessionOf(),
      status: { ...status(16), final: true },
    });
    expect(h.pipeline().status()).toBe('done');
    h.slowWorker.post({ type: 'error', session: h.sessionOf(), message: 'late' });
    expect(h.pipeline().error()).toBeNull();
    expect(h.history.events().ofKind('error')).toHaveLength(0);
    h.dispose();
  });
});
