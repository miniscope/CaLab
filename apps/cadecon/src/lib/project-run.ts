/**
 * Writing a CaDecon run into an animal project: `runs/<run id>/<stream ref>/cadecon-activity.npz`
 * (format `cadecon-activity` v1, `@calab/io`), `runs/<run id>/calab-run.json`, then the index.
 * The project file is never written. With a writable folder the files go in place
 * (`projectRunSink`); otherwise the same tree, index included, is delivered as one zip
 * (`projectZipSink`).
 *
 * The run's results keep cala's cell ids, so its result is in the cala result's id space.
 */
import { NON_FINITE_SKIP_REASON, isNonFiniteCell, writeCadeconActivity } from '@calab/io';
import {
  INDEX_FILE,
  RUN_FILE,
  fileText,
  projectRunSink,
  projectZipSink,
  runIdFor,
  withRun,
  writeProject,
  type IndexFile,
  type OpenedRunFolder,
  type ProjectFile,
  type RunFile,
  type WritableDirLike,
} from '@calab/project';
import {
  CADECON_APP,
  CADECON_ARTIFACT,
  CADECON_PARAMS_SCHEMA,
  CADECON_PARAMS_VERSION,
  type CadeconParams,
} from './cadecon-params.ts';
import type { StreamTraces } from './project-source.ts';

/** The reason of a cell that has no solved result although its trace is finite. */
export const NOT_SOLVED_REASON = 'not_solved';

/** The file of the activity artifact inside its stream's folder. */
export const ACTIVITY_FILE = 'cadecon-activity.npz';

/** One cell's solved result, as the iteration store keeps it. */
export interface SolvedCell {
  sCounts: Float32Array;
  alpha: number;
  baseline: number;
  pve: number;
}

/** The per-cell arrays of the artifact, over every cell of the cala export in its row order. */
export interface ActivityRows {
  /** Event counts per frame, cell after cell; NaN rows for skipped cells. */
  activity: Float32Array;
  alpha: Float32Array;
  baseline: Float32Array;
  pve: Float32Array;
  /** Per cell: null when solved, else why not. */
  skippedReason: (string | null)[];
}

/**
 * The artifact rows of `cells` x `frames`: row `c` is cell `c`'s result in `solved` (the final
 * pass's, over all `frames`), or a NaN row with `non_finite_samples` (its trace has NaN or Inf
 * samples, `nonFinite`) or `not_solved` (no result, or one that does not span every frame).
 */
export function activityRows(
  cells: number,
  frames: number,
  solved: ReadonlyMap<number, SolvedCell>,
  nonFinite: ArrayLike<number> | null,
): ActivityRows {
  const out: ActivityRows = {
    activity: new Float32Array(cells * frames).fill(NaN),
    alpha: new Float32Array(cells).fill(NaN),
    baseline: new Float32Array(cells).fill(NaN),
    pve: new Float32Array(cells).fill(NaN),
    skippedReason: [],
  };
  for (let c = 0; c < cells; c++) {
    const r = solved.get(c);
    if (!r || r.sCounts.length !== frames) {
      out.skippedReason.push(
        isNonFiniteCell(nonFinite, c) ? NON_FINITE_SKIP_REASON : NOT_SOLVED_REASON,
      );
      continue;
    }
    out.activity.set(r.sCounts, c * frames);
    out.alpha[c] = r.alpha;
    out.baseline[c] = r.baseline;
    out.pve[c] = r.pve;
    out.skippedReason.push(null);
  }
  return out;
}

/** The kernel of the run, seconds (null fields: no fit was made). */
export interface KernelSummary {
  tau_rise: number | null;
  tau_decay: number | null;
  beta: number | null;
  tau_rise_fast: number | null;
  tau_decay_fast: number | null;
  beta_fast: number | null;
  residual: number | null;
}

/** How the run ended. */
export interface ConvergenceSummary {
  num_iterations: number;
  converged: boolean;
  converged_at_iteration: number | null;
}

/** Everything a CaDecon project run records. */
export interface ProjectRunInput {
  project: ProjectFile;
  index: IndexFile;
  source: Omit<StreamTraces, 'traces'>;
  /** The solved results; null before the run's results are written (the run file says `pending`). */
  rows: ActivityRows | null;
  /** Frames per second the run solved at, Hz (> 0). */
  fs: number;
  /** Where `fs` came from: the cala export, or the user (the export did not know it). */
  fsSource: 'export' | 'user';
  params: CadeconParams;
  sources: Record<string, string>;
  /** The last kernel; null while the run is going. */
  kernel: KernelSummary | null;
  /** How the run ended; null while it is going. */
  convergence: ConvergenceSummary | null;
  /** When the run started, ISO time. */
  started: string;
  /** `running` from the run's start, then `finished`, or `stopped` with its reason in `stopped`. */
  status: RunFile['run']['status'];
  /** Why the run stopped (null unless `status` is `stopped`). */
  stopped: string | null;
  appVersion: string;
}

/** The `stopped` reason of a run the user stopped. */
export const STOPPED_BY_USER =
  'Stopped by the user before the iterations ended; the results gathered so far were kept.';

/** The `stopped` reason of a run that was reset, or replaced by another run, before it ended. */
export const RESET_REASON = 'The run was reset or replaced by another run before it ended.';

/** The run file of a CaDecon run `id` whose activity is written at `now`. */
export function cadeconRunFile(id: string, input: ProjectRunInput, now: Date): RunFile {
  const t = now.toISOString();
  const { source: s } = input;
  const cells = s.ids.length;
  return {
    format: 'calab-run',
    version: 2,
    run: {
      id,
      app: CADECON_APP,
      app_version: input.appVersion,
      engine_version: null,
      git_commit: null,
      project: input.project.project.id,
      plan: null,
      status: input.status,
      stopped: input.status === 'stopped' ? input.stopped : null,
      created: input.started,
      updated: t,
    },
    inputs: [],
    links: [
      {
        role: 'traces',
        run: s.calaRun,
        stream: s.ref,
        id_space: s.idSpace,
        artifact: 'cala-export',
        array: s.array,
        cells,
      },
    ],
    config: {
      schema: CADECON_PARAMS_SCHEMA,
      params_version: CADECON_PARAMS_VERSION,
      requested: input.params as unknown as Record<string, unknown>,
      sources: input.sources,
      ignored: [],
      resolved: input.params as unknown as Record<string, unknown>,
      fingerprint: null,
    },
    derived: {},
    frame: null,
    stages: [],
    results: [
      {
        scope: 'stream',
        stream: s.ref,
        sessions: [],
        status: input.rows ? 'written' : 'pending',
        artifact: CADECON_ARTIFACT,
        path: input.rows ? `${s.ref}/${ACTIVITY_FILE}` : null,
        id_space: s.idSpace,
        cells,
        created: t,
      },
    ],
    record: {
      fs: { value: input.fs, source: input.fsSource },
      kernel: input.kernel,
      convergence: input.convergence,
      cells: input.source.selection,
      skipped_cells: input.rows ? input.rows.skippedReason.filter((r) => r !== null).length : null,
    },
  };
}

/** Where a project run goes: the project folder (writable), or a zip handed to `deliver`. */
export type ProjectRunTarget =
  | { kind: 'folder'; dir: WritableDirLike; label: string }
  | { kind: 'zip'; deliver: (name: string, blob: Blob) => void };

/** A run's folder, opened: its id and sink are kept from the run's start to its save. */
export interface OpenedProjectRun {
  target: ProjectRunTarget;
  opened: OpenedRunFolder;
}

/**
 * The folder of a new run `at` (its start time): a free id, never an existing folder. Nothing is
 * written yet; `recordProjectRun` writes the run file.
 */
export async function openProjectRun(
  target: ProjectRunTarget,
  index: IndexFile,
  at: Date,
): Promise<OpenedProjectRun> {
  const taken = new Set(index.runs.map((r) => r.id));
  const wanted = runIdFor(at, CADECON_APP, taken);
  const opened: OpenedRunFolder =
    target.kind === 'folder'
      ? await projectRunSink(target.dir, wanted, target.label)
      : projectZipSink(wanted, target.deliver);
  return { target, opened };
}

/**
 * Write the run file as `input` says (and the index with the run in it; the project file is
 * never written). With `input.rows` the activity is written first, and `finish` delivers a zip
 * target's files. Call it again with the same `run` to update the run file in place.
 * Returns the run file and the new index.
 */
export async function recordProjectRun(
  run: OpenedProjectRun,
  input: ProjectRunInput,
  now: Date,
  finish: boolean,
): Promise<{ run: RunFile; index: IndexFile; folder: string }> {
  const { opened, target } = run;
  const file = cadeconRunFile(opened.id, input, now);
  const { source: s, rows } = input;
  if (rows && input.kernel && input.convergence) {
    const meta = {
      app_version: input.appVersion,
      created: now.toISOString(),
      source: {
        run: s.calaRun,
        stream: s.ref,
        id_space: s.idSpace,
        artifact: 'cala-export',
        array: s.array,
      },
      skipped_reason: rows.skippedReason,
      kernel: input.kernel,
      fs: input.fs,
      convergence: input.convergence,
      run: file,
    };
    await opened.sink.writeFile(`${s.ref}/${ACTIVITY_FILE}`, (sink) =>
      writeCadeconActivity(sink, {
        activity: rows.activity,
        frames: s.frames,
        cellIds: s.ids,
        alpha: rows.alpha,
        baseline: rows.baseline,
        pve: rows.pve,
        samplingRateHz: input.fs,
        frameTimes: s.frameTimes,
        meta,
      }),
    );
  }
  await opened.sink.writeText(RUN_FILE, fileText('run', file));
  const index = withRun(input.index, file, opened.folder, now);
  if (opened.sink.writeProjectText)
    await opened.sink.writeProjectText(INDEX_FILE, fileText('index', index));
  else if (target.kind === 'folder') await writeProject(target.dir, null, index);
  if (finish) await opened.sink.finish();
  return { run: file, index, folder: opened.folder };
}

/**
 * Write a whole CaDecon run at once: its folder (id from `now`), the activity, the run file, then
 * the index (the project file is never written). Returns the run file and the new index.
 */
export async function writeProjectRun(
  target: ProjectRunTarget,
  input: ProjectRunInput,
  now: Date,
): Promise<{ run: RunFile; index: IndexFile; folder: string }> {
  return recordProjectRun(await openProjectRun(target, input.index, now), input, now, true);
}
