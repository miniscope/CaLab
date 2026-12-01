/**
 * The project folder the Python parity test reads (`python/tests/test_cabana_app_run.py`): the
 * example animal's session A with a place run written exactly as the app writes it (results file,
 * run file). The test checks the committed files against a fresh run; with
 * `WRITE_PLACE_FIXTURE=1` it rewrites them.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseNpz } from '@calab/io';
import { fileText } from '@calab/project';
import { initCabanaWasm } from '../cabana-core.ts';
import { inputLinks, placeRecord, placeRunFile, placeArtifactPath } from '../place-run.ts';
import { resultsNpz } from '../place-results.ts';
import { resolveSessions } from '../resolve-inputs.ts';
import { exampleAnimalFiles, SESSION_A } from './example-project.ts';
import { exampleOpened } from './example-folder.ts';
import { run, sessionInputs } from './place-session.ts';

const root = resolve(import.meta.dirname, '../../../../../');
const wasm = resolve(root, 'crates/cabana/pkg/calab_cabana_bg.wasm');
const OUT = resolve(root, 'python/tests/fixtures/ts/cabana-app');
const RUN_ID = '2026-12-03_12-00-00_cabana';

/** The files of the fixture, by path below the animal folder. */
async function fixtureFiles(): Promise<Map<string, Uint8Array>> {
  const i = await sessionInputs();
  const results = await run(i);
  const opened = await exampleOpened();
  const s = resolveSessions(opened.project, opened.index, {}).find((r) => r.session === SESSION_A)!;
  const inputs = {
    session: SESSION_A,
    stream: s.stream,
    activitySource: 'cadecon',
    cells: i.activity.cellIds.length,
    frames: i.activity.frames,
    framesMoving: i.pre.info.n_moving,
    fsHz: i.activity.fs,
    links: inputLinks(s),
  };
  const record = placeRecord(results, { seed: i.params.null.seed, inputs, warnings: [] });
  const resolved = i.params as unknown as Record<string, unknown>;
  const file = placeRunFile(
    RUN_ID,
    {
      project: opened.project.project.id,
      inputs,
      resolved,
      requested: resolved,
      sources: {},
      fingerprint: null,
      record,
      idSpace: null,
      started: '2026-12-03T12:00:00.000Z',
      appVersion: 'test',
    },
    new Date('2026-12-03T12:00:01.000Z'),
  );
  const keep = (p: string) =>
    p === 'calab-project/calab-project.json' ||
    (p.startsWith('calab-project/runs/2026-12-01_') && !p.includes('/2026_12_02/'));
  const out = new Map<string, Uint8Array>();
  for (const [p, bytes] of await exampleAnimalFiles()) if (keep(p)) out.set(p, bytes);
  const base = `calab-project/runs/${RUN_ID}`;
  out.set(`${base}/calab-run.json`, new TextEncoder().encode(fileText('run', file)));
  out.set(`${base}/${placeArtifactPath(SESSION_A)}`, resultsNpz(results, i.activity.cellIds));
  return out;
}

beforeAll(async () => {
  await initCabanaWasm(readFileSync(wasm));
});

describe('the app-run fixture for the Python parity test', () => {
  it('is what the app writes', async () => {
    const files = await fixtureFiles();
    if (process.env.WRITE_PLACE_FIXTURE) {
      for (const [p, bytes] of files) {
        mkdirSync(dirname(join(OUT, p)), { recursive: true });
        writeFileSync(join(OUT, p), bytes);
      }
    }
    expect(existsSync(OUT), 'run with WRITE_PLACE_FIXTURE=1 to write the fixture').toBe(true);
    for (const [p, bytes] of files) {
      const committed = readFileSync(join(OUT, p));
      if (p.endsWith('.npz')) {
        const a = parseNpz(new Uint8Array(committed).buffer);
        const b = parseNpz(bytes.slice().buffer);
        expect(a.arrayNames).toEqual(b.arrayNames);
        for (const n of a.arrayNames)
          expect(Array.from(a.arrays[n].data as ArrayLike<number>), `${p} ${n}`).toEqual(
            Array.from(b.arrays[n].data as ArrayLike<number>),
          );
      } else expect(new TextDecoder().decode(committed), p).toBe(new TextDecoder().decode(bytes));
    }
  });
});
