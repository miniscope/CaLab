/**
 * A place run of the example animal's session A through the worker's calls in Node: the planted
 * place cells are found, progress is reported, the results survive the `.npz` and the CSV, and the
 * run file is a valid `calab-run`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { mergeLayer } from '@calab/core';
import { checkFile } from '@calab/project';
import { handle, initCabanaWasm } from '../cabana-core.ts';
import { schemaDefaults } from '../../params/schema.ts';
import { resolveSessions } from '../resolve-inputs.ts';
import { readActivity, readBehavior } from '../session-data.ts';
import { positionSeries, behaviorParams } from '../prepare-behavior.ts';
import { placeRecord, placeRunFile } from '../place-run.ts';
import { readResultsNpz, resultsCsv, resultsNpz, fieldsOf } from '../place-results.ts';
import { exampleOpened } from './example-folder.ts';
import { SESSION_A } from './example-project.ts';
import type { CabanaParams } from '../../params/cabana-params.d.ts';
import type { PlaceResults } from '../place-results.ts';

const wasm = resolve(import.meta.dirname, '../../../../../crates/cabana/pkg/calab_cabana_bg.wasm');

/** The planted place cells are the first 8 of the example's 24. */
const PLANTED_CELLS = 8;

async function sessionInputs() {
  const p = await exampleOpened();
  const r = resolveSessions(p.project, p.index, {}).find((s) => s.session === SESSION_A)!;
  const activity = await readActivity(p.folder, r);
  const behavior = await readBehavior(p.folder, r);
  const defaults = p.project.defaults.cabana.params as Record<string, unknown>;
  const params = mergeLayer(
    schemaDefaults() as unknown as Record<string, unknown>,
    mergeLayer(defaults, {
      null: { n_shuffles: 199, min_shift_s: 10 },
      place: { stability_block_s: 10 },
    }),
  ) as unknown as CabanaParams;
  const series = positionSeries(behavior)!;
  const pre = handle({
    type: 'preprocess',
    id: 0,
    neuralT: activity.frameTimes,
    series,
    params: JSON.stringify(behaviorParams(params, behavior.position!.clock).preprocess),
  });
  return { p, r, activity, params, pre };
}

async function run(
  i: Awaited<ReturnType<typeof sessionInputs>>,
  progress?: (d: number, t: number) => void,
): Promise<PlaceResults> {
  return handle(
    {
      type: 'place',
      id: 1,
      activity: Float64Array.from(i.activity.values),
      nCells: i.activity.cellIds.length,
      fsHz: i.activity.fs,
      xCm: i.pre.xCm,
      yCm: i.pre.yCm,
      moving: i.pre.moving,
      arena: i.pre.info.extent_cm,
      params: JSON.stringify(i.params),
    },
    (p) => progress?.(p.done, p.total),
  );
}

beforeAll(async () => {
  await initCabanaWasm(readFileSync(wasm));
});

describe('a place run of the example session', () => {
  it('finds the planted place cells, reports progress and is repeatable', async () => {
    const i = await sessionInputs();
    const seen: number[] = [];
    const a = await run(i, (d) => seen.push(d));
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.at(-1)).toBe(199);
    const planted = Array.from(a.isPlace.subarray(0, PLANTED_CELLS)).filter(Boolean).length;
    const others = Array.from(a.isPlace.subarray(PLANTED_CELLS)).filter(Boolean).length;
    expect(planted).toBeGreaterThanOrEqual(3);
    expect(others).toBeLessThanOrEqual(2);
    expect(a.analysis).toBe(1);
    expect(a.negativeSamplesClipped).toBe(0);
    const b = await run(i);
    expect(Array.from(b.informationP)).toEqual(Array.from(a.informationP));
    expect(b.planHash).toBe(a.planHash);
    expect(a.rateMaps.length).toBe(a.isPlace.length * a.gridNx * a.gridNy);
    for (const c of Array.from(a.isPlace.keys()).filter((c) => a.isPlace[c]))
      expect(fieldsOf(a, c).length).toBeGreaterThan(0);
  });

  it('writes results that read back and a valid run file', async () => {
    const i = await sessionInputs();
    const a = await run(i);
    const npz = resultsNpz(a, i.activity.cellIds);
    const record = placeRecord(a, {
      seed: i.params.null.seed,
      inputs: {
        session: SESSION_A,
        stream: null,
        activitySource: 'cadecon',
        cells: i.activity.cellIds.length,
        frames: i.activity.frames,
        framesMoving: 0,
        fsHz: i.activity.fs,
        links: [],
      },
      warnings: [],
    });
    const back = readResultsNpz(npz.buffer.slice(npz.byteOffset, npz.byteOffset + npz.byteLength), {
      ...record,
    } as never);
    expect(Array.from(back.results.informationPAdj)).toEqual(Array.from(a.informationPAdj));
    expect(Array.from(back.results.isPlace)).toEqual(Array.from(a.isPlace));
    expect(Array.from(back.cellIds)).toEqual(Array.from(i.activity.cellIds));
    expect(back.results.fields).toEqual(a.fields);
    expect(Array.from(back.results.rateMaps.slice(0, 50))).toEqual(
      Array.from(a.rateMaps.slice(0, 50)),
    );
    const csv = resultsCsv(a, i.activity.cellIds).trim().split('\n');
    expect(csv.length).toBe(i.activity.cellIds.length + 1);
    const file = placeRunFile(
      '2026-12-03_12-00-00_cabana',
      {
        project: i.p.project.project.id,
        inputs: record_inputs(),
        resolved: i.params as unknown as Record<string, unknown>,
        requested: {},
        sources: {},
        fingerprint: null,
        record,
        idSpace: null,
        started: '2026-12-03T12:00:00.000Z',
        appVersion: 'test',
      },
      new Date('2026-12-03T12:00:01.000Z'),
    );
    expect(checkFile('run', file)).toEqual([]);
  });

  it('counts the negative samples it reads as 0', async () => {
    const i = await sessionInputs();
    const noisy = Float64Array.from(i.activity.values, (v, k) =>
      v === 0 && k % 7 === 0 ? -0.1 : v,
    );
    const expected = noisy.filter((v) => v < 0).length;
    const r = handle(
      {
        type: 'place',
        id: 2,
        activity: noisy,
        nCells: i.activity.cellIds.length,
        fsHz: i.activity.fs,
        xCm: i.pre.xCm,
        yCm: i.pre.yCm,
        moving: i.pre.moving,
        arena: i.pre.info.extent_cm,
        params: JSON.stringify(i.params),
      },
      undefined,
    );
    expect(r.negativeSamplesClipped).toBe(expected);
    expect(expected).toBeGreaterThan(0);
  });
});

function record_inputs() {
  return {
    session: SESSION_A,
    stream: null,
    activitySource: 'cadecon',
    cells: 24,
    frames: 3600,
    framesMoving: 0,
    fsHz: 30,
    links: [],
  };
}
