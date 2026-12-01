import { createRoot, createSignal } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { createMultiRun, type MultiRunDeps, type PlannedSession } from '../lib/multi-run.ts';
import type { QcSnapshot } from '../lib/qc.ts';
import type { QcBasis } from '../lib/qc-view.ts';
import type { StageActivity, StageName, StageRun } from '../lib/run-stages.ts';
import type { FrameSourceInfo } from '../lib/frame-source.ts';
import type { ResultsSink } from '../lib/session-export.ts';
import type { ExportInput } from '../lib/export.ts';

/**
 * The automatic multi-session run, driven by fake stage stores that finish
 * every stage a tick after it starts: which stages it asks for, for each mode
 * (every plan is Discover, then Extract), and the run files it writes.
 */
const INFO = { frameCount: 100, fps: 20, sessions: undefined } as unknown as FrameSourceInfo;

function session(i: number, info: FrameSourceInfo = INFO): PlannedSession {
  return {
    candidate: { name: `s${i}`, dir: `s${i}`, entries: [] } as never,
    info,
    error: null,
    startMs: i,
    resultsPath: `s${i}`,
    stream: `day${i}/scope`,
  };
}

/** A results sink that discards everything, but for what `over` replaces. */
const sinkWith = (over: Partial<ResultsSink> = {}): ResultsSink =>
  ({
    root: 'r',
    writeFile: async () => {},
    writeText: async () => {},
    finish: async () => {},
    ...over,
  }) as unknown as ResultsSink;

const sink = sinkWith();

function harness(
  mode: 'joint' | 'separate',
  n = 3,
  opts: {
    sink?: (run: number) => ResultsSink;
    runRecord?: (
      kind: string,
      sessionIndex?: number,
      qcBasis?: QcBasis | null,
    ) => Record<string, unknown>;
    /** The app's per-session QC (omit: the export's own). */
    sessionQc?: MultiRunDeps['sessionQc'];
    /**
     * As the app does: a new Discover leaves the Extract store as it was (its last outcome
     * stays until Extract runs again), and a session takes a while to open.
     */
    appLike?: boolean;
    /** Extract is refused before it starts: `error`, with no stage log entry (as the app's). */
    extractRefused?: boolean;
    /** Separate: opening this session rejects (an unreadable folder). */
    openFails?: number;
    /** Each session's recording as probed (omit: `INFO`). */
    info?: FrameSourceInfo;
    /** The run's rate in force, the export's `fps` as the app gives it (omit: 20). */
    runFps?: number;
    /** The run's `time.fps_override` (omit: the dep is absent). */
    fpsOverride?: number | null;
    /** Discover never ends on its own (the test leaves or cancels it). */
    discoverStays?: boolean;
  } = {},
) {
  const info = opts.info ?? INFO;
  const [discover, setDiscover] = createSignal<StageActivity>('idle');
  const [extract, setExtract] = createSignal<StageActivity>('idle');
  const [runs, setRuns] = createSignal<readonly StageRun[]>([]);
  const order: StageName[] = [];
  const begin = (stage: StageName, set: (a: StageActivity) => void) => {
    order.push(stage);
    set('running');
    setRuns([
      ...runs(),
      {
        stage,
        index: runs().filter((r) => r.stage === stage).length + 1,
        startedAt: 'a',
        endedAt: null,
        outcome: 'running',
        frames: 100,
        cells: 3,
        libraryVersion: 1,
      },
    ]);
    if (stage === 'discover' && opts.discoverStays) return;
    setTimeout(() => {
      set('done');
      setRuns(runs().map((r) => (r.outcome === 'running' ? { ...r, outcome: 'done' } : r)));
    }, 0);
  };
  const startDiscover = () => {
    // A new Discover starts the stage log over, as the app does.
    setRuns([]);
    if (!opts.appLike) setExtract('idle');
    begin('discover', setDiscover);
  };
  const availability = (): Record<StageName, string | null> => {
    const busy = [discover(), extract()].includes('running');
    const why = busy ? 'busy' : discover() !== 'done' ? 'after Discover' : null;
    return { discover: null, extract: why };
  };
  let multi!: ReturnType<typeof createMultiRun>;
  const dispose = createRoot((d) => {
    multi = createMultiRun({
      // As the pipeline does: the run file before the first frame, then Discover.
      openJoint: async () => {
        await multi.beforeFrames();
        startDiscover();
      },
      openOne: async (_s, i) => {
        if (i === opts.openFails) throw new Error(`s${i}: the folder cannot be read`);
        if (opts.appLike) await new Promise((r) => setTimeout(r, 5));
        await multi.beforeFrames();
        startDiscover();
      },
      stages: () => ({
        discover: discover(),
        extract: extract(),
        availability: availability(),
        runs: runs(),
      }),
      runExtract: () =>
        opts.extractRefused
          ? setTimeout(() => setExtract('error'), 0)
          : begin('extract', setExtract),
      exportInput: () =>
        ({
          result: { frames: 100, ids: new Uint32Array(3), version: 1 },
          fps: opts.runFps ?? 20,
          qc: null,
          qcBasis: null,
        }) as unknown as ExportInput,
      info: () => info,
      ...(opts.fpsOverride !== undefined ? { fpsOverride: () => opts.fpsOverride ?? null } : {}),
      ...(opts.runRecord ? { runRecord: opts.runRecord } : {}),
      ...(opts.sessionQc ? { sessionQc: opts.sessionQc } : {}),
      version: 'test',
    });
    return d;
  });
  const done = async () => {
    await vi.waitFor(() => expect(multi.finished() || multi.stopped() !== null).toBe(true), {
      timeout: 2000,
    });
    return order;
  };
  const start = () =>
    multi.start({
      sessions: Array.from({ length: n }, (_, i) => session(i, info)),
      kind: mode,
      openRun: async (i: number) => ({
        id: `r${i}_cala`,
        sink: opts.sink?.(i) ?? sink,
        folder: `runs/r${i}_cala`,
        project: 'p-1',
      }),
      planRef: (i: number) => ({ id: 'plan', step: String.fromCharCode(97 + i), kind: mode }),
      locationLabel: '',
    });
  return { multi, start, done, dispose, setDiscover };
}

describe('multi-session run stages', () => {
  it.each([
    ['joint', ['discover', 'extract']],
    ['separate', ['discover', 'extract', 'discover', 'extract', 'discover', 'extract']],
  ] as const)('%s runs Discover then Extract, never a Refine', async (mode, expected) => {
    const h = harness(mode);
    await h.start();
    expect(await h.done()).toEqual(expected);
    expect(h.multi.stopped()).toBeNull();
    h.dispose();
  });
});

describe('run files', () => {
  /** Every text each run's sink got, in order, by run. */
  const recording = () => {
    const texts = new Map<number, { path: string; text: string }[]>();
    const sinkFor = (i: number) =>
      sinkWith({
        writeText: async (path: string, text: string) => {
          texts.set(i, [...(texts.get(i) ?? []), { path, text }]);
        },
      });
    const runFiles = (i: number) =>
      (texts.get(i) ?? [])
        .filter((t) => t.path === 'calab-run.json')
        .map((t) => JSON.parse(t.text));
    return { texts, sinkFor, runFiles };
  };
  const record = (kind: string, index?: number) => ({
    record_version: 2,
    software: { app_version: 'v9', git_commit: 'abc', engine_version: '1.0' },
    params: {
      fingerprint: 'sha256:x',
      values: { a: 1 },
      requested: { a: 1 },
      sources: { '/a': 'ui' },
      ignored: ['/b'],
      context: { fps: 20 },
    },
    stages: [{ stage: 'discover', outcome: 'done' }],
    input: { live: false },
    settings: { mode: kind, index: index ?? null },
  });

  it('a Joint run is one run: planned before its first frame, then running, then finished', async () => {
    const r = recording();
    const h = harness('joint', 2, { sink: r.sinkFor, runRecord: record });
    await h.start();
    await h.done();
    const files = r.runFiles(0);
    expect(files.map((f) => f.run.status)).toEqual(['planned', 'running', 'finished']);
    expect(r.texts.has(1)).toBe(false);
    const last = files[2];
    expect(last.run).toMatchObject({
      id: 'r0_cala',
      app: 'cala',
      app_version: 'v9',
      project: 'p-1',
      plan: { id: 'plan', step: 'a', kind: 'joint' },
    });
    expect(
      last.inputs.map((i: { stream: string; start_frame: number }) => [i.stream, i.start_frame]),
    ).toEqual([
      ['day0/scope', 0],
      ['day1/scope', 100],
    ]);
    // The record is folded in: params -> config, the rest -> record (no format string of its own).
    expect(last.config).toMatchObject({
      requested: { a: 1 },
      sources: { '/a': 'ui' },
      ignored: ['/b'],
      resolved: { a: 1 },
      fingerprint: 'sha256:x',
    });
    expect(last.record).toMatchObject({
      record_version: 2,
      settings: { mode: 'joint' },
      params: { context: { fps: 20 } },
    });
    expect(last.record.input).toBeUndefined();
    expect(
      last.results.map((x: { status: string; path: string; id_space: string }) => [
        x.status,
        x.path,
        x.id_space,
      ]),
    ).toEqual([
      ['written', 's0/cala-export.npz', 'cala:r0_cala'],
      ['written', 's1/cala-export.npz', 'cala:r0_cala'],
    ]);
    h.dispose();
  });

  it('a later session that fails to open stops the run with its cause', async () => {
    const r = recording();
    const h = harness('separate', 3, { sink: r.sinkFor, runRecord: record, openFails: 1 });
    await h.start();
    // Only the first session ran: no Discover was started for the one that did not open.
    expect(await h.done()).toEqual(['discover', 'extract']);
    expect(h.multi.stopped()).toBe('s1: the folder cannot be read');
    expect(h.multi.records()[1]).toMatchObject({
      status: 'failed',
      note: 's1: the folder cannot be read',
    });
    await vi.waitFor(() => expect(r.runFiles(1).at(-1)?.run.status).toBe('stopped'));
    expect(r.runFiles(0).at(-1).run.status).toBe('finished');
    h.dispose();
  });

  it('a first session that fails to open stops the run instead of rejecting', async () => {
    const h = harness('separate', 2, { openFails: 0 });
    await expect(h.start()).resolves.toBeUndefined();
    expect(h.multi.stopped()).toBe('s0: the folder cannot be read');
    h.dispose();
  });

  it('a finished one-session run started again is a new run, written in full', async () => {
    const r = recording();
    const h = harness('separate', 1, { sink: r.sinkFor, runRecord: record, appLike: true });
    await h.start();
    await h.done();
    // Restart after the run ended: the same plan again, without leaving it first.
    await h.start();
    expect(h.multi.finished()).toBe(false);
    await h.done();
    expect(r.runFiles(0).map((f) => f.run.status)).toEqual([
      'planned',
      'running',
      'finished',
      'planned',
      'running',
      'finished',
    ]);
    h.dispose();
  });

  it('Separate sessions are one run each, with a run file of their own', async () => {
    const r = recording();
    const h = harness('separate', 2, { sink: r.sinkFor, runRecord: record });
    await h.start();
    await h.done();
    for (const i of [0, 1]) {
      const files = r.runFiles(i);
      expect(files.map((f) => f.run.status)).toEqual(['planned', 'running', 'finished']);
      expect(files[2].run.plan.step).toBe(String.fromCharCode(97 + i));
      expect(files[2].results).toHaveLength(1);
      expect(files[2].results[0]).toMatchObject({
        stream: `day${i}/scope`,
        id_space: `cala:r${i}_cala`,
        cells: 3,
      });
      expect(files[2].record.settings.index).toBe(i);
    }
    h.dispose();
  });

  it('hands each export the run file as it is when written', async () => {
    const got: unknown[] = [];
    const s = sinkWith({
      writeFile: async (
        _p: string,
        write: (b: { write: (c: Uint8Array) => Promise<void> }) => Promise<void>,
      ) => {
        await write({ write: async () => {} });
      },
    });
    const writeSpy = vi
      .spyOn(await import('../lib/export.ts'), 'writeCalaExport')
      .mockImplementation(async (input) => {
        got.push(input.runFile);
      });
    const h = harness('joint', 2, { sink: () => s, runRecord: record });
    await h.start();
    await h.done();
    expect(got).toHaveLength(2);
    expect(got[0]).toMatchObject({ format: 'calab-run', run: { status: 'running' } });
    // Each copy shows its own session written; a session not yet on disk is not.
    const paths = (doc: unknown) =>
      (doc as { results: { status: string; path: string | null }[] }).results.map((x) => [
        x.status,
        x.path,
      ]);
    expect(paths(got[0])).toEqual([
      ['written', 's0/cala-export.npz'],
      ['pending', null],
    ]);
    expect(paths(got[1])).toEqual([
      ['written', 's0/cala-export.npz'],
      ['written', 's1/cala-export.npz'],
    ]);
    writeSpy.mockRestore();
    h.dispose();
  });

  it("writes each session's own QC with its basis, and the record says which QC the files carry", async () => {
    const got: ExportInput[] = [];
    const s = sinkWith({
      writeFile: async (
        _p: string,
        write: (b: { write: (c: Uint8Array) => Promise<void> }) => Promise<void>,
      ) => {
        await write({ write: async () => {} });
      },
    });
    const writeSpy = vi
      .spyOn(await import('../lib/export.ts'), 'writeCalaExport')
      .mockImplementation(async (input) => {
        got.push(input);
      });
    const snap = { byId: new Map() } as unknown as QcSnapshot;
    const h = harness('joint', 2, {
      sink: () => s,
      runRecord: (kind, index, qcBasis) => ({
        ...record(kind, index),
        ...(qcBasis !== undefined ? { qc_basis: qcBasis } : {}),
      }),
      sessionQc: async () => ({ qc: snap, basis: 'extract' }),
    });
    await h.start();
    await h.done();
    expect(got.map((i) => [i.qc, i.qcBasis])).toEqual([
      [snap, 'extract'],
      [snap, 'extract'],
    ]);
    expect(got[0].runFile?.record).toMatchObject({ qc_basis: 'extract' });
    writeSpy.mockRestore();
    h.dispose();
  });

  describe('the frame rate override', () => {
    /** A Joint run of two sessions whose files give `detected`, run at `override`. */
    async function runAt(detected: number | null, override: number) {
      const exports: ExportInput[] = [];
      const qcFps: number[] = [];
      const texts: { path: string; text: string }[] = [];
      const s = sinkWith({
        writeFile: async (
          _p: string,
          write: (b: { write: (c: Uint8Array) => Promise<void> }) => Promise<void>,
        ) => {
          await write({ write: async () => {} });
        },
        writeText: async (path: string, text: string) => {
          texts.push({ path, text });
        },
      });
      const writeSpy = vi
        .spyOn(await import('../lib/export.ts'), 'writeCalaExport')
        .mockImplementation(async (input) => {
          exports.push(input);
        });
      const h = harness('joint', 2, {
        sink: () => s,
        info: {
          ...INFO,
          fps: detected,
          fpsSource: detected === null ? 'none' : 'timestamps',
        } as FrameSourceInfo,
        // The app's export fps is the engine's rate, which the override already is.
        runFps: override,
        fpsOverride: override,
        runRecord: (kind, index) => {
          const r = record(kind, index);
          return {
            ...r,
            params: {
              ...r.params,
              values: { time: { fps_override: override } },
              context: { fps: detected },
            },
          };
        },
        sessionQc: async (_range, fps) => {
          qcFps.push(fps);
          return null;
        },
      });
      await h.start();
      await h.done();
      writeSpy.mockRestore();
      h.dispose();
      const runFile = JSON.parse(texts.filter((t) => t.path === 'calab-run.json').at(-1)!.text);
      return { exports, qcFps, runFile };
    }

    it('replaces a detected rate in the exports, their QC and the run file', async () => {
      const { exports, qcFps, runFile } = await runAt(19.79, 30);
      expect(exports.map((e) => e.fps)).toEqual([30, 30]);
      expect(qcFps).toEqual([30, 30]);
      // The run file keeps what the files said, and records the rate in force with its source.
      expect(runFile.inputs.map((i: { fps: unknown }) => i.fps)).toEqual([
        { value: 19.79, source: 'timestamps' },
        { value: 19.79, source: 'timestamps' },
      ]);
      expect(runFile.derived).toEqual({
        '/time/fps': { value: 30, source: 'override', method: '/time/fps_override' },
      });
      expect(exports[0].runFile?.derived).toEqual(runFile.derived);
    });

    it('gives the rate when the files have none', async () => {
      const { exports, qcFps, runFile } = await runAt(null, 25);
      expect(exports.map((e) => e.fps)).toEqual([25, 25]);
      expect(qcFps).toEqual([25, 25]);
      expect(runFile.inputs[0].fps).toEqual({ value: null, source: 'none' });
      expect(runFile.derived).toEqual({
        '/time/fps': { value: 25, source: 'override', method: '/time/fps_override' },
      });
    });
  });

  it('switching Separate sessions neither reuses the last Extract nor writes a run file twice', async () => {
    const r = recording();
    const h = harness('separate', 3, { sink: r.sinkFor, runRecord: record, appLike: true });
    await h.start();
    // Each session runs its own Extract, though the Extract store still says `done`.
    expect(await h.done()).toEqual([
      'discover',
      'extract',
      'discover',
      'extract',
      'discover',
      'extract',
    ]);
    for (const i of [0, 1, 2])
      expect(r.runFiles(i).map((f) => f.run.status)).toEqual(['planned', 'running', 'finished']);
    h.dispose();
  });

  describe('a failed export', () => {
    /** A sink that records run files and fails the export of session `failAt`'s folder. */
    const failing = (failAt: number) => {
      const r = recording();
      const files: string[] = [];
      const sinkFor = (i: number) => ({
        ...r.sinkFor(i),
        writeFile: async (path: string) => {
          if (path.startsWith(`s${failAt}/`)) throw new Error('Quota exceeded.');
          files.push(path);
        },
      });
      return { ...r, files, sinkFor };
    };
    type Result = { stream: string; status: string; path: string | null; note?: string };
    const results = (doc: { results: Result[] }) =>
      doc.results.map((x) => [x.stream, x.status, x.path, x.note ?? null]);

    it('Joint: the sessions on disk are written, the failing one and those after it failed', async () => {
      const f = failing(1);
      const h = harness('joint', 3, { sink: f.sinkFor, runRecord: record });
      await h.start();
      await h.done();
      expect(h.multi.stopped()).toBe('Quota exceeded.');
      expect(f.files).toEqual(['s0/cala-export.npz']);
      const last = f.runFiles(0).at(-1);
      expect(last.run).toMatchObject({ status: 'stopped', stopped: 'Quota exceeded.' });
      expect(results(last)).toEqual([
        ['day0/scope', 'written', 's0/cala-export.npz', null],
        ['day1/scope', 'failed', null, 'Quota exceeded.'],
        ['day2/scope', 'failed', null, 'Quota exceeded.'],
      ]);
      expect(last.results.map((x: { cells: number | null }) => x.cells)).toEqual([3, null, null]);
      // What the Sessions panel shows.
      expect(h.multi.statusText()).toBe('Stopped: Quota exceeded.');
      expect(h.multi.records().map((x) => [x.status, x.note ?? null])).toEqual([
        ['written', null],
        ['failed', 'Quota exceeded.'],
        ['failed', 'Quota exceeded.'],
      ]);
      h.dispose();
    });

    it('Separate: the failing session is failed; the sessions before it stay written', async () => {
      const f = failing(1);
      const h = harness('separate', 3, { sink: f.sinkFor, runRecord: record });
      await h.start();
      await h.done();
      expect(h.multi.stopped()).toBe('Quota exceeded.');
      expect(results(f.runFiles(0).at(-1))).toEqual([
        ['day0/scope', 'written', 's0/cala-export.npz', null],
      ]);
      const last = f.runFiles(1).at(-1);
      expect(last.run.status).toBe('stopped');
      expect(results(last)).toEqual([['day1/scope', 'failed', null, 'Quota exceeded.']]);
      expect(last.results[0]).toMatchObject({ cells: null, library_version: null, created: null });
      expect(f.texts.has(2)).toBe(false);
      expect(h.multi.statusText()).toBe('Stopped: Quota exceeded.');
      expect(h.multi.records().map((x) => [x.status, x.note ?? null])).toEqual([
        ['written', null],
        ['failed', 'Quota exceeded.'],
        ['pending', null],
      ]);
      h.dispose();
    });
  });

  it('a project update that fails is kept as the progress error, and the run goes on', async () => {
    const h = harness('separate', 1);
    const onProgress = vi.fn(async () => {
      throw new Error('Index locked.');
    });
    await h.multi.start({
      sessions: [session(0)],
      kind: 'separate',
      openRun: async () => ({ id: 'r0_cala', sink, folder: 'runs/r0_cala', project: 'p-1' }),
      locationLabel: '',
      onProgress,
    });
    await h.done();
    expect(h.multi.finished()).toBe(true);
    expect(h.multi.progressError()).toBe('Index locked.');
    h.dispose();
  });

  it('a stopped run hands its sink over (a zip is offered), and a failing hand-over is reported', async () => {
    const finished: number[] = [];
    const h = harness('separate', 2, {
      sink: (i) =>
        sinkWith({
          finish: async () => {
            finished.push(i);
            if (i === 0) throw new Error('Download blocked.');
          },
        }),
      runRecord: record,
      appLike: true,
      extractRefused: true,
    });
    await h.start();
    await h.done();
    expect(h.multi.stopped()).toBe('Extract stopped with an error.');
    await vi.waitFor(() => expect(finished).toEqual([0]));
    expect(h.multi.progressError()).toBe('Download blocked.');
    h.dispose();
  });

  it.each([
    ['as it runs', false],
    ['after the pipeline cancelled Discover', true],
  ])('a run left mid-Discover (Back to project) writes stopped, %s', async (_, cancelledFirst) => {
    const r = recording();
    const h = harness('separate', 1, { sink: r.sinkFor, runRecord: record, discoverStays: true });
    await h.start();
    await vi.waitFor(() => expect(r.runFiles(0).map((f) => f.run.status)).toEqual(['planned']));
    // As backToProject does: the pipeline stops first, then the runner is left.
    if (cancelledFirst) h.setDiscover('cancelled');
    h.multi.stop();
    await vi.waitFor(() => expect(r.runFiles(0).at(-1)?.run.status).toBe('stopped'));
    expect(r.runFiles(0)[0].run.status).toBe('planned');
    h.dispose();
  });

  it('an Extract refused before it starts stops the run, and its file says so', async () => {
    const r = recording();
    const h = harness('separate', 2, {
      sink: r.sinkFor,
      runRecord: record,
      appLike: true,
      extractRefused: true,
    });
    await h.start();
    await h.done();
    expect(h.multi.stopped()).toBe('Extract stopped with an error.');
    expect(r.runFiles(0).map((f) => f.run.status)).toEqual(['planned', 'stopped']);
    expect(r.texts.has(1)).toBe(false);
    h.dispose();
  });
});
