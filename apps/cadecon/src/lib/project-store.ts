/**
 * CaDecon's open animal project: the folder, its streams, the stream whose cala traces are loaded,
 * and saving a finished run into the project (`project-run.ts`).
 *
 * The loaded stream is tied to the trace matrix it put into the import store: once other data is
 * loaded (a file, a demo, Change Data), `projectSource()` is null and a save is refused, so a
 * result is never written under another stream's cell ids.
 */
import { createMemo, createSignal } from 'solid-js';
import type { NpyResult } from '@calab/core';
import { errMsg } from '@calab/core';
import { validateTraceData } from '@calab/io';
import {
  PROJECT_DIR,
  type PickedFile,
  type ReadDirLike,
  type WritableDirLike,
} from '@calab/project';
import { importStore, nonFiniteCounts, samplingRate } from './data-store.ts';
import {
  cellResultLookup,
  convergenceHistory,
  convergedAtIteration,
  runState,
  type TraceResultEntry,
} from './iteration-store.ts';
import { currentParams, paramSources, runSnapshot } from './cadecon-app.ts';
import {
  openProject,
  readStreamTraces,
  streamRows,
  type OpenedProject,
  type ProjectFolder,
  type StreamTraces,
} from './project-source.ts';
import {
  activityRows,
  writeProjectRun,
  type KernelSummary,
  type ProjectRunTarget,
} from './project-run.ts';
import { downloadBlob } from './results-export.ts';

/** A stream's cala traces as loaded into the import store. */
export interface LoadedStream {
  source: Omit<StreamTraces, 'traces'>;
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

/** The project stream whose traces the import store holds; null for any other data. */
const projectSource = createMemo<LoadedStream | null>(() => {
  const l = loaded();
  return l && importStore.parsedData() === l.data ? l : null;
});

export { opened, openError, busy, rows, projectSource, lastSave };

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
 * Load stream `ref`'s cala traces into the import store, with the export's frame rate. A rate
 * the export does not know (0) is left unset, so the import asks for it.
 */
export async function loadStream(ref: string): Promise<void> {
  const p = opened();
  if (!p) return;
  setOpenError(null);
  setBusy(`Reading the cala traces of ${ref}...`);
  try {
    const { traces, ...source } = await readStreamTraces(p, ref);
    const shape = [source.ids.length, source.frames];
    const data: NpyResult = { data: traces, shape, dtype: '<f4', fortranOrder: false };
    importStore.resetImport();
    importStore.setDataSource('file');
    importStore.setParsedData(data);
    importStore.setDimensionsConfirmed(true);
    importStore.setSwapped(false);
    importStore.setSamplingRate(source.fps > 0 ? source.fps : null);
    importStore.setValidationResult(validateTraceData(traces, shape));
    setLoaded({ source, data });
    setLastSave(null);
  } catch (e) {
    setOpenError(errMsg(e));
  } finally {
    setBusy(null);
  }
}

/** The kernel of the last iteration (null fields: no fit was made). */
function kernelSummary(): KernelSummary {
  const h = convergenceHistory();
  const k = h.length > 0 ? h[h.length - 1] : null;
  return {
    tau_rise: k?.tauRise ?? null,
    tau_decay: k?.tauDecay ?? null,
    beta: k?.beta ?? null,
    tau_rise_fast: k?.tauRiseFast ?? null,
    tau_decay_fast: k?.tauDecayFast ?? null,
    beta_fast: k?.betaFast ?? null,
    residual: k ? k.residual : null,
  };
}

/** Each cell's result of the run's final pass (over every frame), by row. */
const finalCells = createMemo(() => {
  const out = new Map<number, TraceResultEntry>();
  for (const [c, r] of cellResultLookup()) if (r.subsetIdx === -1) out.set(c, r);
  return out;
});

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

/**
 * Save the finished run into the project (inside a click: the folder's write permission and a
 * download both need one). Without a writable folder the run folder and the index download as
 * one zip to unpack into the animal folder.
 */
export async function saveToProject(): Promise<void> {
  const blocked = saveBlocker();
  const p = opened();
  const src = projectSource();
  const fs = samplingRate();
  if (blocked || !p || !src || !fs) throw new Error(blocked ?? 'Nothing to save.');
  setBusy('Saving to the project...');
  try {
    const dir = p.folder.handle ? await writableProjectDir(p.folder.handle) : null;
    const target: ProjectRunTarget = dir
      ? { kind: 'folder', dir, label: p.folder.rootName }
      : { kind: 'zip', deliver: (name, blob) => downloadBlob(name, blob) };
    const snap = runSnapshot();
    const params = snap?.params ?? currentParams();
    const history = convergenceHistory();
    const convergedAt = convergedAtIteration();
    const out = await writeProjectRun(
      target,
      {
        project: p.project,
        index: p.index,
        source: src.source,
        rows: activityRows(
          src.source.ids.length,
          src.source.frames,
          finalCells(),
          nonFiniteCounts(),
        ),
        fs,
        fsSource: src.source.fps > 0 ? 'export' : 'user',
        params,
        sources: paramSources(params),
        kernel: kernelSummary(),
        convergence: {
          num_iterations: history.length,
          converged: convergedAt !== null,
          converged_at_iteration: convergedAt,
        },
        started: snap?.started ?? new Date().toISOString(),
        stoppedByUser: snap?.stoppedByUser ?? false,
        appVersion: import.meta.env.VITE_APP_VERSION || 'dev',
      },
      new Date(),
    );
    setOpened({ ...p, index: out.index });
    setLastSave({
      run: out.run.run.id,
      started: snap?.started,
      where: dir
        ? `${p.folder.rootName}/${PROJECT_DIR}/${out.folder}`
        : `a zip to unpack into ${p.folder.rootName}/`,
    });
  } finally {
    setBusy(null);
  }
}
