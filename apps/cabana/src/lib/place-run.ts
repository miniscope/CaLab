/**
 * The run file of a place-cell run (app `cabana`, step kind `session`): the parameters in force,
 * the inputs it read, the links to the results it was made from, the record of the run
 * (seed, plan hash, shuffles, clipped count, warnings) and the `cabana-results` artifact it wrote.
 * Pure: nothing here touches a file. The record has the keys of `calab.cabana`'s headless run so
 * the two read alike.
 */
import type { RunFile, RunLink } from '@calab/project';
import type { ResolvedSession } from './resolve-inputs.ts';
import { CABANA_APP, CABANA_PARAMS_SCHEMA_NAME } from './app-ids.ts';
import { CABANA_RESULTS, CABANA_RESULTS_FILE } from './cabana-app.ts';
import { CABANA_PARAMS_VERSION } from '../params/schema.ts';
import type { PlaceResults } from './place-results.ts';

/** What a place run reads, as the record keeps it. */
export interface PlaceRunInputs {
  session: string;
  stream: string | null;
  /** `cadecon` or `cala:<trace kind>` or `attached`. */
  activitySource: string;
  cells: number;
  frames: number;
  framesMoving: number;
  fsHz: number;
  /** The results the run was made from, by link role. */
  links: RunLink[];
}

/** The record of a place run. */
export interface PlaceRecord {
  analysis: 'place';
  seed: number;
  rng_version: number;
  core_version: string;
  /** The analysis id that keyed the null plan. */
  analysis_id: number;
  plan_hash: string;
  n_shuffles: number;
  min_shift_frames: number;
  sigma_cm: number;
  bin_cm: number;
  activity_source: string;
  cells: number;
  cells_nonfinite: number;
  frames: number;
  frames_moving: number;
  negative_samples_clipped: number;
  place_cells: number;
  warnings: string[];
}

/** What `placeRecord` takes besides the results. */
export interface RecordInput {
  seed: number;
  inputs: PlaceRunInputs;
  warnings: readonly string[];
}

/** The record of a finished place run. */
export function placeRecord(r: PlaceResults, input: RecordInput): PlaceRecord {
  let place = 0;
  for (const v of r.isPlace) place += v ? 1 : 0;
  return {
    analysis: 'place',
    seed: input.seed,
    rng_version: r.rngVersion,
    core_version: r.coreVersion,
    analysis_id: r.analysis,
    plan_hash: r.planHash,
    n_shuffles: r.nShuffles,
    min_shift_frames: r.minShiftFrames,
    sigma_cm: r.sigmaCm,
    bin_cm: r.binCm,
    activity_source: input.inputs.activitySource,
    cells: input.inputs.cells,
    cells_nonfinite: r.cellsNonfinite,
    frames: input.inputs.frames,
    frames_moving: input.inputs.framesMoving,
    negative_samples_clipped: r.negativeSamplesClipped,
    place_cells: place,
    warnings: [...input.warnings],
  };
}

/** The artifact's path below the run folder for `session`. */
export function placeArtifactPath(session: string): string {
  return `${session === '.' ? '_root' : session.replace(/\//g, '__')}/${CABANA_RESULTS_FILE}`;
}

/** What `placeRunFile` takes. */
export interface PlaceRunFileInput {
  project: string;
  inputs: PlaceRunInputs;
  /** The full params of the run (defaults filled in). */
  resolved: Record<string, unknown>;
  /** What the user set, with its source tags. */
  requested: Record<string, unknown>;
  sources: Record<string, string>;
  fingerprint: string | null;
  record: PlaceRecord;
  idSpace: string | null;
  started: string;
  appVersion: string;
}

/** The run file of place run `id`, finished at `now`. */
export function placeRunFile(id: string, input: PlaceRunFileInput, now: Date): RunFile {
  const t = now.toISOString();
  return {
    format: 'calab-run',
    version: 2,
    run: {
      id,
      app: CABANA_APP,
      app_version: input.appVersion,
      engine_version: input.record.core_version,
      git_commit: null,
      project: input.project,
      plan: null,
      status: 'finished',
      stopped: null,
      created: input.started,
      updated: t,
    },
    inputs: [],
    links: input.inputs.links,
    config: {
      schema: CABANA_PARAMS_SCHEMA_NAME,
      params_version: CABANA_PARAMS_VERSION,
      requested: input.requested,
      sources: input.sources,
      ignored: [],
      resolved: input.resolved,
      fingerprint: input.fingerprint,
    },
    derived: {},
    frame: null,
    stages: [],
    results: [
      {
        scope: 'session',
        stream: null,
        sessions: [input.inputs.session],
        status: 'written',
        artifact: CABANA_RESULTS,
        path: placeArtifactPath(input.inputs.session),
        id_space: input.idSpace,
        created: t,
      },
    ],
    record: { ...input.record },
  };
}

/** The links a run records: the results the session's activity, traces and behaviour came from. */
export function inputLinks(s: ResolvedSession): RunLink[] {
  const out: RunLink[] = [];
  const a = s.activity.result;
  if (a && s.activity.source === 'cadecon')
    out.push({ role: 'activity', run: a.run, stream: a.stream, artifact: a.artifact });
  if (s.activity.calaRun)
    out.push({ role: 'traces', run: s.activity.calaRun, stream: s.activity.stream });
  const b = s.behavior.result;
  if (b)
    out.push({
      role: 'behavior',
      run: b.run,
      stream: null,
      artifact: b.artifact,
      sessions: [s.session],
    });
  return out;
}
