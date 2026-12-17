/**
 * The project folder the Python parity test reads (`python/tests/test_cabana_app_run.py`): the
 * example animal's session A with a place, an auROC and a PETH run written exactly as the app
 * writes them (results file, run file). The test checks the committed files against fresh runs;
 * with `WRITE_APP_RUN_FIXTURE=1` it rewrites them. A run file is compared by its analysis-relevant
 * part (the record and the parameters the analysis reads), so a change to an unrelated setting
 * does not break it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseNpz } from '@calab/io';
import { fileText } from '@calab/project';
import { handle, initCabanaWasm } from '../cabana-core.ts';
import { cabanaRunFile, activitySourceOf, inputLinks, sessionArtifactPath } from '../run-file.ts';
import { CABANA_AUROC, CABANA_AUROC_FILE, CABANA_PETH, CABANA_PETH_FILE } from '../cabana-app.ts';
import { median, placeRecord, placeRunFile, placeArtifactPath } from '../place-run.ts';
import { resultsNpz } from '../place-results.ts';
import { aurocNpz, comparisonRecords } from '../auroc-results.ts';
import { pethNpz } from '../peth-results.ts';
import { eventsInput, statesInput } from '../behavior-sources.ts';
import { aurocWarnings, pethWarnings } from '../run-warnings.ts';
import { resolveSessions } from '../resolve-inputs.ts';
import { exampleAnimalFiles, SESSION_A } from '../examples/example-project.ts';
import { exampleOpened } from './example-folder.ts';
import { preparedSession, run, sessionInputs } from './place-session.ts';

/** PETH windows and event rules these tests were written for, kept fixed when the defaults change. */
const PETH_WINDOWS = {
  pre_s: 3,
  post_s: 3,
  baseline_start_s: -2,
  baseline_end_s: 0,
  response_end_s: 2,
  min_events: 5,
  min_epoch_s: 0,
};

const root = resolve(import.meta.dirname, '../../../../../');
const wasm = resolve(root, 'crates/cabana/pkg/calab_cabana_bg.wasm');
const OUT = resolve(root, 'python/tests/fixtures/ts/cabana-app');
const PLACE_RUN = '2026-12-03_12-00-00_cabana';
const AUROC_RUN = '2026-12-03_12-10-00_cabana';
const PETH_RUN = '2026-12-03_12-20-00_cabana';

/** A record as is (a generic keeps the excess-property check off). */
const rec = <T extends { core_version: string }>(r: T): T => r;

type Inputs = Awaited<ReturnType<typeof sessionInputs>>;

/** The parts of a run file the analysis reads: the record and the params of the blocks it uses. */
function analysisPart(text: string): unknown {
  const doc = JSON.parse(text) as {
    record: { analysis: string };
    config: { resolved: Record<string, Record<string, unknown>> };
  };
  const p = doc.config.resolved;
  const inference = p.inference as { alpha: number };
  return {
    record: doc.record,
    params: {
      null: p.null,
      preprocess: p.preprocess,
      inference: { alpha: inference.alpha },
      [doc.record.analysis]: p[doc.record.analysis],
    },
  };
}

/** The files of the fixture, by path below the animal folder. */
async function fixtureFiles(): Promise<Map<string, Uint8Array>> {
  const i: Inputs = await sessionInputs();
  const place = await run(i);
  const prepared = await preparedSession(i);
  const opened = await exampleOpened();
  const s = resolveSessions(opened.project, opened.index, {}).find((r) => r.session === SESSION_A)!;
  const a = i.activity;
  const resolved = i.params as unknown as Record<string, unknown>;
  const base = {
    session: SESSION_A,
    links: inputLinks(s),
    resolved,
    requested: resolved,
    sources: {},
    fingerprint: null,
    idSpace: null,
    started: '2026-12-03T12:00:00.000Z',
    project: opened.project.project.id,
    appVersion: 'test',
  };
  const inputs = {
    session: SESSION_A,
    stream: s.stream,
    activitySource: 'cadecon',
    cells: a.cellIds.length,
    frames: a.frames,
    framesMoving: i.pre.info.n_moving,
    fsHz: a.fs,
    links: base.links,
    files: [],
  };
  const out = new Map<string, Uint8Array>();
  const enc = (t: string) => new TextEncoder().encode(t);
  const dir = (id: string) => `calab-project/runs/${id}`;
  const keep = (p: string) =>
    p === 'calab-project/calab-project.json' ||
    (p.startsWith('calab-project/runs/2026-12-01_') && !p.includes('/2026_12_02/'));
  for (const [p, bytes] of await exampleAnimalFiles()) if (keep(p)) out.set(p, bytes);

  const placeFile = placeRunFile(
    PLACE_RUN,
    {
      project: base.project,
      inputs,
      resolved,
      requested: resolved,
      sources: {},
      fingerprint: null,
      record: placeRecord(place, { seed: i.params.null.seed, inputs, warnings: [] }),
      idSpace: null,
      started: base.started,
      appVersion: 'test',
    },
    new Date('2026-12-03T12:00:01.000Z'),
  );
  out.set(`${dir(PLACE_RUN)}/calab-run.json`, enc(fileText('run', placeFile)));
  out.set(`${dir(PLACE_RUN)}/${placeArtifactPath(SESSION_A)}`, resultsNpz(place, a.cellIds));

  // auROC: center against periphery (the example's two zone labels).
  const states = {
    source: 'epochs' as const,
    set: 'zone_annotations',
    values: ['center', 'periphery'],
  };
  const common = { activity: Float64Array.from(a.values), nCells: a.cellIds.length };
  const auroc = handle({
    type: 'auroc',
    id: 1,
    ...common,
    fsHz: a.fs,
    frameT: a.frameTimes.slice(),
    states: statesInput(states, prepared),
    stateNames: states.values,
    speed: prepared.pre!.speedCmS.slice(),
    params: JSON.stringify(i.params),
  });
  const durationS = a.frames / a.fs;
  const aurocFile = cabanaRunFile(
    AUROC_RUN,
    {
      ...base,
      artifact: CABANA_AUROC,
      path: sessionArtifactPath(SESSION_A, CABANA_AUROC_FILE),
      record: rec({
        analysis: 'auroc',
        seed: i.params.null.seed,
        rng_version: auroc.rngVersion,
        core_version: auroc.coreVersion,
        analysis_id: auroc.analysis,
        plan_hash: auroc.comparisons[0].planHash,
        n_shuffles: i.params.null.n_shuffles,
        min_shift_samples: auroc.minShiftSamples,
        min_shift_s: auroc.minShiftS,
        min_shift_note: auroc.minShiftNote,
        speed_match: auroc.speedMatch,
        bout_shuffle: auroc.boutShuffle,
        frames_per_bin: auroc.framesPerBin,
        n_samples: auroc.nSamples,
        n_mixed_dropped: auroc.nMixedDropped,
        activity_source: activitySourceOf(a),
        cells: inputs.cells,
        frames: inputs.frames,
        states,
        comparisons: comparisonRecords(auroc),
        selective_cells: 0,
        warnings: aurocWarnings(
          auroc,
          durationS,
          i.params.inference.short_session_s,
          activitySourceOf(a),
        ),
      }),
    },
    new Date('2026-12-03T12:10:01.000Z'),
  );
  out.set(`${dir(AUROC_RUN)}/calab-run.json`, enc(fileText('run', aurocFile)));
  out.set(
    `${dir(AUROC_RUN)}/${sessionArtifactPath(SESSION_A, CABANA_AUROC_FILE)}`,
    aurocNpz(auroc, a.cellIds),
  );

  // PETH: onsets of the center epochs, a 3 s window so it fits the 10 s smallest shift.
  const pethParams = { ...i.params, peth: { ...i.params.peth, ...PETH_WINDOWS } };
  const events = { source: 'epoch_onsets' as const, set: 'zone_annotations', value: 'center' };
  const peth = handle({
    type: 'peth',
    id: 2,
    ...common,
    neuralT: a.frameTimes.slice(),
    events: eventsInput(events, prepared),
    params: JSON.stringify(pethParams),
  });
  const pethFile = cabanaRunFile(
    PETH_RUN,
    {
      ...base,
      resolved: pethParams as unknown as Record<string, unknown>,
      requested: pethParams as unknown as Record<string, unknown>,
      artifact: CABANA_PETH,
      path: sessionArtifactPath(SESSION_A, CABANA_PETH_FILE),
      record: rec({
        analysis: 'peth',
        seed: i.params.null.seed,
        rng_version: peth.rngVersion,
        core_version: peth.coreVersion,
        analysis_id: peth.analysis,
        plan_hash: peth.planHash,
        n_shuffles: i.params.null.n_shuffles,
        fs_hz: peth.fsHz,
        min_shift_frames: peth.minShiftFrames,
        min_shift_s: peth.minShiftS,
        min_shift_note: peth.minShiftNote,
        activity_source: activitySourceOf(a),
        cells: inputs.cells,
        frames: inputs.frames,
        events,
        n_events_given: peth.nEventsGiven,
        n_outside: peth.nOutside,
        n_edge: peth.nEdge,
        n_overlap: peth.nOverlap,
        n_short: peth.nShort,
        n_events: peth.eventFrames.length,
        enough_events: peth.enoughEvents,
        period_s: Number.isFinite(peth.periodS) ? peth.periodS : null,
        baseline_gap_s: peth.baselineGapS,
        responsive_cells: peth.responsive.reduce((n, v) => n + v, 0),
        median_modulation_index: median(peth.modulationIndex),
        warnings: pethWarnings(
          peth,
          durationS,
          i.params.inference.short_session_s,
          activitySourceOf(a),
          pethParams.peth.baseline_end_s,
        ),
      }),
    },
    new Date('2026-12-03T12:20:01.000Z'),
  );
  out.set(`${dir(PETH_RUN)}/calab-run.json`, enc(fileText('run', pethFile)));
  out.set(
    `${dir(PETH_RUN)}/${sessionArtifactPath(SESSION_A, CABANA_PETH_FILE)}`,
    pethNpz(peth, a.cellIds),
  );
  return out;
}

beforeAll(async () => {
  await initCabanaWasm(readFileSync(wasm));
});

describe('the app-run fixture for the Python parity test', () => {
  it('is what the app writes', async () => {
    const files = await fixtureFiles();
    if (process.env.WRITE_APP_RUN_FIXTURE) {
      for (const [p, bytes] of files) {
        mkdirSync(dirname(join(OUT, p)), { recursive: true });
        writeFileSync(join(OUT, p), bytes);
      }
    }
    expect(existsSync(OUT), 'run with WRITE_APP_RUN_FIXTURE=1 to write the fixture').toBe(true);
    for (const [p, bytes] of files) {
      const committed = readFileSync(join(OUT, p));
      const text = (b: Uint8Array) => new TextDecoder().decode(b);
      if (p.endsWith('.npz')) {
        const a = parseNpz(new Uint8Array(committed).buffer);
        const b = parseNpz(bytes.slice().buffer);
        expect(a.arrayNames).toEqual(b.arrayNames);
        for (const n of a.arrayNames)
          expect(Array.from(a.arrays[n].data as ArrayLike<number>), `${p} ${n}`).toEqual(
            Array.from(b.arrays[n].data as ArrayLike<number>),
          );
      } else if (/calab-run\.json$/.test(p) && /_cabana\//.test(p))
        expect(analysisPart(text(committed)), p).toEqual(analysisPart(text(bytes)));
      else expect(text(committed), p).toBe(text(bytes));
    }
  });
});
