import { VISIT_RATE, VisitRateTracker } from '../lib/visit-rate.ts';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildRunRecord,
  EXTRACT_SKIPPED_STAGE,
  keepRecord,
  achievedFps,
  browserInfo,
  gatherRunRecord,
  machineContext,
  resetRunRecordContext,
  motionChoiceRecord,
  repeatableResult,
  RunTrace,
  settingsFromRecord,
  thinOldest,
  type WorkSample,
  type RunRecordInput,
  type RunRecordSources,
} from '../lib/run-provenance.ts';
import type { StageRun } from '../lib/run-stages.ts';
import { DEFAULT_RUN, runAtPlayback } from './params-fixtures.ts';
import { VISIT_APPLY_LAG_FRAMES, VISIT_SLOTS } from '../lib/apply-barrier.ts';
import { DEV_PAGE_FLAGS, KNOWN_FLAGS, urlFlags } from '../lib/page-flags.ts';

/** A loosely typed JSON document, for reading the record in assertions. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>;

const stage: StageRun = {
  stage: 'discover',
  index: 1,
  startedAt: '2026-11-22T10:00:00.000Z',
  endedAt: '2026-11-22T10:05:00.000Z',
  outcome: 'done',
  frames: 6000,
  cells: 40,
  libraryVersion: 9,
  lookback: true,
};

function input(over: Partial<RunRecordInput> = {}): RunRecordInput {
  return {
    createdAt: '2026-11-22T10:10:00.000Z',
    appVersion: '2.20.0',
    commit: 'abc123',
    gitDirty: false,
    engineVersion: '0.1.0',
    search:
      '?debug&lookback&csettle=yield4&csrate=1&pacefps=30&lbpool=2&needfirst&smooth=0&live=ws://10.0.0.5:9000&x=1',
    settings: { lookback: true, flat_field: true },
    input: {
      label: 'rec',
      live: false,
      frames: 6000,
      fps: 30,
      width: 10,
      height: 8,
      processed_width: 10,
      processed_height: 8,
      bitDepth: 8,
      files: [{ position: 0, name: '0.avi', frames: 6000, size: 1234 }],
      sessions: [],
      timestamp_rows: 6000,
      warnings: [],
      frame_times_fallback: [],
      mode: null,
      session_index: null,
      fps_source: 'metadata',
    },
    runtime: {
      motion_backend: 'webgpu',
      motion_choice: null,
      flat_field: { enabled: true, reused_from_cache: false, key_source: 'folder' },
    },
    stages: [stage],
    settle: {
      fed: 900,
      planned: 1800,
      recording: 6000,
      stopped_by_user: true,
      done: true,
      source: 'factors',
      workers: 2,
      engine: 'window',
      windows: { projected: 1, rebuilt: 1, cropPx: 5, refines: 1, sweeps: 3, sweepsPlanned: 4 },
      visits: {
        rate: 0.4,
        handed: 360,
        paidAtEnd: 3,
        unpaid: 0,
        owedMax: 9,
        holds: 2,
        heldMs: 1500,
        starved: 1,
        finalRound: 120,
      },
    },
    settleTimes: { started_at: 'a', ended_at: 'b' },
    targetSpeed: [{ at: 't0', frame: 0, fps: 30, source: 'run start' }],
    work: { pool: 3, visit_workers: 4 },
    achievedFps: 29.5,
    machine: machineContext(),
    ...over,
  };
}

describe('urlFlags', () => {
  it('records known flags, their effect, and only the names of others', () => {
    const f = urlFlags(input().search);
    expect(f.debug).toBe(true);
    expect(f.flags.csettle).toEqual({ value: 'yield4', in_effect: false });
    expect(f.flags.pacefps).toEqual({ value: '30', in_effect: true });
    expect(f.flags.lbpool.value).toBe('2');
    expect(f.flags.needfirst).toEqual({ value: '', in_effect: false });
    expect(f.flags.live).toEqual({ value: '(redacted)', in_effect: true });
    expect(f.other_flags).toEqual(['x']);
    expect(JSON.stringify(f)).not.toContain('10.0.0.5');
  });

  it('marks debug-only flags as not in effect without ?debug', () => {
    const f = urlFlags('?pacefps=30&lookback=0');
    expect(f.debug).toBe(false);
    expect(f.flags.pacefps.in_effect).toBe(false);
    // Look-back is on by default: only `lookback=0` (off) changes anything.
    expect(f.flags.lookback.in_effect).toBe(true);
    expect(urlFlags('?lookback').flags.lookback.in_effect).toBe(false);
  });
});

describe('buildRunRecord', () => {
  it('has the versioned layout with every block', () => {
    const r = buildRunRecord(input()) as Rec;
    expect('format' in r).toBe(false);
    expect(r.record_version).toBe(2);
    expect(r.software).toMatchObject({
      app: 'cala',
      app_version: '2.20.0',
      git_commit: 'abc123',
      engine_version: '0.1.0',
    });
    expect(r.settings).toEqual({ lookback: true, flat_field: true });
    expect(r.input.files).toEqual([{ position: 0, name: '0.avi', frames: 6000, size: 1234 }]);
    expect(r.software.git_dirty).toBe(false);
    expect(r.runtime.motion_backend).toBe('webgpu');
    expect(r.stages[0]).toMatchObject({
      stage: 'discover',
      started_at: stage.startedAt,
      ended_at: stage.endedAt,
    });
    expect(r.final_settle).toEqual({
      frames_fed: 900,
      frames_planned: 1800,
      recording_frames: 6000,
      stopped_early_by_user: true,
      done: true,
      source: 'factors',
      lookback_workers: 2,
      engine: 'window',
      windows_projected: 1,
      windows_rebuilt: 1,
      crop_px: 5,
      window_sweeps: 3,
      window_sweeps_planned: 4,
      // The window engine has no visit rate.
      visit_rate: null,
      visits: {
        handed_out: 360,
        per_frame: 0.4,
        paid_at_end: 3,
        unpaid: 0,
        owed_max: 9,
        holds: 2,
        held_s: 1.5,
        starved: 1,
        final_round: 120,
      },
      started_at: 'a',
      ended_at: 'b',
    });
    expect(r.target_speed.changes).toEqual([{ at: 't0', frame: 0, fps: 30, source: 'run start' }]);
    expect(r.work).toMatchObject({ pool: 3, achieved_fps: 29.5 });
    expect(r.work).not.toHaveProperty('cap');
    expect(r.work).not.toHaveProperty('cap_changes');
    expect(r.work).not.toHaveProperty('governor');
    expect(r.machine).toHaveProperty('hardware_concurrency');
  });

  it('has no slots block', () => {
    expect(buildRunRecord(input()) as Rec).not.toHaveProperty('slots');
  });

  it('says plainly when no settle ran', () => {
    const r = buildRunRecord(
      input({ settle: null, settleTimes: { started_at: null, ended_at: null } }),
    ) as Rec;
    expect(r.final_settle.frames_fed).toBeNull();
    expect(r.final_settle.done).toBe(false);
  });

  it('survives a JSON round trip and holds no address', () => {
    const r = buildRunRecord(input());
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
    expect(JSON.stringify(r)).not.toMatch(/\d+\.\d+\.\d+\.\d+:\d+/);
  });
});

describe('RunTrace', () => {
  it('time-stamps target speed changes, skipping repeats', () => {
    let n = 0;
    const t = new RunTrace(() => new Date(Date.UTC(2026, 10, 22, 10, 0, n++)));
    t.noteTargetSpeed(30, 0, 'run start');
    t.noteTargetSpeed(30, 5, 'setting');
    t.noteTargetSpeed(0, 100, 'setting');
    expect(t.targetSpeedChanges().map((c) => [c.fps, c.frame, c.source])).toEqual([
      [30, 0, 'run start'],
      [0, 100, 'setting'],
    ]);
    expect(t.targetSpeedChanges()[0].at).toBe('2026-11-22T10:00:00.000Z');
    t.reset();
    expect(t.targetSpeedChanges()).toEqual([]);
  });

  it('stamps the settle start once and its end once', () => {
    let n = 0;
    const t = new RunTrace(() => new Date(Date.UTC(2026, 10, 22, 10, 0, n++)));
    t.noteSettle({ running: true, done: false });
    t.noteSettle({ running: true, done: false });
    t.noteSettle({ running: false, done: true });
    t.noteSettle({ running: false, done: true });
    expect(t.settleTimes()).toEqual({
      started_at: '2026-11-22T10:00:00.000Z',
      ended_at: '2026-11-22T10:00:01.000Z',
    });
  });
});

const gatherSources = (): RunRecordSources => ({
  appVersion: 'dev',
  commit: null,
  gitDirty: true,
  engineVersion: '0.1.0',
  search: '?lookback',
  trace: new RunTrace(),
  pipeline: {
    flatEnabled: () => true,
    discover: () => true,
    residual: () => false,
    lookbackRun: () => true,
    finalSettleLevel: () => 'standard',
    lookbackLevel: () => 'thorough',
    lookbackRate: () => 2,
    paceFps: () => 0,
    smoothPlayback: () => true,
    motionBackend: () => 'wasm-off',
    flatField: () => ({ reused: true, keySource: 'device' }),
  },
  slowStatus: () => ({
    lookback: {
      settle: { fed: 10, total: 20, recording: 100, stopped: false, done: false },
      settling: true,
    },
  }),
  stageRuns: () => [stage],
  info: () => ({
    frameCount: 100,
    fps: 20,
    width: 4,
    height: 4,
    bitDepth: 8,
    files: [{ name: 'a.avi', frames: 100 }],
    sessions: [{ index: 0, name: 's0', startFrame: 0, frameCount: 100, fps: 20 }],
  }),
  label: () => 'rec',
  fileSizes: () => new Map([['a.avi', 99]]),
  sessionFiles: () => [],
  lookbackPoolSize: () => 1,
  visitWorkers: () => 3,
});

describe('gatherRunRecord', () => {
  beforeEach(() => resetRunRecordContext());

  it('states the point-spread σ in force and whether a preset, an override or the V4 scale set it', () => {
    const run = (psf: { px: number; um: number | null; source: string }) =>
      ({
        json: '{}',
        params: DEFAULT_RUN.params,
        context: { fps: 20, frame: [752, 480] },
        fingerprint: 'f',
        engine: { cell_diameter: { px: 16, source: 'optics', um_per_px: 1 }, psf_sigma: psf },
      }) as never;
    const psfOf = (psf: { px: number; um: number | null; source: string }, tag?: string) =>
      (
        gatherRunRecord({
          ...gatherSources(),
          params: () => run(psf),
          request: () => ({
            requested: {},
            sources: (tag ? { '/scales/psf_sigma_um': tag } : {}) as Record<string, string>,
            overridden: {},
          }),
        }) as Rec
      ).params.psf_sigma;
    const um = { px: 2.5, um: 2.5, source: 'um' };
    expect(psfOf(um, 'preset:miniscope-v3')).toEqual({
      px: 2.5,
      um: 2.5,
      source: 'preset',
      set_by: 'preset:miniscope-v3',
    });
    expect(psfOf(um, 'detected:miniscope-v3').source).toBe('preset');
    expect(psfOf(um, 'ui').source).toBe('override');
    expect(psfOf({ px: 1.5, um: 2.4, source: 'scaled' })).toEqual({
      px: 1.5,
      um: 2.4,
      source: 'scaled',
      set_by: null,
    });
  });
  const sources = gatherSources;

  it('records whether look-back actually ran, not only the setting', () => {
    const blocked = {
      ...gatherSources(),
      pipeline: { ...gatherSources().pipeline, lookbackRun: () => false },
    };
    const r = gatherRunRecord(blocked as never) as Rec;
    expect(r.settings).toMatchObject({ lookback_ran: false });
    const ran = gatherRunRecord({
      ...gatherSources(),
      pipeline: { ...gatherSources().pipeline, lookbackRun: () => true },
    } as never) as Rec;
    expect(ran.settings).toMatchObject({ lookback_ran: true });
  });

  it("records the Look-back level and rate the run resolved, the source kind's default included", () => {
    // A recording with no level set ran at Off: rate 0.
    const off = gatherRunRecord({
      ...gatherSources(),
      pipeline: { ...gatherSources().pipeline, lookbackLevel: () => 'off', lookbackRate: () => 0 },
    } as never) as Rec;
    expect(off.settings).toMatchObject({ lookback_level: 'off', lookback_rate: 0 });
    // The look-back switch of older records is not written.
    expect(off.settings).not.toHaveProperty('lookback');
  });

  it('a frame-indexed run records its schedule, its fixed work per frame, and whether it stayed repeatable', () => {
    const run = (pipe: object, slow: object | null, counters: object | null = null) => {
      const trace = new RunTrace();
      if (counters) trace.counters = () => counters as never;
      return gatherRunRecord({
        ...gatherSources(),
        pipeline: { ...gatherSources().pipeline, repeatableRun: () => true, ...pipe },
        params: () => DEFAULT_RUN,
        slowStatus: () => slow,
        trace,
      } as never) as Rec;
    };
    // Kept at a target speed and at Max alike: the speed is never a cause.
    for (const paceFps of [() => 30, () => 0]) {
      const kept = run({ paceFps }, { repeatable: { lateLibraries: 0, lostAt: null } });
      expect(kept.settings).toMatchObject({
        schedule: 'frame-indexed',
        repeatable: true,
        repeatable_result: { repeatable: true, lost: [] },
      });
    }
    const counted = run({}, null, {
      processed: 800,
      observed: 800,
      forwardDrops: 0,
      forwardWaits: 12,
      forwardWaitMs: 3400,
      barrierWaits: 5,
      barrierWaitMs: 250,
      lookbackEarned: 1600,
      lookbackHanded: 1600,
    });
    const work = counted.work as Record<string, Record<string, unknown>>;
    expect(work.per_frame).toEqual({
      visit_rate: DEFAULT_RUN.params.discover.visit.target,
      visit_cap_ratio: 1,
      visit_slots: VISIT_SLOTS,
      lookback_rate: 2,
      lookback_lanes: 1,
      visit_apply_lag_frames: VISIT_APPLY_LAG_FRAMES,
      lookback_apply_lag_frames: 16,
      flat_apply_lag_frames: 128,
      settle_visit_slots: VISIT_SLOTS,
    });
    expect(work.realised.waits).toEqual({
      forward: { count: 12, s: 3.4 },
      barrier: { count: 5, s: 0.25 },
    });
    expect(work.realised.lookback_delivered).toEqual({
      rate: 2,
      earned: 1600,
      handed: 1600,
      discover_frames: 800,
      per_frame: 2,
    });
    // A lost barrier and a lost flat-field schedule, each with its frame.
    const lost = run(
      { paceFps: () => 30, repeatableLost: () => [{ cause: 'flat-field', frame: 2984 }] },
      { repeatable: { lateLibraries: 0, lostAt: 1200 } },
    );
    expect(lost.settings.repeatable_result).toEqual({
      repeatable: false,
      lost: [
        { cause: 'barrier', frame: 1200 },
        { cause: 'flat-field', frame: 2984 },
      ],
    });
    // Not a repeatable run: no result.
    const off = gatherRunRecord({
      ...gatherSources(),
      pipeline: { ...gatherSources().pipeline, repeatableRun: () => false },
    } as never) as Rec;
    expect(off.settings.repeatable).toBe(false);
    expect(off.settings.schedule).toBe('arrival');
    expect(off.settings.repeatable_result).toBeUndefined();
    expect((off.work as Record<string, unknown>).per_frame).toBeNull();
  });

  it("a frame-indexed run's visit_rate per frame is the target in force: the params' times the area factor", () => {
    const tracker = new VisitRateTracker('on');
    tracker.update({
      now: 1000,
      framesRead: 100,
      observed: 100,
      visits: 3,
      cappedFrames: 0,
      target: 0.0375,
      scheduleParams: [0, 0.0375, 4, 0.2, 64, 24, 2, 1, 0.0375, 0.25],
    });
    const trace = new RunTrace();
    trace.noteVisitRate(tracker.summary());
    const r = gatherRunRecord({
      ...gatherSources(),
      pipeline: { ...gatherSources().pipeline, repeatableRun: () => true },
      params: () => DEFAULT_RUN,
      slowStatus: () => null,
      trace,
    } as never) as Rec;
    expect(r.work.per_frame.visit_rate).toBe(0.0375);
    expect(r.work.visit_rate).toMatchObject({ area_factor: 0.25 });
  });

  it('repeatableResult: the speed is never a cause; late libraries and a lost barrier are', () => {
    expect(repeatableResult({ slow: null, frameWorker: [] })).toEqual({
      repeatable: true,
      lost: [],
    });
    expect(
      repeatableResult({
        slow: { lateLibraries: 2, lostAt: 800 },
        frameWorker: [{ cause: 'flat-field', frame: 960 }],
      }),
    ).toEqual({
      repeatable: false,
      lost: [
        { cause: 'barrier', frame: 800 },
        { cause: 'late-libraries', frame: null, count: 2 },
        { cause: 'flat-field', frame: 960 },
      ],
    });
  });

  it('repeatableResult: failed look-back and settle work, each with its frame', () => {
    expect(
      repeatableResult({
        slow: {
          lateLibraries: 0,
          lostAt: null,
          drops: [{ cause: 'worker-failed', frame: 904 }],
        },
        frameWorker: [],
      }),
    ).toEqual({
      repeatable: false,
      lost: [{ cause: 'worker-failed', frame: 904 }],
    });
  });

  it("records which QC the run's exports carry, null for none", () => {
    expect((gatherRunRecord(sources(), { qcBasis: 'extract' }) as Rec).qc_basis).toBe('extract');
    expect((gatherRunRecord(sources(), { qcBasis: null }) as Rec).qc_basis).toBeNull();
  });

  it('records every setting (defaults too), the input and the work shape', () => {
    const r = gatherRunRecord(sources(), {
      mode: 'joint',
      passQcOnly: true,
    }) as Rec;
    expect(r.settings).toMatchObject({
      flat_field: true,
      residual_preview: false,
      lookback_level: 'thorough',
      lookback_rate: 2,
      lookback_pool: { planned_S: 1, started_S: 0, started_at_frame: null },
      final_settle_level: 'standard',
      target_speed_fps: 0,
      playback: 'off',
      library_mode: 'joint',
      export_pass_qc_only: true,
    });
    expect(r.qc_basis).toBeUndefined();
    expect(r.input.files).toEqual([]);
    expect(r.input.sessions[0]).toMatchObject({ name: 's0', frames: 100, files: [] });
    expect(r.final_settle).toMatchObject({ frames_fed: 10, stopped_early_by_user: false });
    expect(r.work).toMatchObject({ pool: 1, visit_workers: 3, achieved_fps: 6000 / 300 });
    expect(r.work).not.toHaveProperty('governor_on');
    expect(r.settings).not.toHaveProperty('settle_during_discover');
    expect(r.settings).not.toHaveProperty('settle_yield_frames');
    expect(r.settings).not.toHaveProperty('need_first');
    expect(r.software.git_commit).toBeNull();
  });

  it('records the pool actually started', () => {
    const src = sources();
    // No pool all run.
    let r = gatherRunRecord(src) as Rec;
    expect(r.settings).toMatchObject({
      lookback_pool: { planned_S: 1, started_S: 0, started_at_frame: null },
    });
    expect(r.work).toMatchObject({ pool: 1 });
    // Started with Discover at frame 640 (`?debug&lbpoolmax`): the first start counts.
    src.trace.notePoolStart(1, 640);
    src.trace.notePoolStart(1, 900);
    r = gatherRunRecord(src) as Rec;
    expect(r.settings.lookback_pool).toEqual({
      planned_S: 1,
      started_S: 1,
      started_at_frame: 640,
      started_for: 'discover',
    });
    expect(r.work).toMatchObject({ pool: 2 });
    // A new run starts with no pool.
    src.trace.reset();
    expect((gatherRunRecord(src) as Rec).settings.lookback_pool).toMatchObject({
      started_S: 0,
      started_for: null,
    });
    // The pool starts at Discover's end, for the Final settle on the factors.
    src.trace.notePoolStart(1, 23_711, true);
    expect((gatherRunRecord(src) as Rec).settings.lookback_pool).toEqual({
      planned_S: 1,
      started_S: 1,
      started_at_frame: 23_711,
      started_for: 'final-settle',
    });
  });

  it('records the backend that ran, the flat-field source, fps source and git state', () => {
    const r = gatherRunRecord(sources()) as Rec;
    expect(r.runtime).toEqual({
      motion_backend: 'wasm-off',
      motion_choice: null,
      flat_field: { enabled: true, reused_from_cache: true, key_source: 'device' },
    });
    expect(r.software).toMatchObject({ git_dirty: true, engine_version: '0.1.0' });
  });

  it('keeps the files of each session apart when every session names them 0.avi', () => {
    const src = sources();
    src.info = () => ({
      frameCount: 200,
      fps: 20,
      width: 4,
      height: 4,
      bitDepth: 8,
      files: [
        { name: '0.avi', frames: 100 },
        { name: '0.avi', frames: 100 },
      ],
      sessions: [
        { index: 0, name: 's0', startFrame: 0, frameCount: 100, fps: 20 },
        { index: 1, name: 's1', startFrame: 100, frameCount: 100, fps: 20 },
      ],
    });
    src.sessionFiles = () => [
      [{ name: '0.avi', size: 111 }],
      [
        { name: '0.avi', size: 222 },
        { name: '1.avi', size: 333 },
      ],
    ];
    const r = gatherRunRecord(src, { mode: 'joint' }) as Rec;
    expect(r.input.sessions[0].files).toEqual([{ position: 0, name: '0.avi', size: 111 }]);
    expect(r.input.sessions[1].files).toEqual([
      { position: 0, name: '0.avi', size: 222 },
      { position: 1, name: '1.avi', size: 333 },
    ]);
  });

  it("carries a plain folder's opening warnings and timestamp rows", () => {
    const src = sources();
    const base = src.info()!;
    src.info = () => ({
      ...base,
      sessions: undefined,
      timestampCount: 90,
      warnings: [
        '1.avi is cut short: 3 of 5 frames, so every later frame shifts against the timestamps.',
      ],
    });
    const r = gatherRunRecord(src, {}) as Rec;
    expect(r.input.warnings).toEqual([
      '1.avi is cut short: 3 of 5 frames, so every later frame shifts against the timestamps.',
    ]);
    expect(r.input.timestamp_rows).toBe(90);
    // 90 rows against the sources' frames: the export's times fall back to the rate.
    expect(r.input.frame_times_fallback).toEqual([
      { session: null, timestamp_rows: 90, frames: base.frameCount, times: 'rate' },
    ]);
  });

  it("carries each session's warnings and timestamp rows apart", () => {
    const src = sources();
    const base = src.info()!;
    src.info = () => ({
      ...base,
      sessions: [
        {
          index: 0,
          name: 's0',
          startFrame: 0,
          frameCount: 50,
          fps: 20,
          timestampRows: 50,
          warnings: [],
        },
        {
          index: 1,
          name: 's1',
          startFrame: 50,
          frameCount: 50,
          fps: 20,
          timestampRows: 60,
          warnings: ['7.avi has no idx1 index; frame offsets assume a fixed stride.'],
        },
      ],
    });
    const r = gatherRunRecord(src, { mode: 'joint' }) as Rec;
    expect(r.input.sessions.map((s: { warnings: string[] }) => s.warnings)).toEqual([
      [],
      ['7.avi has no idx1 index; frame offsets assume a fixed stride.'],
    ]);
    expect(r.input.sessions.map((s: { timestamp_rows: number }) => s.timestamp_rows)).toEqual([
      50, 60,
    ]);
    expect(r.input.warnings).toEqual([]);
    // Only the session whose rows differ from its frames is named.
    expect(r.input.frame_times_fallback).toEqual([
      { session: 's1', timestamp_rows: 60, frames: 50, times: 'rate' },
    ]);
  });

  it('records no fallback when every timeStamps.csv matches or is absent', () => {
    const src = sources();
    const base = src.info()!;
    src.info = () => ({ ...base, sessions: undefined, timestampCount: base.frameCount });
    expect((gatherRunRecord(src, {}) as Rec).input.frame_times_fallback).toEqual([]);
    src.info = () => ({ ...base, sessions: undefined, timestampCount: null });
    expect((gatherRunRecord(src, {}) as Rec).input.frame_times_fallback).toEqual([]);
  });

  it('never carries a live stream address, even unnamed', () => {
    const src = sources();
    src.search = '?live=ws://10.0.0.5:5555';
    src.label = () => '(live stream)';
    src.info = () => ({
      frameCount: Infinity,
      fps: 30,
      width: 4,
      height: 4,
      bitDepth: 8,
      live: { url: 'ws://10.0.0.5:5555' },
      files: [],
    });
    const text = JSON.stringify(gatherRunRecord(src));
    expect(text).not.toContain('10.0.0.5');
    expect(JSON.parse(text).input).toMatchObject({ live: true, label: '(live stream)' });
  });

  it('computes achieved fps from the Discover run wall time', () => {
    expect(achievedFps([stage])).toBeCloseTo(6000 / 300);
    expect(achievedFps([{ ...stage, endedAt: null }])).toBeNull();
    expect(achievedFps([])).toBeNull();
  });
});

describe('browserInfo', () => {
  it('uses brands and platform, else a coarse name and major version only', () => {
    expect(
      browserInfo({
        userAgent: 'x',
        userAgentData: { platform: 'macOS', brands: [{ brand: 'Chromium', version: '142' }] },
      }),
    ).toEqual({ brands: [{ brand: 'Chromium', version: '142' }], platform: 'macOS' });
    const fallback = browserInfo({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.59 Safari/537.36',
      platform: 'MacIntel',
    });
    expect(fallback).toEqual({
      brands: [{ brand: 'Chrome', version: '142' }],
      platform: 'MacIntel',
    });
    expect(JSON.stringify(fallback)).not.toContain('7444');
  });
});

describe('url flags against the app', () => {
  it('every flag the app reads (page-flags.ts) is a known flag, and App.tsx reads none itself', () => {
    const src = readFileSync(resolve(import.meta.dirname, '../lib/page-flags.ts'), 'utf8');
    const names = new Set([...src.matchAll(/\bp\.(?:get|has)\('(\w+)'\)/g)].map((m) => m[1]));
    expect(names.size).toBeGreaterThan(10);
    const known = new Set<string>([...KNOWN_FLAGS, ...DEV_PAGE_FLAGS]);
    expect([...names].filter((n) => !known.has(n))).toEqual([]);
  });

  it('no other source file reads the query string itself', () => {
    const root = resolve(import.meta.dirname, '..');
    const files = (readdirSync(root, { recursive: true }) as string[]).filter(
      (f) => /\.tsx?$/.test(f) && !f.startsWith('__tests__') && !f.includes('/__tests__/'),
    );
    expect(files.length).toBeGreaterThan(50);
    const offenders: string[] = [];
    for (const f of files) {
      if (f === join('lib', 'page-flags.ts')) continue;
      readFileSync(join(root, f), 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
          const reads =
            /new URLSearchParams\(|\.searchParams\b/.test(line) ||
            (/location\.search/.test(line) &&
              !/parsePageFlags\(|^\s*search: window\.location\.search,/.test(line));
          if (reads) offenders.push(`${f}:${i + 1}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it('every known flag has a row in the flag table of run-record.md', () => {
    const doc = readFileSync(resolve(import.meta.dirname, '../../docs/run-record.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## URL flags'), doc.indexOf('## Extending'));
    const rows = [...section.matchAll(/^\| `(\w+)`\s*\|/gm)].map((m) => m[1]);
    expect([...rows].sort()).toEqual([...KNOWN_FLAGS].sort());
  });

  it('marks inert combinations', () => {
    // The Background settle flags are recorded and change nothing.
    expect(urlFlags('?csettle&csrate=1').flags.csettle.in_effect).toBe(false);
    expect(urlFlags('?csettle&csrate=1').flags.csrate.in_effect).toBe(false);
    expect(urlFlags('?debug&needfirst').flags.needfirst.in_effect).toBe(false);
    expect(urlFlags('?lookback=0&csettle').flags.lookback.in_effect).toBe(true);
  });
});

describe('settingsFromRecord', () => {
  it('maps a record back to settings and rejects anything else', () => {
    const rec = buildRunRecord(
      input({
        settings: {
          flat_field: false,
          lookback: true,
          background_settle: 'auto-below-max',
          settle_cap: 0.5,
          settle_yield_frames: 4,
          need_first: true,
          repeatable: false,
          speed_mode: 'curve',
          lookback_pool: { planned_S: 1, started_S: 1, started_at_frame: 300 },
          final_settle_level: 'quick',
          target_speed_fps: 30,
          smooth_playback: false,
        },
      }),
    );
    expect(settingsFromRecord(JSON.parse(JSON.stringify(rec)))).toEqual({
      finalSettleLevel: 'quick',
      flatField: false,
      lookbackPoolPlanned: 1,
      smoothPlayback: false,
    });
    // A record from a build with another level name restores nothing for it.
    const odd = buildRunRecord(
      input({ settings: { final_settle_level: 'turbo', lookback_level: 'turbo' } }),
    );
    expect(settingsFromRecord(JSON.parse(JSON.stringify(odd)))).toEqual({});
    // A Look-back level is restored as itself; a custom one at its rate.
    const level = (lookback_level: string, lookback_rate: number | null) =>
      settingsFromRecord(
        JSON.parse(
          JSON.stringify(buildRunRecord(input({ settings: { lookback_level, lookback_rate } }))),
        ),
      );
    expect(level('light', 0.5)).toEqual({ lookbackLevel: 'light' });
    expect(level('off', 0)).toEqual({ lookbackLevel: 'off' });
    expect(level('custom', 3)).toEqual({ lookbackRate: 3 });
    expect(settingsFromRecord(null)).toBeNull();
    expect(settingsFromRecord({ format: 'other' })).toBeNull();
    // A whole run file carries the record inside.
    expect(settingsFromRecord({ format: 'calab-run', record: rec })).toEqual(
      settingsFromRecord(rec),
    );
    expect(settingsFromRecord({ ...rec, record_version: 99 })).toBeNull();
    // A record with no level (a build before levels) restores the rate its params ran with, as set,
    // from a whole run file's resolved config; a record alone has no params to read it from.
    const noLevel = JSON.parse(
      JSON.stringify(buildRunRecord(input({ settings: { lookback: true } }))),
    );
    delete noLevel.settings.lookback_level;
    delete noLevel.settings.lookback_rate;
    const runFile = (rate: unknown) => ({
      format: 'calab-run',
      config: { resolved: { lookback: { rate } } },
      record: noLevel,
    });
    expect(settingsFromRecord(runFile(1))).toMatchObject({ lookbackRate: 1 });
    expect(settingsFromRecord(runFile('x'))).not.toHaveProperty('lookbackRate');
    expect(settingsFromRecord(noLevel)).not.toHaveProperty('lookbackRate');
    // An older record with its look-back switch off and no level ran at rate 0: the level Off.
    const switchOff = JSON.parse(JSON.stringify(noLevel));
    switchOff.settings.lookback = false;
    expect(settingsFromRecord(switchOff)).toMatchObject({ lookbackLevel: 'off' });
  });

  it('flags a record that ran Refine (a removed stage) without failing', () => {
    const base = buildRunRecord(input({ settings: { lookback: false, refine_runs: 2 } }));
    const rec = JSON.parse(JSON.stringify(base));
    const a = settingsFromRecord(rec)!;
    expect(a.refineUsed).toBe(true);
    // Also when only the stage list says so (a record with `refine_runs: 0` and a Refine run).
    const viaStages = settingsFromRecord({
      ...rec,
      settings: { ...rec.settings, refine_runs: 0 },
      stages: [{ stage: 'discover' }, { stage: 'refine' }],
    })!;
    expect(viaStages.refineUsed).toBe(true);
    // A record of a run without Refine says nothing.
    const clean = settingsFromRecord({
      ...rec,
      settings: { ...rec.settings, refine_runs: 0 },
      stages: [{ stage: 'discover' }, { stage: 'extract' }],
    })!;
    expect(clean.refineUsed).toBeUndefined();
  });

  it('ignores the Background settle and Speed keys of older records and writes none', () => {
    const rec = gatherRunRecord(gatherSources()) as Rec;
    for (const k of ['background_settle', 'settle_cap', 'speed_mode'])
      expect(rec.settings).not.toHaveProperty(k);
    const v1 = (settings: Record<string, unknown>) => ({
      record_version: 1,
      settings: { lookback: true, target_speed_fps: 60, ...settings },
    });
    expect(
      settingsFromRecord(
        v1({
          settle_during_discover: true,
          settle_ceiling_per_live_frame: 1,
          settle_governor: false,
          settle_yield_frames: 0,
        }),
      ),
    ).toEqual({});
    // A Curve or Auto run of an older build restores its other settings and no pace.
    const curve = {
      record_version: 2,
      settings: { lookback: true, speed_mode: 'auto', repeatable: true, target_speed_fps: 0 },
      target_speed: { changes: [{ at: 't', frame: 0, fps: 100, source: 'auto' }] },
      slots: { curve_schedule: null, auto_decisions: [], auto_extra_time_share: 1 },
    };
    expect(settingsFromRecord(curve)).toEqual({});
    expect(settingsFromRecord({ ...v1({}), record_version: 0 })).toBeNull();
  });
});

const sample = (over: Partial<WorkSample> = {}): WorkSample => ({
  frame: 100,
  maxFps: 200,
  running: true,
  counters: {
    processed: 1000,
    observed: 950,
    forwardDrops: 7,
    paceLateMs: 120,
    paceReanchors: 4,
    lookbackSource: { written: 900, open: 50, file: 0 },
  },
  ...over,
});

describe('speed record fields', () => {
  it('takes the median Max estimate', () => {
    const t = new RunTrace();
    for (const max of [100, 300, 200, null]) t.noteSample(sample({ maxFps: max }));
    expect(t.maxFpsMedian()).toBe(200);
    t.noteSample(sample({ maxFps: 400 }));
    expect(t.maxFpsMedian()).toBe(250);
    expect(new RunTrace().maxFpsMedian()).toBeNull();
  });

  it('keeps the counts of Discover for later: the last reading wins, and the Max readings stop at its end', () => {
    const t = new RunTrace();
    expect(t.counters()).toBeNull();
    t.noteSample(sample());
    t.noteSample(sample({ counters: { ...sample().counters, processed: 2000 } }));
    // Discover over, the Final settle going: counts still move, the Max readings do not.
    t.noteSample(
      sample({
        running: false,
        maxFps: 999,
        counters: { ...sample().counters, processed: 2400 },
      }),
    );
    expect(t.counters()?.processed).toBe(2400);
    expect(t.maxFpsMedian()).toBe(200);
    t.reset();
    expect(t.counters()).toBeNull();
  });

  it('bounds its lists: past the cap the oldest half is thinned, the newest kept whole', () => {
    const rows = Array.from({ length: 11 }, (_, i) => i);
    // 11 rows over a cap of 10: the oldest 5 are halved (1 and 3 kept), the newest 6 stay.
    expect(thinOldest(rows, 10)).toEqual([1, 3, 5, 6, 7, 8, 9, 10]);
    expect(thinOldest([1, 2, 3], 10)).toEqual([1, 2, 3]);
  });

  it('fills work.realised and the playback speed when it gathers', () => {
    const trace = new RunTrace();
    trace.noteTargetSpeed(60, 0, 'playback');
    trace.noteSample(sample());
    const src: RunRecordSources = {
      ...gatherSources(),
      trace,
      pipeline: {
        ...gatherSources().pipeline,
        paceFps: () => 60,
      },
      params: () => runAtPlayback('2x'),
    };
    const r = gatherRunRecord(src) as Rec;
    expect(r.settings.playback).toBe('2x');
    expect(r.settings.target_speed_fps).toBe(60);
    expect(r.work.realised).toMatchObject({
      achieved_fps_mean: 20,
      frames_missed_by_slow_loop: 50,
      forward_drops: 7,
      pace_late_ms: 120,
      pace_reanchors: 4,
      max_fps_median: 200,
      lookback_source: { written: 900, open: 50, file: 0, file_reason: null },
    });
    expect(r.work.realised).not.toHaveProperty('fast_max_fps_median');
    // A source with none of the new readouts still gathers; the fields are null.
    const old = gatherRunRecord(gatherSources()) as Rec;
    expect(old.work.realised.forward_drops).toBeNull();
    expect(old.work.realised.lookback_source).toBeNull();
    expect(old.settings.playback).toBe('off');
  });
});

describe('the pace in the record', () => {
  it('records the settings the run started with, not the end-of-run values', () => {
    const trace = new RunTrace();
    trace.noteTargetSpeed(0, 0, 'run start');
    trace.noteTargetSpeed(60, 500, 'setting');
    const r = gatherRunRecord({
      ...gatherSources(),
      trace,
      pipeline: { ...gatherSources().pipeline, paceFps: () => 60 },
    }) as Rec;
    expect(r.settings.target_speed_fps).toBe(0);
    expect(r.target_speed.changes.map((c: Rec) => c.fps)).toEqual([0, 60]);
    // The pace is never applied from a record: it never changes a recording's results.
    expect(settingsFromRecord(JSON.parse(JSON.stringify(r)))).not.toHaveProperty('paceFps');
  });
});

describe('run record: the Discover visit rate', () => {
  it('writes work.visit_rate as given and null without one', () => {
    expect((buildRunRecord(input()) as Rec).work.visit_rate).toBeNull();
    const summary = new VisitRateTracker('on').summary();
    const r = buildRunRecord(input({ visitRate: summary })) as Rec;
    expect(r.work.visit_rate).toMatchObject({
      mode: 'on',
      target: VISIT_RATE.target,
    });
    expect(r.work.visit_rate).not.toHaveProperty('held_s');
  });

  it('keeps the summary in the trace until the next run', () => {
    const t = new RunTrace();
    expect(t.visitRate()).toBeNull();
    t.noteVisitRate(new VisitRateTracker('off').summary());
    expect(t.visitRate()?.mode).toBe('off');
    t.reset();
    expect(t.visitRate()).toBeNull();
  });

  it('records visitrate=off and visitrate=auto as debug flags', () => {
    expect(urlFlags('?debug&visitrate=off').flags.visitrate.in_effect).toBe(true);
    expect(urlFlags('?visitrate=off').flags.visitrate.in_effect).toBe(false);
    expect(urlFlags('?debug&visitrate=on').flags.visitrate.in_effect).toBe(false);
    // #528: `auto` selects the Auto schedule, so it is in effect (with `?debug` only).
    expect(urlFlags('?debug&visitrate=auto').flags.visitrate.in_effect).toBe(true);
    expect(urlFlags('?visitrate=auto').flags.visitrate.in_effect).toBe(false);
    expect(urlFlags('?debug&visitrate=fixed').flags.visitrate.in_effect).toBe(false);
  });
});

describe('a Discover-only run', () => {
  it('lists Extract as skipped after the stages that ran', () => {
    const r = buildRunRecord(input({ extractSkipped: true })) as Rec;
    expect(r.stages.at(-1)).toEqual({
      stage: 'extract',
      outcome: 'skipped',
      started_at: null,
      ended_at: null,
      reason: 'Discover only: stages.extract is off',
    });
    expect(r.stages.filter((x: Rec) => x.stage === 'extract')).toHaveLength(1);
    // A run that Extracts writes no such row.
    const full = buildRunRecord(input()) as Rec;
    expect(full.stages.some((x: Rec) => x.outcome === 'skipped')).toBe(false);
    expect(EXTRACT_SKIPPED_STAGE.outcome).toBe('skipped');
  });
});

describe('motionChoiceRecord', () => {
  const timed = { by: 'timed' as const, pick: 'cpu' as const, gpuMs: 12.834, cpuMs: 10.29 };

  it('records a trial with its medians, rounded', () => {
    expect(motionChoiceRecord(timed, false)).toEqual({
      by: 'timed',
      pick: 'cpu',
      gpu_ms_per_frame: 12.83,
      cpu_ms_per_frame: 10.29,
    });
  });

  it('a repeatable run in Firefox: no trial, WebGPU', () => {
    expect(motionChoiceRecord(timed, true)).toEqual({
      by: 'repeatable',
      pick: null,
      gpu_ms_per_frame: null,
      cpu_ms_per_frame: null,
    });
  });

  it('the URL or the browser decided', () => {
    const none = { pick: null, gpuMs: null, cpuMs: null };
    expect(motionChoiceRecord({ by: 'url', ...none }, true)?.by).toBe('url');
    expect(motionChoiceRecord({ by: 'browser', ...none }, false)?.by).toBe('browser');
    expect(motionChoiceRecord(null, false)).toBeNull();
  });
});

describe('keep block', () => {
  it('writes the final region, its bands and the per-session drops', () => {
    const k = keepRecord({
      region: {
        mask: new Uint8Array(12),
        areaPx: 6,
        fovPx: 12,
        bounds: [1, 0, 0, 2],
        updates: 2,
        lastUpdateFrame: 40,
        sessions: [{ index: 2, frame: 30, areaPx: 6, bounds: [1, 0, 0, 2] }],
      },
      framesWithMissing: { discover: 0, lookback: 0, extract: null },
      cellsDropped: 3,
      sessionDrops: [{ index: 2, dropped: 1 }],
    });
    expect(k).toEqual({
      area_px: 6,
      fov_px: 12,
      fraction: 0.5,
      bounds_px: { top: 1, bottom: 0, left: 0, right: 2 },
      updates: 2,
      last_update_frame: 40,
      frames_with_missing: { discover: 0, lookback: 0, extract: null },
      cells_dropped: 3,
      sessions: [
        {
          index: 2,
          start_frame: 30,
          area_px: 6,
          bounds_px: { top: 1, bottom: 0, left: 0, right: 2 },
          cells_dropped: 1,
        },
      ],
    });
    // The mask is not in the record (the export carries it as `keep_mask`).
    expect('mask' in k).toBe(false);
  });

  it('is null when no run reported a keep region', () => {
    expect((buildRunRecord(input()) as Rec).keep).toBeNull();
  });
});
