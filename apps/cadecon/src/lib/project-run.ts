/**
 * Writing a CaDecon run into an animal project: `runs/<run id>/<stream ref>/cadecon-activity.npz`
 * (format `cadecon-activity` v1, `@calab/io`) for every session of the load,
 * `runs/<run id>/calab-run.json`, then the index. The project file is never written. With a
 * writable folder the files go in place (`projectRunSink`); otherwise the same tree, index
 * included, is delivered as one zip (`projectZipSink`).
 *
 * The run's results keep cala's cell ids, so every result is in the cala result's id space. A
 * Joint load is one run with one link and one result per session.
 */
import { NON_FINITE_SKIP_REASON, writeCadeconActivity } from '@calab/io';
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
import type { ProjectTraces } from './project-source.ts';
import type { SessionKernelCheck } from './session-check.ts';
import type { KernelLimits } from './kernel-limits.ts';
import type { AllDataStepReadout } from './all-data-step.ts';
import { median } from './math-utils.ts';

/** The reason of a cell that has no solved result although its trace is finite. */
export const NOT_SOLVED_REASON = 'not_solved';

/** The file of the activity artifact inside its stream's folder. */
export const ACTIVITY_FILE = 'cadecon-activity.npz';

/** How the spike size is chosen, as the run file records it. */
export const SPIKE_SIZE_RULE =
  "one size per cell over all its sessions: the floor is the cell's busiest frame over every session divided by the per-frame cap; the size is the largest one whose error summed over the sessions stays within one standard error of the summed relaxed fit, else the best-fitting one";

/** A loaded project source as a run records it (the traces are not kept). */
export type ProjectSource = Omit<ProjectTraces, 'traces'>;

/** One cell's own fit in one session. */
export interface SolvedSessionFit {
  alpha: number;
  baseline: number;
  pve: number;
}

/** One cell's solved result, as the iteration store keeps it. */
export interface SolvedCell {
  /** Counts over every frame of the load (all sessions). */
  sCounts: Float32Array;
  alpha: number;
  baseline: number;
  pve: number;
  /** Per session, the cell's own fit there, or null where it was not solved; absent: `alpha`, `baseline` and `pve` hold for every session. */
  sessions?: (SolvedSessionFit | null)[];
  /** The cell's one spike size over its sessions, trace units. */
  spikeSize?: number;
  /** The size the busiest session alone would pick, trace units. */
  spikeSizeBusiestAlone?: number;
  /** The session holding the cell's busiest frame. */
  sizeSession?: number | null;
}

/** The per-cell arrays of one session's artifact, over the loaded cells in their row order. */
export interface ActivityRows {
  /** Event counts per frame, cell after cell; NaN rows for skipped cells. */
  activity: Float32Array;
  alpha: Float32Array;
  baseline: Float32Array;
  pve: Float32Array;
  /** The cell's spike size, trace units, the same in every session's rows (NaN: never solved). */
  spikeSize: Float32Array;
  /** Per cell, the size the busiest session alone would pick (null: never solved). */
  spikeSizeBusiestAlone: (number | null)[];
  /** Per cell, the index of the session that holds its busiest frame (null: none). */
  sizeSession: (number | null)[];
  /** Per cell: null when solved, else why not. */
  skippedReason: (string | null)[];
}

/** Where a session's frames sit in the load: its index, first frame and the load's frames. */
export interface SessionSlice {
  index: number;
  start: number;
  total: number;
}

/**
 * The artifact rows of `cells` x `frames` for one session (`slice`; default: the whole load is
 * this one session): row `c` is cell `c`'s final result in `solved` over the session's frames
 * with its own fit there, or a NaN row with `non_finite_samples` (its trace has NaN or Inf
 * samples in the session, `nonFinite`) or `not_solved` (no result, none for this session, or
 * one that does not span the load).
 */
export function activityRows(
  cells: number,
  frames: number,
  solved: ReadonlyMap<number, SolvedCell>,
  nonFinite: ArrayLike<number> | null,
  slice: SessionSlice = { index: 0, start: 0, total: frames },
): ActivityRows {
  const out: ActivityRows = {
    activity: new Float32Array(cells * frames).fill(NaN),
    alpha: new Float32Array(cells).fill(NaN),
    baseline: new Float32Array(cells).fill(NaN),
    pve: new Float32Array(cells).fill(NaN),
    spikeSize: new Float32Array(cells).fill(NaN),
    spikeSizeBusiestAlone: [],
    sizeSession: [],
    skippedReason: [],
  };
  for (let c = 0; c < cells; c++) {
    const r = solved.get(c);
    const whole = r !== undefined && r.sCounts.length === slice.total;
    out.spikeSizeBusiestAlone.push(whole ? (r.spikeSizeBusiestAlone ?? null) : null);
    out.sizeSession.push(whole ? (r.sizeSession ?? null) : null);
    if (whole && r.spikeSize !== undefined) out.spikeSize[c] = r.spikeSize;
    const fit = whole ? (r.sessions ? r.sessions[slice.index] : r) : null;
    if (!r || !fit) {
      out.skippedReason.push(
        nonFinite && (nonFinite[c] ?? 0) > 0 ? NON_FINITE_SKIP_REASON : NOT_SOLVED_REASON,
      );
      continue;
    }
    out.activity.set(r.sCounts.subarray(slice.start, slice.start + frames), c * frames);
    out.alpha[c] = fit.alpha;
    out.baseline[c] = fit.baseline;
    out.pve[c] = fit.pve;
    out.skippedReason.push(null);
  }
  return out;
}

/**
 * Per session, the median over cells of the cell's alpha there divided by the median of its
 * alphas over the sessions it was solved in: a readout of how the apparent scale of one spike
 * moves between sessions (1: no change). null for a session with no such cell.
 */
export function alphaRatioMedians(rows: readonly Pick<ActivityRows, 'alpha'>[]): (number | null)[] {
  const cells = rows[0]?.alpha.length ?? 0;
  const ratios: number[][] = rows.map(() => []);
  for (let c = 0; c < cells; c++) {
    const own = rows.map((r) => r.alpha[c]).filter((a) => Number.isFinite(a) && a > 0);
    if (own.length === 0) continue;
    const m = median(own);
    rows.forEach((r, k) => {
      const a = r.alpha[c];
      if (Number.isFinite(a) && a > 0) ratios[k].push(a / m);
    });
  }
  return ratios.map((v) => (v.length > 0 ? median(v) : null));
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

/** Where the run's subsets went. */
export interface SubsetSummary {
  /** Subsets per session, in session order. */
  perSession: number[];
  /** Frames per subset. */
  frames: number;
  /** Rows per subset. */
  cells: number;
}

/** Everything a CaDecon project run records. */
export interface ProjectRunInput {
  project: ProjectFile;
  index: IndexFile;
  source: ProjectSource;
  /** One session's solved results per session; null before the run's results are written (the run file says `pending`). */
  rows: ActivityRows[] | null;
  /** Frames per second the run solved at, Hz (> 0): over several sessions, their frame-weighted mean. */
  fs: number;
  /** Where `fs` came from: the cala export, or the user (the export did not know it). */
  fsSource: 'export' | 'user';
  params: CadeconParams;
  sources: Record<string, string>;
  /** The last kernel; null while the run is going. */
  kernel: KernelSummary | null;
  /** How the run ended; null while it is going. */
  convergence: ConvergenceSummary | null;
  /** The per-session kernel check; null while the run is going or when it made no fit. */
  check: SessionKernelCheck | null;
  /** Which fit limit the run's kernel rests on; null while the run is going or when it made no fit. */
  limits: KernelLimits | null;
  /** The all-data steps of the final pass; null while the run is going or when it has none. */
  steps: AllDataStepReadout | null;
  /** The subsets of the run; null when unknown. */
  subsets: SubsetSummary | null;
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

/** The frame rate a session solved at: its export's, or the run's when the export did not know it. */
function sessionFs(input: ProjectRunInput, k: number): number {
  const fps = input.source.sessions[k].fps;
  return fps > 0 ? fps : input.fs;
}

/** `record.sessions` of a run: one entry per session, in recording order. */
function sessionRecords(input: ProjectRunInput): Record<string, unknown>[] {
  const { source: s, rows, check, subsets } = input;
  const ratios = rows ? alphaRatioMedians(rows) : null;
  let start = 0;
  return s.sessions.map((x, k) => {
    const entry = {
      stream: x.ref,
      start: x.startTime,
      start_frame: start,
      frames: x.frames,
      fs: sessionFs(input, k),
      cells: x.selection,
      skipped_cells: rows ? rows[k].skippedReason.filter((r) => r !== null).length : null,
      subsets: subsets ? subsets.perSession[k] : null,
      kernel_check: check?.sessions[k] ?? null,
      gain: 1,
      alpha_ratio_median: ratios ? ratios[k] : null,
    };
    start += x.frames;
    return entry;
  });
}

/** The settings the run used: in a run over several sessions, `num_subsets` is the total placed. */
function resolvedParams(input: ProjectRunInput): CadeconParams {
  const { params, subsets, source } = input;
  if (source.sessions.length < 2 || !subsets) return params;
  const total = subsets.perSession.reduce((a, b) => a + b, 0);
  return { ...params, subsets: { ...params.subsets, num_subsets: total } };
}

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
    links: s.sessions.map((x) => ({
      role: 'traces',
      run: s.calaRun,
      stream: x.ref,
      id_space: s.idSpace,
      artifact: 'cala-export',
      array: s.array,
      cells,
    })),
    config: {
      schema: CADECON_PARAMS_SCHEMA,
      params_version: CADECON_PARAMS_VERSION,
      requested: input.params as unknown as Record<string, unknown>,
      sources: input.sources,
      ignored: [],
      resolved: resolvedParams(input) as unknown as Record<string, unknown>,
      fingerprint: null,
    },
    derived: {},
    frame: null,
    stages: [],
    results: s.sessions.map((x) => ({
      scope: 'stream',
      stream: x.ref,
      sessions: [],
      status: input.rows ? 'written' : 'pending',
      artifact: CADECON_ARTIFACT,
      path: input.rows ? `${x.ref}/${ACTIVITY_FILE}` : null,
      id_space: s.idSpace,
      cells,
      created: t,
    })),
    record: {
      fs: { value: input.fs, source: input.fsSource },
      kernel: input.kernel,
      convergence: input.convergence,
      cells: input.source.selection,
      skipped_cells: input.rows
        ? input.rows.reduce((a, r) => a + r.skippedReason.filter((x) => x !== null).length, 0)
        : null,
      mode: s.mode,
      sessions: sessionRecords(input),
      kernel_spread: input.check?.spread ?? null,
      kernel_limits: input.limits,
      all_data_step: input.steps,
      spike_size: {
        scope: 'cell',
        rule: SPIKE_SIZE_RULE,
        gain_source: null,
      },
      subset_size: input.subsets
        ? {
            cells: input.subsets.cells,
            frames: input.subsets.frames,
            seconds: input.subsets.frames / input.fs,
          }
        : null,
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
 * never written). With `input.rows` each session's activity is written first, and `finish`
 * delivers a zip target's files. Call it again with the same `run` to update the run file in
 * place. Returns the run file and the new index.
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
    const sessions = file.record.sessions as Record<string, unknown>[];
    for (let k = 0; k < s.sessions.length; k++) {
      const x = s.sessions[k];
      const r = rows[k];
      const meta = {
        app_version: input.appVersion,
        created: now.toISOString(),
        source: {
          run: s.calaRun,
          stream: x.ref,
          id_space: s.idSpace,
          artifact: 'cala-export',
          array: s.array,
        },
        skipped_reason: r.skippedReason,
        kernel: input.kernel,
        fs: sessionFs(input, k),
        convergence: input.convergence,
        mode: s.mode,
        session: sessions[k],
        size_session: r.sizeSession.map((i) => (i === null ? null : s.sessions[i].ref)),
        spike_size_busiest_alone: r.spikeSizeBusiestAlone,
        run: file,
      };
      await opened.sink.writeFile(`${x.ref}/${ACTIVITY_FILE}`, (sink) =>
        writeCadeconActivity(sink, {
          activity: r.activity,
          frames: x.frames,
          cellIds: s.ids,
          alpha: r.alpha,
          baseline: r.baseline,
          pve: r.pve,
          spikeSize: r.spikeSize,
          samplingRateHz: sessionFs(input, k),
          frameTimes: x.frameTimes,
          meta,
        }),
      );
    }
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
