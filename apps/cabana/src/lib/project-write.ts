/**
 * Writes from the page into the open project: a behavior import and the project's CaBaNA
 * defaults. Each re-reads the project from its folder first, so a file another app changed since the
 * page opened is not overwritten with the page's older copy. Call them inside a click (the folder's
 * write permission and a download both need one).
 *
 * Without a writable folder (a folder picked through a file input, or a browser without the File
 * System Access API) an import is delivered as one zip to unpack into the animal folder, and the
 * project's defaults are not written: settings then save only as a downloaded config file.
 *
 * A built-in example's folder is in memory and writable: everything above writes there, and
 * {@link saveExampleCopy} copies the whole folder to disk.
 *
 * A folder of CaBaNA sessions gets its `calab-project/` at the first write; its sessions are always
 * the ones read from the CaBaNA files (`cabana-project.ts`).
 */
import type { SourceFile } from './cabana-folder-data.ts';
import { downloadBlob, zipFiles } from '@calab/io';
import {
  MemoryDir,
  PROJECT_DIR,
  sinkInDirectory,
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
import type { BehaviorImport, RunFile, RunLink } from '@calab/project';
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
import {
  adoptSavedCopy,
  folderSessions,
  isCabanaFolder,
  opened,
  pickDirectory,
  supportsFolderHandle,
  updateOpened,
} from './project-store.ts';
import { cabanaProject } from './cabana-project.ts';
import {
  CABANA_AUROC,
  CABANA_AUROC_FILE,
  CABANA_PETH,
  CABANA_PETH_FILE,
  CABANA_RESULTS,
  CABANA_RESULTS_FILE,
} from './cabana-app.ts';
import { aurocNpz } from './auroc-results.ts';
import { pethNpz } from './peth-results.ts';
import type { AurocRunView } from './auroc-store.ts';
import type { PethRunView } from './peth-store.ts';
import { cabanaRunFile, sessionArtifactPath } from './run-file.ts';
import { resultsNpz } from './place-results.ts';
import type { PlaceRunView } from './place-store.ts';
import { layersSettings } from './settings-store.ts';

/** Whether the open project's folder can be written (a folder handle, not a file-input pick). */
export function folderWritable(): boolean {
  const p = opened();
  return !!p?.folder.handle && typeof p.folder.handle.getDirectoryHandle === 'function';
}

export async function writableProjectDir(handle: ReadDirLike): Promise<WritableDirLike | null> {
  const h = handle as ReadDirLike & {
    requestPermission?: (o: { mode: 'readwrite' }) => Promise<PermissionState>;
  };
  if (typeof h.getDirectoryHandle !== 'function') return null;
  if (typeof h.requestPermission === 'function') {
    if ((await h.requestPermission({ mode: 'readwrite' })) !== 'granted') return null;
  }
  // A CaBaNA folder has no calab-project/ until its first write.
  return (await h.getDirectoryHandle(PROJECT_DIR, {
    create: isCabanaFolder(),
  })) as unknown as WritableDirLike;
}

/** The project as its folder holds it now. */
async function freshProject(p: OpenedProject): Promise<OpenedProject> {
  if (!p.folder.handle) return p;
  return isCabanaFolder()
    ? cabanaProject(p.folder, [...folderSessions().values()], new Date())
    : openProject(p.folder, new Date());
}

/**
 * Write a behavior import for `session`: into the project folder when it is writable, else as a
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
  const fresh = await freshProject(p);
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

/** What a run view holds that writing it needs. */
interface WritableRun {
  session: string;
  params: Record<string, unknown>;
  started: string;
  record: { core_version: string };
  quickLook?: boolean;
}

/**
 * Write an analysis run as a new `cabana` run: the results file `artifact` (bytes `npz`) below the
 * session's folder, the run file, and the index with the run. Into the project folder when it is
 * writable, else one zip with the same tree. A quick look is refused. Returns the run file and whether it went into the
 * folder.
 */
export async function saveCabanaRun(
  view: WritableRun,
  links: RunLink[],
  files: readonly SourceFile[],
  artifact: { kind: string; file: string },
  npz: Uint8Array,
): Promise<{ run: RunFile; inFolder: boolean }> {
  if (view.quickLook) throw new Error('A quick look is never saved: run the full analysis.');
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
  const idSpace = links.find((l) => l.role === 'traces' || l.role === 'activity')?.id_space ?? null;
  const path = sessionArtifactPath(view.session, artifact.file);
  const run = cabanaRunFile(
    target.id,
    {
      project: fresh.project.project.id,
      session: view.session,
      links,
      resolved: view.params,
      requested: view.params,
      sources: {},
      fingerprint: null,
      record: view.record,
      idSpace,
      started: view.started,
      appVersion: import.meta.env.VITE_APP_VERSION || 'dev',
      artifact: artifact.kind,
      path,
      files: files.map((f) => ({
        role: f.role,
        stream: null,
        path: f.path,
        bytes: f.bytes,
        sha256: f.sha256,
      })),
    },
    now,
  );
  await target.sink.writeFile(path, async (sink) => {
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

/** Write a place run (see {@link saveCabanaRun}). */
export const savePlaceRun = (view: PlaceRunView) =>
  saveCabanaRun(
    view,
    view.inputs.links,
    view.inputs.files,
    { kind: CABANA_RESULTS, file: CABANA_RESULTS_FILE },
    resultsNpz(view.results, view.cellIds),
  );

/** Write an auROC run (see {@link saveCabanaRun}). */
export const saveAurocRun = (view: AurocRunView) =>
  saveCabanaRun(
    view,
    view.inputs.links,
    view.inputs.files,
    { kind: CABANA_AUROC, file: CABANA_AUROC_FILE },
    aurocNpz(view.results, view.cellIds),
  );

/** Write a PETH run (see {@link saveCabanaRun}). */
export const savePethRun = (view: PethRunView) =>
  saveCabanaRun(
    view,
    view.inputs.links,
    view.inputs.files,
    { kind: CABANA_PETH, file: CABANA_PETH_FILE },
    pethNpz(view.results, view.cellIds),
  );

export { CABANA_SPEC, CABANA_RESULTS_FILE };

/** Where {@link saveExampleCopy} put the copy. */
export interface ExampleCopy {
  /** The folder's name (a suffix is added when the picked folder already holds one so named). */
  name: string;
  /** True: written into a picked folder, which the page now uses; false: downloaded as a zip. */
  inFolder: boolean;
}

/**
 * Save a copy of the open example (its generated files and every run and setting written since)
 * as a new animal folder: inside a folder the user picks, which the page then reads and writes, or,
 * without the File System Access API, as a zip to unpack. Null when the picker was cancelled. Call
 * it inside a click.
 */
export async function saveExampleCopy(): Promise<ExampleCopy | null> {
  const p = opened();
  if (!(p?.folder.handle instanceof MemoryDir)) throw new Error('No example project is open.');
  const files = p.folder.handle.allFiles();
  const base = p.folder.rootName;
  if (!supportsFolderHandle()) {
    const zip = Object.fromEntries([...files].map(([path, b]) => [`${base}/${path}`, b]));
    downloadBlob(`${base}.zip`, new Blob([zipFiles(zip)], { type: 'application/zip' }));
    return { name: base, inFolder: false };
  }
  const parent = (await pickDirectory('readwrite')) as (ReadDirLike & WritableDirLike) | null;
  if (!parent) return null;
  const taken = new Set<string>();
  for await (const k of parent.keys()) taken.add(k);
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
  const dir = (await parent.getDirectoryHandle(name, {
    create: true,
  })) as unknown as ReadDirLike & WritableDirLike;
  const sink = sinkInDirectory(dir, name);
  for (const [path, bytes] of files)
    await sink.writeFile(path, async (s) => {
      await s.write(bytes);
    });
  adoptSavedCopy({ rootName: name, handle: dir, entries: [] });
  return { name, inFolder: true };
}
