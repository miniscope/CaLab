/**
 * The WASM calls through `cabana-core.ts` in Node: the module is initialised from the `.wasm`
 * bytes, then the same functions the worker answers with run on the example project's planted
 * tracking problems.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parsePositionCsv, parseMiniscopeTimestamps } from '@calab/io';
import { handle, initCabanaWasm, runQc } from '../cabana-core.ts';
import { schemaDefaults } from '../../params/schema.ts';
import {
  exampleAnimalFiles,
  FRAMES,
  FPS,
  PLANTED,
  SESSION_A,
} from '../examples/example-project.ts';
import { exampleProject } from '../examples/example-project.ts';
import { mergeLayer } from '@calab/core';
import { behaviorParams, clockFor, prepareBehavior } from '../prepare-behavior.ts';
import type { CabanaClient } from '../cabana-client.ts';
import { buildBehavior, importedProvenance, type BehaviorFile } from '@calab/project';
import type { CabanaParams } from '../../params/cabana-params.d.ts';
import type { CleanedBouts, PositionSeries } from '../../workers/cabana-types.ts';

const wasm = resolve(import.meta.dirname, '../../../../../crates/cabana/pkg/calab_cabana_bg.wasm');

/** Session A's tracking as the worker takes it: lost samples NaN, camera times from the stamps. */
async function sessionA(): Promise<{ series: PositionSeries; params: CabanaParams }> {
  const files = await exampleAnimalFiles();
  const text = (n: string) => new TextDecoder().decode(files.get(`${SESSION_A}/${n}`));
  const cam = parseMiniscopeTimestamps(text('behavior_timestamps.csv'));
  const pos = parsePositionCsv(text('position.csv'));
  const at = new Map(cam.frames.map((f, i) => [f, cam.t_s[i]]));
  const nan = (v: number | null) => (v === null ? Number.NaN : v);
  const defaults = exampleProject().defaults.cabana.params as Record<string, unknown>;
  return {
    series: {
      cameraT: Float64Array.from(pos.frames as number[], (f) => at.get(f) as number),
      x: Float64Array.from(pos.x, nan),
      y: Float64Array.from(pos.y, nan),
      units: 'px',
      frames: Int32Array.from(pos.frames as number[]),
    },
    params: mergeLayer(
      schemaDefaults() as unknown as Record<string, unknown>,
      defaults,
    ) as unknown as CabanaParams,
  };
}

/** An artifact with no clocks: every series maps through `preprocess.clock`. */
const NO_CLOCKS = { clocks: [], sync: [] } as unknown as BehaviorFile;

beforeAll(async () => {
  await initCabanaWasm(readFileSync(wasm));
});

describe('cabana-core in Node', () => {
  it('flags the planted tracking problems with the expected counts', async () => {
    const { series, params } = await sessionA();
    const r = runQc(series, JSON.stringify(behaviorParams(params, NO_CLOCKS, 'camera')));
    const lost = PLANTED.scattered.length + (PLANTED.dropout[1] - PLANTED.dropout[0] + 1);
    expect(r.report.n_lost).toBe(lost);
    expect(r.report.n_bridged_runs).toBe(PLANTED.scattered.length);
    expect(r.report.n_gaps).toBe(1);
    expect(r.report.n_dropped).toBe(1);
    // Each planted jump moves one frame away and back: two fast steps, listed once.
    expect(r.events.filter((e) => e.kind === 'jump')).toHaveLength(PLANTED.jumps.length);
    expect(r.report.n_jumps).toBe(2 * PLANTED.jumps.length);
    expect(r.report.speed_measured).toBe(true);
    expect(r.flags.length).toBe(series.cameraT.length);
  });

  it('without the arena scale the speed checks are not measured, not zero', async () => {
    const { series } = await sessionA();
    const r = runQc(
      series,
      JSON.stringify({ qc: schemaDefaults().qc, preprocess: schemaDefaults().preprocess }),
    );
    expect(r.report.speed_measured).toBe(false);
    expect(r.report.jump_verdict).toBeNull();
  });

  it('cleans bouts only when preprocess.bouts asks', () => {
    const q = (bouts: object) =>
      handle({
        id: 1,
        type: 'cleanBouts',
        labels: ['a', 'a', 'a'],
        starts: Float64Array.of(0, 1.2, 5),
        stops: Float64Array.of(1, 2, 5.1),
        params: JSON.stringify({ preprocess: { bouts } }),
      }) as CleanedBouts;
    expect(q({}).epochs).toHaveLength(3);
    const c = q({ merge_gap_s: 0.5, min_bout_s: 0.25 });
    expect([c.epochs.length, c.merged, c.removed]).toEqual([1, 1, 1]);
  });

  it('preprocess answers on the neural frames through handle()', async () => {
    const { series, params } = await sessionA();
    const neuralT = Float64Array.from(
      { length: FRAMES },
      (_, f) => Math.round((f * 1000) / FPS) / 1000 - 0.023,
    );
    const out = handle({
      type: 'preprocess',
      id: 1,
      neuralT,
      series,
      params: JSON.stringify(behaviorParams(params, NO_CLOCKS, 'camera').preprocess),
    });
    expect(out.xCm.length).toBe(FRAMES);
    expect(out.info.n_frames).toBe(FRAMES);
    expect(out.info.n_positioned).toBeGreaterThan(FRAMES * 0.9);
    expect(out.info.extent_cm[1] - out.info.extent_cm[0]).toBeLessThanOrEqual(40.5);
  });

  it("preprocess leaves out tracking.exclude_frames by the file's frame numbers", async () => {
    const { series, params } = await sessionA();
    const neuralT = Float64Array.from({ length: FRAMES }, (_, f) => f / FPS);
    const pre = behaviorParams(params, NO_CLOCKS, 'camera').preprocess;
    const frames = Array.from(series.frames!.slice(300, 360)); // 2 s, longer than max_gap_s
    const run = (s: PositionSeries, exclude: number[]) =>
      handle({
        type: 'preprocess',
        id: 2,
        neuralT,
        series: s,
        params: JSON.stringify({ ...pre, tracking: { ...pre.tracking, exclude_frames: exclude } }),
      });
    const all = run(series, []);
    const cut = run(series, frames);
    expect(cut.info.n_positioned).toBeLessThan(all.info.n_positioned - 40);
    expect(() => run({ ...series, frames: null }, frames)).toThrow(/frame numbers/);
  });

  it('prepareBehavior prepares and checks a session through the same calls the client makes', async () => {
    const { series, params } = await sessionA();
    const client = {
      preprocess: async (neuralT, s, p) =>
        handle({ type: 'preprocess', id: 0, neuralT, series: s, params: JSON.stringify(p) }),
      qc: async (s, p) => handle({ type: 'qc', id: 0, series: s, params: JSON.stringify(p) }),
      toNeural: async (t, p) =>
        handle({ type: 'toNeural', id: 0, cameraT: t, params: JSON.stringify(p) }),
    } as CabanaClient;
    const provenance = importedProvenance('test');
    const doc = await buildBehavior({
      session: 's',
      created: new Date(0),
      position: {
        table: {
          frames: null,
          t_s: Array.from(series.cameraT),
          x: Array.from(series.x, (v) => (Number.isNaN(v) ? null : v)),
          y: Array.from(series.y, (v) => (Number.isNaN(v) ? null : v)),
          n_lost: 0,
        },
        units: 'px',
        provenance,
      },
      epochs: [
        {
          name: 'z',
          clock: 'camera',
          exclusive: true,
          bouts: [{ label: 'a', start_s: 1, stop_s: 2 }],
          provenance,
        },
      ],
      markers: [
        { name: 'tone', clock: 'camera', events: [{ label: 'tone', time_s: 3 }], provenance },
      ],
    });
    const neuralT = Float64Array.from(
      { length: FRAMES },
      (_, f) => Math.round((f * 1000) / FPS) / 1000 - 0.023,
    );
    const out = await prepareBehavior(client, doc, neuralT, params);
    expect(out.preError).toBeNull();
    expect(out.qcError).toBeNull();
    expect(out.pre?.xCm.length).toBe(FRAMES);
    expect(out.qc?.events.filter((e) => e.kind === 'jump')).toHaveLength(PLANTED.jumps.length);
    expect(out.epochs[0].bouts[0].start_s).toBeCloseTo(1, 1);
    expect(out.markers[0].events[0].time_s).toBeCloseTo(3, 1);
  });

  it("maps a clock by the artifact's sync, refuses a sync and preprocess.clock together", async () => {
    const { params } = await sessionA();
    const synced = (
      await buildBehavior({
        session: 's',
        created: new Date(0),
        sync: { method: 'ttl', offset_s: 0.5, scale: 1.001, residual_s: 0.001, n_points: 9 },
      })
    ).doc;
    const identity = {
      ...params,
      preprocess: { ...params.preprocess, clock: { offset_s: 0, scale: 1 } },
    };
    expect(clockFor(identity, synced, 'camera')).toEqual({ offset_s: 0.5, scale: 1.001 });
    expect(clockFor(identity, synced, 'neural')).toEqual({ offset_s: 0, scale: 1 });
    const set = {
      ...params,
      preprocess: { ...params.preprocess, clock: { offset_s: 2, scale: 1 } },
    };
    expect(clockFor(set, NO_CLOCKS, 'camera')).toEqual({ offset_s: 2, scale: 1 });
    expect(() => clockFor(set, synced, 'camera')).toThrow(/clear preprocess\.clock/);
  });

  it('a settings error comes back as an error, not a crash', async () => {
    const { series } = await sessionA();
    expect(() => runQc(series, '{"qc":{"max_lost_fraction":"x"}}')).toThrow();
  });

  it('answers version', () => {
    expect(handle({ type: 'version', id: 2 })).toMatch(/\d/);
  });
});
