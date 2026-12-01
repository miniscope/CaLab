/**
 * An animal project with cala results, as files below the animal folder, for CaDecon's tests and
 * the e2e (which loads this in Node: imports are direct module paths, not package barrels).
 */
import { emptyProject } from '../../../../../packages/project/src/model.ts';
import type { ProjectFile, RunFile } from '../../../../../packages/project/src/generated/files';
import { buildCalaExport } from '../../../../../packages/io/src/__fixtures__/cala-export-fixture.ts';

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

/**
 * Cell-major traces of the fixture export at 20 Hz: per cell, calcium transients (rise 0.05 s,
 * decay 0.5 s, peak 1) at a cell-specific spacing, plus deterministic noise of SD about 0.03.
 */
export function fixtureTraces(): Float32Array {
  const n = CELL_IDS.length;
  const out = new Float32Array(n * FRAMES);
  const dt = 1 / 20;
  const rise = Math.exp(-dt / 0.05);
  const decay = Math.exp(-dt / 0.5);
  let seed = 12345;
  const noise = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return (seed / 2147483648 - 0.5) * 0.1;
  };
  for (let c = 0; c < n; c++) {
    let a = 0;
    let b = 0;
    for (let f = 0; f < FRAMES; f++) {
      if (f % (37 + 11 * c) === 5) {
        a += 1;
        b += 1;
      }
      a *= decay;
      b *= rise;
      out[c * FRAMES + f] = (a - b) * 1.6 + noise();
    }
  }
  return out;
}

/** Options of `animalFiles`. */
export interface AnimalOptions {
  /** Frames per second of the export (0: unknown). */
  fps?: number;
  /** Whether the export has `traces_signed` (default true). */
  signed?: boolean;
  /** `qc_pass` per cell of `CELL_IDS` (default: all pass). */
  qcPass?: number[];
}

/**
 * The files of the fixture animal folder, by path below it: the project file, one cala run file
 * and its export (`traces` = `fixtureTraces()`, `traces_signed` = `traces - 0.5`).
 */
export async function animalFiles(
  o: AnimalOptions = {},
): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  const enc = (s: string) => new TextEncoder().encode(s);
  const run = calaRunFile(CALA_RUN, REF, '2026-11-28T10:00:00.000Z', CELL_IDS.length);
  const traces = fixtureTraces();
  const exportBytes = await buildCalaExport({
    ids: CELL_IDS,
    frames: FRAMES,
    fps: o.fps ?? 20,
    traces,
    signed: o.signed === false ? undefined : traces.map((v) => v - 0.5),
    run: run as unknown as Record<string, unknown>,
    qcPass: o.qcPass,
  });
  const dir = `calab-project/runs/${CALA_RUN}`;
  return new Map([
    ['calab-project/calab-project.json', enc(JSON.stringify(fixtureProject(), null, 2))],
    [`${dir}/calab-run.json`, enc(JSON.stringify(run, null, 2))],
    [`${dir}/${REF}/cala-export.npz`, exportBytes],
  ]);
}
