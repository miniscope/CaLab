/**
 * An animal project with cala results, as files below the animal folder, for CaDecon's tests and
 * the e2e (which loads this in Node: imports are direct module paths, not package barrels).
 */
import { emptyProject } from '../../../../../packages/project/src/model.ts';
import type { ProjectFile, RunFile } from '../../../../../packages/project/src/generated/files';
import {
  buildCalaExport,
  rampTraces,
} from '../../../../../packages/io/src/__fixtures__/cala-export-fixture.ts';

/** The session of the fixture project. */
export const SESSION = '2026_11_10/09_00_00';
/** Its Miniscope stream. */
export const REF = `${SESSION}/My_V4_Miniscope`;
/** The cala run of the fixture project. */
export const CALA_RUN = '2026-11-28_10-00-00_cala';
/** The cell ids of its export (not 0..N-1, so row order and ids differ). */
export const CELL_IDS = [3, 17, 42, 58];
/** Frames of its export. */
export const FRAMES = 600;

/** A one-session project with a Miniscope and a behaviour camera. */
export function fixtureProject(): ProjectFile {
  const p = emptyProject('mouse1', new Date('2026-11-28T09:00:00.000Z'), 'p-7f3a9c21');
  return {
    ...p,
    sessions: [
      {
        id: SESSION,
        start: '2026-11-10T09:00:00.000Z',
        label: 'baseline',
        streams: [
          { id: 'My_V4_Miniscope', role: 'miniscope', frames: FRAMES, previous_ids: [] },
          { id: 'BehavCam_0', role: 'behavior-camera', frames: null, previous_ids: [] },
        ],
        files: [],
      },
    ],
  };
}

/** A finished cala run file with one stream result of `cells` cells, made at `created`. */
export function calaRunFile(id: string, ref: string, created: string, cells: number): RunFile {
  return {
    format: 'calab-run',
    version: 2,
    run: {
      id,
      app: 'cala',
      app_version: 'test',
      engine_version: null,
      git_commit: null,
      project: 'p-7f3a9c21',
      plan: null,
      status: 'finished',
      stopped: null,
      created,
      updated: created,
    },
    inputs: [],
    links: [],
    config: {
      schema: 'cala-params',
      params_version: 1,
      requested: {},
      sources: {},
      ignored: [],
      resolved: {},
      fingerprint: null,
    },
    derived: {},
    frame: null,
    stages: [],
    results: [
      {
        scope: 'stream',
        stream: ref,
        sessions: [],
        status: 'written',
        artifact: 'cala-export',
        path: `${ref}/cala-export.npz`,
        id_space: `cala:${id}`,
        cells,
        created,
      },
    ],
    record: {},
  };
}

/** Options of `animalFiles`. */
export interface AnimalOptions {
  /** Frames per second of the export (0: unknown). */
  fps?: number;
  /** Whether the export has `traces_signed` (default true). */
  signed?: boolean;
}

/**
 * The files of the fixture animal folder, by path below it: the project file, one cala run file
 * and its export (`traces` = `rampTraces`, `traces_signed` = `traces - 0.5`).
 */
export async function animalFiles(
  o: AnimalOptions = {},
): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  const enc = (s: string) => new TextEncoder().encode(s);
  const run = calaRunFile(CALA_RUN, REF, '2026-11-28T10:00:00.000Z', CELL_IDS.length);
  const traces = rampTraces(CELL_IDS.length, FRAMES);
  const exportBytes = await buildCalaExport({
    ids: CELL_IDS,
    frames: FRAMES,
    fps: o.fps ?? 20,
    traces,
    signed: o.signed === false ? undefined : traces.map((v) => v - 0.5),
    run: run as unknown as Record<string, unknown>,
  });
  const dir = `calab-project/runs/${CALA_RUN}`;
  return new Map([
    ['calab-project/calab-project.json', enc(JSON.stringify(fixtureProject(), null, 2))],
    [`${dir}/calab-run.json`, enc(JSON.stringify(run, null, 2))],
    [`${dir}/${REF}/cala-export.npz`, exportBytes],
  ]);
}
