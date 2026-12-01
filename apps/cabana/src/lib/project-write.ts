/**
 * Writes from the page into the open project: a behaviour import and the project's CaBaNA
 * defaults. Each re-reads the project from its folder first, so a file another app changed since the
 * page opened is not overwritten with the page's older copy. Call them inside a click (the folder's
 * write permission and a download both need one).
 *
 * Without a writable folder (a folder picked through a file input, or a browser without the File
 * System Access API) an import is delivered as one zip to unpack into the animal folder, and the
 * project's defaults are not written: settings then save only as a downloaded config file.
 */
import { downloadBlob } from '@calab/io';
import {
  PROJECT_DIR,
  openProject,
  writeProject,
  type OpenedProject,
  type ReadDirLike,
  type WritableDirLike,
} from '@calab/project';
import { CABANA_APP, CABANA_SPEC } from './cabana-app.ts';
import { CABANA_PARAMS_VERSION } from '../params/schema.ts';
import {
  writeBehaviorImport,
  type Answers,
  type ImportTarget,
  type ImportWritten,
} from './behavior-import.ts';
import type { BehaviorImport, RunFile } from '@calab/project';
import {
  INDEX_FILE,
  PROJECT_FILE,
  RUN_FILE,
  fileText,
  projectRunSink,
  projectZipSink,
  runIdFor,
  withRun,
} from '@calab/project';
import { opened, updateOpened } from './project-store.ts';
import { CABANA_RESULTS_FILE } from './cabana-app.ts';
import { placeArtifactPath, placeRunFile } from './place-run.ts';
import { resultsNpz } from './place-results.ts';
import type { PlaceRunView } from './place-store.ts';
import { layersSettings } from './settings-store.ts';

/** Whether the open project's folder can be written (a folder handle, not a file-input pick). */
export function folderWritable(): boolean {
  const p = opened();
  return !!p?.folder.handle && typeof p.folder.handle.getDirectoryHandle === 'function';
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

/** The project as its folder holds it now. */
async function freshProject(p: OpenedProject): Promise<OpenedProject> {
  return p.folder.handle ? openProject(p.folder, new Date()) : p;
}

/**
 * Write a behaviour import for `session`: into the project folder when it is writable, else as a
 * zip. Returns what was written and whether it went into the folder.
 */
export async function saveBehaviorImport(
  imported: BehaviorImport,
  choices: Answers,
  started: string,
): Promise<{ written: ImportWritten; inFolder: boolean }> {
  const p = opened();
  if (!p) throw new Error('No project is open.');
  const dir = p.folder.handle ? await writableProjectDir(p.folder.handle) : null;
  const target: ImportTarget = dir
    ? { kind: 'folder', dir, label: p.folder.rootName }
    : { kind: 'zip', deliver: (name, blob) => downloadBlob(name, blob) };
  const fresh = await freshProject(p);
  const written = await writeBehaviorImport(
    target,
    {
      project: fresh.project,
      index: fresh.index,
      imported,
      choices,
      started,
      appVersion: import.meta.env.VITE_APP_VERSION || 'dev',
    },
    new Date(),
  );
  if (dir) updateOpened({ ...fresh, project: written.project, index: written.index });
  return { written, inFolder: !!dir };
}

/**
 * Write the settings on screen as the project's CaBaNA defaults (the project file). Returns false
 * when the folder is not writable or the browser did not grant it.
 */
export async function saveProjectDefaults(): Promise<boolean> {
  const p = opened();
  if (!p?.folder.handle) return false;
  const dir = await writableProjectDir(p.folder.handle);
  if (!dir) return false;
  const fresh = await openProject(p.folder, new Date());
  const project = {
    ...fresh.project,
    project: { ...fresh.project.project, updated: new Date().toISOString() },
    defaults: {
      ...fresh.project.defaults,
      [CABANA_APP]: { params_version: CABANA_PARAMS_VERSION, params: layersSettings() },
    },
  };
  await writeProject(dir, project, fresh.index);
  updateOpened({ ...fresh, project });
  return true;
}

/**
 * Write a place run as a new `cabana` run: `cabana-results.npz` below the session's folder, the run
 * file, and the index with the run. Into the project folder when it is writable, else one zip with
 * the same tree. Returns the run file and whether it went into the folder.
 */
export async function savePlaceRun(
  view: PlaceRunView,
): Promise<{ run: RunFile; inFolder: boolean }> {
  const p = opened();
  if (!p) throw new Error('No project is open.');
  const dir = p.folder.handle ? await writableProjectDir(p.folder.handle) : null;
  const fresh = await freshProject(p);
  const now = new Date();
  const taken = new Set(fresh.index.runs.map((r) => r.id));
  const wanted = runIdFor(now, CABANA_APP, taken);
  const target = dir
    ? await projectRunSink(dir, wanted, p.folder.rootName)
    : projectZipSink(wanted, (name, blob) => downloadBlob(name, blob));
  const idSpace =
    view.inputs.links.find((l) => l.role === 'traces' || l.role === 'activity')?.id_space ?? null;
  const run = placeRunFile(
    target.id,
    {
      project: fresh.project.project.id,
      inputs: view.inputs,
      resolved: view.params,
      requested: view.params,
      sources: {},
      fingerprint: null,
      record: view.record,
      idSpace,
      started: view.started,
      appVersion: import.meta.env.VITE_APP_VERSION || 'dev',
    },
    now,
  );
  const npz = resultsNpz(view.results, view.cellIds);
  await target.sink.writeFile(placeArtifactPath(view.session), async (sink) => {
    await sink.write(npz);
  });
  await target.sink.writeText(RUN_FILE, fileText('run', run));
  const index = withRun(fresh.index, run, target.folder, now);
  if (target.sink.writeProjectText) {
    await target.sink.writeProjectText(PROJECT_FILE, fileText('project', fresh.project));
    await target.sink.writeProjectText(INDEX_FILE, fileText('index', index));
  } else if (dir) await writeProject(dir, fresh.project, index);
  await target.sink.finish();
  if (dir) updateOpened({ ...fresh, index });
  return { run, inFolder: !!dir };
}

export { CABANA_SPEC, CABANA_RESULTS_FILE };
