/**
 * CaDecon's open animal project: the folder, its streams, the stream (or the sessions of a cala
 * Joint run) whose cala traces are loaded, and saving a finished run into the project
 * (`project-run.ts`).
 *
 * The load is tied to the trace matrix it put into the import store: once other data is loaded
 * (a file, a demo, Change Data), `projectSource()` is null and a save is refused, so a result is
 * never written under another stream's cell ids.
 */
import { createMemo, createSignal, untrack } from 'solid-js';
import type { NpyResult } from '@calab/core';
import { errMsg } from '@calab/core';
import { validateTraceData } from '@calab/io';
import {
  PROJECT_DIR,
  type PickedFile,
  type ReadDirLike,
  type WritableDirLike,
} from '@calab/project';
import { importStore, samplingRate } from './data-store.ts';
import {
  cellResultLookup,
  convergenceHistory,
  runKernel,
  convergedAtIteration,
  runError,
  runState,
  sessionCheck,
  kernelLimits,
  allDataSteps,
  markResultsKept,
  type TraceResultEntry,
} from './iteration-store.ts';
import { maxFiringRate } from './algorithm-store.ts';
import { nonFiniteBySession, runSessions, setSessionTable } from './session-store.ts';
import {
  currentParams,
  paramSources,
  runSnapshot,
  setRunObserver,
  type RunEnd,
} from './cadecon-app.ts';
import {
  jointGroups,
  openProject,
  readJointTraces,
  readStreamTraces,
  sessionStart,
  streamRows,
  streamSource,
  type OpenedProject,
  type ProjectFolder,
  type ProjectTraces,
} from './project-source.ts';
import {
  RESET_REASON,
  STOPPED_BY_USER,
  activityRows,
  openProjectRun,
  recordProjectRun,
  type ActivityRows,
  type KernelSummary,
  type OpenedProjectRun,
  type ProjectRunInput,
  type ProjectRunTarget,
  type ProjectSource,
} from './project-run.ts';
import { downloadBlob } from './results-export.ts';

/** A project load (one stream, or the sessions of a cala Joint run) in the import store. */
export interface LoadedStream {
  source: ProjectSource;
  /** The matrix put into the import store (identity marks it as still loaded). */
  data: NpyResult;
}

const [opened, setOpened] = createSignal<OpenedProject | null>(null);
const [openError, setOpenError] = createSignal<string | null>(null);
const [busy, setBusy] = createSignal<string | null>(null);
const [loaded, setLoaded] = createSignal<LoadedStream | null>(null);
/** The run id and where the last save went, for the save button's message. */
const [lastSave, setLastSave] = createSignal<{
  run: string;
  where: string;
  /** The saved run's start (`RunSnapshot.started`). */
  started: string | undefined;
} | null>(null);

/** The open project's streams, with their current cala and CaDecon results. */
const rows = createMemo(() => {
  const p = opened();
  return p ? streamRows(p) : [];
});

/** The open project's cala Joint runs (sessions that can be loaded together). */
const joints = createMemo(() => {
  const p = opened();
  return p ? jointGroups(p) : [];
});

/** The project stream whose traces the import store holds; null for any other data. */
const projectSource = createMemo<LoadedStream | null>(() => {
  const l = loaded();
  return l && importStore.parsedData() === l.data ? l : null;
});

/**
 * Whether loading a stream takes only the cells that pass cala's QC (the default), as cala's own
 * CaDecon hand-off does, or every cell of the export. Read when a stream is loaded.
 */
const [passQcOnly, setPassQcOnly] = createSignal(true);
/** Why the run file could not be written when the run started or ended (the run goes on). */
const [runFileError, setRunFileError] = createSignal<string | null>(null);

export {
  opened,
  openError,
  busy,
  rows,
  joints,
  projectSource,
  lastSave,
  passQcOnly,
  setPassQcOnly,
  runFileError,
};

type PickerWindow = { showDirectoryPicker?: (o: { mode: 'read' }) => Promise<ReadDirLike> };

/** Whether this browser opens folders through the File System Access API (writable later). */
export function supportsFolderHandle(): boolean {
  return typeof (window as PickerWindow).showDirectoryPicker === 'function';
}

async function openFolder(folder: ProjectFolder): Promise<void> {
  setOpenError(null);
  setBusy('Reading the project...');
  try {
    setOpened(await openProject(folder, new Date()));
    setLastSave(null);
  } catch (e) {
    setOpened(null);
    setOpenError(errMsg(e));
  } finally {
    setBusy(null);
  }
}

/** Open an animal folder through the directory picker. Resolves when cancelled. */
export async function pickProjectFolder(): Promise<void> {
  const show = (window as PickerWindow).showDirectoryPicker;
  if (!show) return;
  let handle: ReadDirLike;
  try {
    handle = await show.call(window, { mode: 'read' });
  } catch (e) {
    if ((e as { name?: string }).name === 'AbortError') return;
    setOpenError(`Could not open the folder: ${errMsg(e)}`);
    return;
  }
  await openFolder({ rootName: handle.name, handle, entries: [] });
}

/** Open an animal folder from the files of a `webkitdirectory` input (read-only). */
export async function openProjectFiles(files: readonly File[]): Promise<void> {
  const entries: PickedFile[] = files.map((file) => ({
    file,
    relPath: file.webkitRelativePath || file.name,
  }));
  const rootName = entries[0]?.relPath.split('/')[0] ?? '';
  await openFolder({ rootName, handle: null, entries });
}

/** Close the project (the loaded data stays). */
export function closeProject(): void {
  setOpened(null);
  setOpenError(null);
  setLastSave(null);
}

/**
 * Put project traces into the import store with their session table. One stream keeps the
 * export's frame rate (a rate the export does not know, 0, is left unset, so the import asks for
 * it); several sessions take their frame-weighted mean rate.
 */
function putTraces({ traces, ...source }: ProjectTraces): void {
  const shape = [source.ids.length, source.frames];
  const data: NpyResult = { data: traces, shape, dtype: '<f4', fortranOrder: false };
  const fps =
    source.sessions.reduce((a, x) => a + x.fps * x.frames, 0) / Math.max(1, source.frames);
  importStore.resetImport();
  importStore.setDataSource('file');
  importStore.setParsedData(data);
  importStore.setDimensionsConfirmed(true);
  importStore.setSwapped(false);
  importStore.setSamplingRate(fps > 0 ? fps : null);
  importStore.setValidationResult(validateTraceData(traces, shape));
  let start = 0;
  const spans = source.sessions.map((x) => {
    const span = { ref: x.ref, start, frames: x.frames, fs: x.fps, kernelRows: x.qcPass };
    start += x.frames;
    return span;
  });
  const nonFinite =
    spans.length > 1 ? nonFiniteBySession(traces, source.ids.length, source.frames, spans) : [null];
  setSessionTable(
    data,
    spans.map((x, k) => ({ ...x, nonFinite: nonFinite[k] })),
  );
  setLoaded({ source, data });
  setLastSave(null);
}

/** Load stream `ref`'s cala traces into the import store. */
export async function loadStream(ref: string): Promise<void> {
  const p = opened();
  if (!p) return;
  setOpenError(null);
  setBusy(`Reading the cala traces of ${ref}...`);
  try {
    putTraces(streamSource(await readStreamTraces(p, ref, passQcOnly()), sessionStart(p, ref)));
  } catch (e) {
    setOpenError(errMsg(e));
  } finally {
    setBusy(null);
  }
}

/**
 * Load several sessions of one cala Joint run together (`refs` in recording order): the union of
 * their QC-passing cells by all their frames, one run over every session. Refused with the reason
 * in `openError` as `readJointTraces` says.
 */
export async function loadJoint(refs: readonly string[]): Promise<void> {
  const p = opened();
  if (!p) return;
  setOpenError(null);
  setBusy(`Reading the cala traces of ${refs.length} sessions...`);
  try {
    putTraces(await readJointTraces(p, refs, passQcOnly(), maxFiringRate()));
  } catch (e) {
    setOpenError(errMsg(e));
  } finally {
    setBusy(null);
  }
}

/** The run's kernel as the final pass solved with it (null fields: no fit was made). */
function kernelSummary(): KernelSummary {
  const k = runKernel();
  return {
    tau_rise: k.tauRise,
    tau_decay: k.tauDecay,
    beta: k.beta,
    tau_rise_fast: k.tauRiseFast,
    tau_decay_fast: k.tauDecayFast,
    beta_fast: k.betaFast,
    residual: k.residual,
  };
}

/** Each cell's result of the run's final pass (over every frame), by row. */
const finalCells = createMemo(() => {
  const out = new Map<number, TraceResultEntry>();
  for (const [c, r] of cellResultLookup()) if (r.subsetIdx === -1) out.set(c, r);
  return out;
});

/** Where the run's frame rate came from: the exports, or the user when the export did not know it. */
function fsSource(src: LoadedStream): 'export' | 'user' {
  return src.source.sessions.every((x) => x.fps > 0) ? 'export' : 'user';
}

/** Each session's artifact rows of the run on screen, in session order. */
function sessionRows(src: LoadedStream): ActivityRows[] {
  const spans = runSessions();
  const total = src.source.frames;
  return src.source.sessions.map((x, k) =>
    activityRows(src.source.ids.length, x.frames, finalCells(), spans[k]?.nonFinite ?? null, {
      index: k,
      start: spans[k]?.start ?? 0,
      total,
    }),
  );
}

/** Why the run on screen cannot be saved into the project, or null when it can. */
export function saveBlocker(): string | null {
  const src = projectSource();
  if (!opened()) return 'No project is open.';
  if (!src) return 'The data on screen is not a project stream.';
  if (runState() !== 'complete') return 'Run the solver first.';
  if (runSnapshot()?.data !== src.data) return 'The results on screen were made from other data.';
  if (finalCells().size === 0)
    return 'The run stopped before its final pass: there are no final results to save.';
  const fs = samplingRate();
  if (!fs || !(fs > 0)) return 'The sampling rate is not known.';
  const saved = lastSave();
  if (saved && saved.started === runSnapshot()?.started) return `Saved as run ${saved.run}.`;
  return null;
}

async function writableProjectDir(handle: ReadDirLike): Promise<WritableDirLike | null> {
  const h = handle as ReadDirLike & {
    requestPermission?: (o: { mode: 'readwrite' }) => Promise<PermissionState>;
  };
  if (typeof h.getDirectoryHandle !== 'function') return null;
  if (typeof h.requestPermission === 'function') {
    if ((await h.requestPermission({ mode: 'readwrite' })) !== 'granted') return null;
  }
  return (await h.getDirectoryHandle(PROJECT_DIR)) as unknown as WritableDirLike;
}

/** The run file's input for the loaded stream and the run on screen; no results, no end yet. */
function runInput(
  p: OpenedProject,
  src: LoadedStream,
  fs: number,
  snap: NonNullable<ReturnType<typeof runSnapshot>>,
): ProjectRunInput {
  const params = snap.params;
  return {
    project: p.project,
    index: p.index,
    source: src.source,
    rows: null,
    fs,
    fsSource: fsSource(src),
    params,
    sources: paramSources(params, src.source.mode === 'joint'),
    kernel: null,
    convergence: null,
    check: null,
    limits: null,
    steps: null,
    subsets: snap.subsets,
    started: snap.started,
    status: 'running',
    stopped: null,
    appVersion: import.meta.env.VITE_APP_VERSION || 'dev',
  };
}

/**
 * The run folder opened when a run on project data started: the run file is on disk from then
 * on (`running`), so an interrupted run leaves a trace. Only with a writable project folder;
 * otherwise (no handle, permission denied) the run is written whole at Save, as one zip.
 */
interface ActiveRun {
  /** `RunSnapshot.started` of the run it belongs to. */
  started: string;
  run: OpenedProjectRun;
  /** The run ended (its file says so) and may be saved. */
  ended: boolean;
}
let active: ActiveRun | null = null;
/** Run-file writes in order: a run's end waits for its start, and Save waits for both. */
let chain: Promise<void> = Promise.resolve();

function enqueue(job: () => Promise<void>): Promise<void> {
  const next = chain.then(job).catch((e: unknown) => {
    setRunFileError(errMsg(e));
  });
  chain = next;
  return next;
}

/** Update the run file of `a` with `patch` (its status, end and kernel), index included. */
async function updateActive(
  a: ActiveRun,
  patch: Partial<
    Pick<
      ProjectRunInput,
      'status' | 'stopped' | 'kernel' | 'convergence' | 'check' | 'limits' | 'steps'
    >
  >,
): Promise<void> {
  const p = opened();
  const src = projectSource();
  const snap = runSnapshot();
  const fs = samplingRate();
  if (!p || !src || !snap || snap.started !== a.started || !fs) return;
  const out = await recordProjectRun(
    a.run,
    { ...runInput(p, src, fs, snap), ...patch },
    new Date(),
    false,
  );
  setOpened({ ...p, index: out.index });
}

/** Mark the unsaved run `a` as ended without results (they stay `pending` until Save). */
function endRun(a: ActiveRun, how: RunEnd): Promise<void> {
  if (how === 'complete') {
    const stoppedByUser = runSnapshot()?.stoppedByUser ?? false;
    const history = convergenceHistory();
    const convergedAt = convergedAtIteration();
    return updateActive(a, {
      status: stoppedByUser ? 'stopped' : 'finished',
      stopped: stoppedByUser ? STOPPED_BY_USER : null,
      kernel: kernelSummary(),
      convergence: {
        num_iterations: history.length,
        converged: convergedAt !== null,
        converged_at_iteration: convergedAt,
      },
      check: sessionCheck(),
      limits: kernelLimits(),
      steps: allDataSteps(),
    });
  }
  return updateActive(a, {
    status: 'stopped',
    stopped:
      how === 'error'
        ? `Failed: ${runError() ?? 'the solver stopped with an error.'}`
        : RESET_REASON,
  });
}

/**
 * Open the run's folder and write its run file as `running`, inside the click that started the
 * run (the folder's write permission needs one). A failure is `runFileError`; the run goes on.
 */
function runStarted(): void {
  const prev = active;
  active = null;
  const p = opened();
  const src = projectSource();
  const snap = runSnapshot();
  const fs = samplingRate();
  if (!p?.folder.handle || !src || !snap || snap.data !== src.data || !fs) {
    if (prev && !prev.ended) void enqueue(() => untrack(() => endRun(prev, 'reset')));
    return;
  }
  setRunFileError(null);
  const dir = untrack(() => writableProjectDir(p.folder.handle!));
  // Observer callbacks run outside any tracked scope; the reads below are one-time.
  // eslint-disable-next-line solid/reactivity
  void enqueue(async () => {
    if (prev && !prev.ended) await endRun(prev, 'reset');
    const target = await dir;
    if (!target) return;
    const fresh = opened();
    if (!fresh) return;
    const run = await openProjectRun(
      { kind: 'folder', dir: target, label: fresh.folder.rootName },
      fresh.index,
      new Date(snap.started),
    );
    const a: ActiveRun = { started: snap.started, run, ended: false };
    active = a;
    const out = await recordProjectRun(run, runInput(fresh, src, fs, snap), new Date(), false);
    setOpened({ ...fresh, index: out.index });
  });
}

function runEnded(how: RunEnd): void {
  const a = active;
  if (!a || a.ended) return;
  a.ended = true;
  if (how === 'reset') active = null;
  void enqueue(() => untrack(() => endRun(a, how)));
}

setRunObserver({ started: runStarted, ended: runEnded });

/**
 * Save the finished run into the project (inside a click: the folder's write permission and a
 * download both need one). A run whose file was written at its start is completed in its own
 * folder; otherwise the run folder and the index download as one zip to unpack into the animal
 * folder.
 */
export async function saveToProject(): Promise<void> {
  const blocked = saveBlocker();
  const src = projectSource();
  const fs = samplingRate();
  if (blocked || !opened() || !src || !fs) throw new Error(blocked ?? 'Nothing to save.');
  setBusy('Saving to the project...');
  try {
    await chain;
    const p = opened()!;
    const snap = runSnapshot();
    const mine = active && active.started === snap?.started ? active : null;
    const dir = mine || !p.folder.handle ? null : await writableProjectDir(p.folder.handle);
    const target: ProjectRunTarget = dir
      ? { kind: 'folder', dir, label: p.folder.rootName }
      : { kind: 'zip', deliver: (name, blob) => downloadBlob(name, blob) };
    const started = new Date(snap?.started ?? Date.now());
    const run = mine?.run ?? (await openProjectRun(target, p.index, started));
    const params = snap?.params ?? currentParams();
    const history = convergenceHistory();
    const convergedAt = convergedAtIteration();
    const stoppedByUser = snap?.stoppedByUser ?? false;
    const out = await recordProjectRun(
      run,
      {
        project: p.project,
        index: p.index,
        source: src.source,
        rows: sessionRows(src),
        fs,
        fsSource: fsSource(src),
        params,
        sources: paramSources(params, src.source.mode === 'joint'),
        kernel: kernelSummary(),
        convergence: {
          num_iterations: history.length,
          converged: convergedAt !== null,
          converged_at_iteration: convergedAt,
        },
        check: sessionCheck(),
        limits: kernelLimits(),
        steps: allDataSteps(),
        subsets: snap?.subsets ?? null,
        started: snap?.started ?? started.toISOString(),
        status: stoppedByUser ? 'stopped' : 'finished',
        stopped: stoppedByUser ? STOPPED_BY_USER : null,
        appVersion: import.meta.env.VITE_APP_VERSION || 'dev',
      },
      new Date(),
      true,
    );
    if (mine) active = null;
    setOpened({ ...p, index: out.index });
    markResultsKept();
    setLastSave({
      run: out.run.run.id,
      started: snap?.started,
      where:
        run.target.kind === 'folder'
          ? `${p.folder.rootName}/${PROJECT_DIR}/${out.folder}`
          : `a zip to unpack into ${p.folder.rootName}/`,
    });
  } finally {
    setBusy(null);
  }
}
