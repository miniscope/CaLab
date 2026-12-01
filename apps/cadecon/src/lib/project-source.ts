/**
 * Reading an animal project for CaDecon: the project file, the run files (the index is rebuilt
 * from them), each stream's current cala result and CaDecon result, and the traces of a stream's
 * cala result through `openCalaExport`. Through the animal folder's handle, or read-only from the
 * files of a folder picked through a file input. Nothing here writes; see `project-run.ts`.
 */
import { CALA_EXPORT_FORMAT, openCalaExport, type CalaTraceKind } from '@calab/io';
import {
  PROJECT_DIR,
  PROJECT_FILE,
  INDEX_FILE,
  currentResult,
  existingDir,
  fileAt,
  fileInEntries,
  findRunFiles,
  idSpaceOf,
  projectFilesFromEntries,
  readIndexFile,
  readProjectFile,
  readProjectFiles,
  rebuildIndex,
  staleLinks,
  streamRef,
  type IndexFile,
  type IndexStream,
  type PickedFile,
  type ProjectFile,
  type ReadDirLike,
  type StreamResult,
} from '@calab/project';
import { CADECON_APP } from './cadecon-params.ts';

/** The app id of cala's entries in project files. */
export const CALA_APP = 'cala';

/** An animal folder (the folder holding `calab-project/`) as it was opened. */
export interface ProjectFolder {
  /** The animal folder's name. */
  rootName: string;
  /** Its handle (File System Access API); null when it was picked through a file input. */
  handle: ReadDirLike | null;
  /** The files of a folder picked through a file input (`relPath` starts with `rootName`). */
  entries: readonly PickedFile[];
}

/** A project as CaDecon reads it. */
export interface OpenedProject {
  folder: ProjectFolder;
  project: ProjectFile;
  /** Rebuilt from the run files; streams from `calab-index.json` when it reads, else the project file. */
  index: IndexFile;
  /** Files that were not read, each with the reason. */
  notes: string[];
}

/** One stream of the project, as CaDecon lists it. */
export interface StreamRow {
  session: string;
  sessionLabel: string | null;
  ref: string;
  role: string;
  /** cala's current result for the stream: what CaDecon reads. */
  cala: StreamResult | null;
  /** CaDecon's current result for the stream. */
  cadecon: StreamResult | null;
  /** The CaDecon result was made from a cala result that is no longer cala's current one. */
  stale: boolean;
}

/** The traces of a stream's cala result, cell after cell, with what a run file's link names. */
export interface StreamTraces {
  ref: string;
  /** The cala run whose result was read. */
  calaRun: string;
  /** The cala result's id space (the cell ids' origin); CaDecon's result keeps it. */
  idSpace: string;
  /** The matrix read: `traces_signed` when the export has it, else `traces`. */
  array: Extract<CalaTraceKind, 'traces' | 'traces_signed'>;
  /** cala cell ids, the row order of `traces`. */
  ids: Uint32Array;
  /** Frames per cell (T). */
  frames: number;
  /** Frames per second from the export, Hz; 0 when the export does not know it. */
  fps: number;
  /** Per-frame times, seconds (NaN when unknown). */
  frameTimes: Float64Array;
  /** `ids.length * frames` values, cell after cell. */
  traces: Float32Array;
}

/** `<animal>/calab-project` through the handle, or null when it is not there. */
export async function projectDirOf(folder: ProjectFolder): Promise<ReadDirLike | null> {
  return folder.handle ? existingDir(folder.handle, PROJECT_DIR) : null;
}

/** The streams of a project file as index entries (what is known without scanning videos). */
function projectStreams(project: ProjectFile): IndexStream[] {
  return project.sessions.flatMap((s) =>
    s.streams.map((x) => ({
      ref: streamRef(s.id, x.id),
      role: x.role,
      start: s.start,
      frames: x.frames,
      fps: null,
      width: null,
      height: null,
      bit_depth: null,
      missing: false,
      previous_refs: x.previous_ids,
    })),
  );
}

/**
 * Open the project of an animal folder. Throws when the folder holds no readable
 * `calab-project/calab-project.json` (it is never made here: cala makes projects).
 */
export async function openProject(folder: ProjectFolder, now: Date): Promise<OpenedProject> {
  let files;
  if (folder.handle) {
    const dir = await projectDirOf(folder);
    files = dir ? await readProjectFiles(dir) : [];
  } else files = await projectFilesFromEntries(folder.entries, folder.rootName);
  const pf = files.find((f) => f.path === PROJECT_FILE);
  if (!pf)
    throw new Error(
      `${folder.rootName} holds no ${PROJECT_DIR}/${PROJECT_FILE}. Open the animal folder that cala made a project of.`,
    );
  const read = readProjectFile(pf.text);
  if (!read.ok) throw new Error(`${PROJECT_FILE} could not be read: ${read.error}`);
  const found = findRunFiles(files);
  const notes = found.refused.map((f) => `${f.path}: ${f.error}`);
  const idx = files.find((f) => f.path === INDEX_FILE);
  const cached = idx ? readIndexFile(idx.text) : null;
  const streams = cached?.ok ? cached.value.streams : projectStreams(read.value);
  return {
    folder,
    project: read.value,
    index: rebuildIndex(found.runs, streams, now),
    notes,
  };
}

/** Whether CaDecon run `run`'s traces link for stream `ref` points at a cala result no longer current. */
export function isStale(
  p: Pick<OpenedProject, 'index' | 'project'>,
  run: string,
  ref: string,
): boolean {
  return staleLinks(p.index, p.project.current, run).some(
    (l) => l.role === 'traces' && l.stream === ref,
  );
}

/** Every stream of the project in session order, with its current cala and CaDecon results. */
export function streamRows(p: Pick<OpenedProject, 'index' | 'project'>): StreamRow[] {
  return p.project.sessions.flatMap((s) =>
    s.streams.map((x) => {
      const ref = streamRef(s.id, x.id);
      const cadecon = currentResult(p.index, p.project.current, CADECON_APP, ref);
      return {
        session: s.id,
        sessionLabel: s.label,
        ref,
        role: x.role,
        cala: currentResult(p.index, p.project.current, CALA_APP, ref),
        cadecon,
        stale: cadecon !== null && isStale(p, cadecon.run, ref),
      };
    }),
  );
}

/** A file below the project folder by its path relative to it (an index result's `path`). */
export async function projectFile(folder: ProjectFolder, path: string): Promise<File> {
  if (!folder.handle) return fileInEntries(folder.entries, folder.rootName, path);
  const dir = await projectDirOf(folder);
  if (!dir) throw new Error(`The ${PROJECT_DIR} folder is gone.`);
  return fileAt(dir, path);
}

/**
 * The traces of stream `ref`'s current cala result. Throws when the stream has none or its
 * export cannot be read (another format version included).
 */
export async function readStreamTraces(p: OpenedProject, ref: string): Promise<StreamTraces> {
  const cur = currentResult(p.index, p.project.current, CALA_APP, ref);
  if (!cur) throw new Error(`${ref} has no cala result.`);
  if (cur.artifact !== CALA_EXPORT_FORMAT)
    throw new Error(`${ref}'s cala result is a ${cur.artifact}, not a ${CALA_EXPORT_FORMAT}.`);
  const x = await openCalaExport(await projectFile(p.folder, cur.path), ref);
  const array = x.traceKinds.includes('traces_signed') ? 'traces_signed' : 'traces';
  return {
    ref,
    calaRun: cur.run,
    idSpace: cur.id_space ?? idSpaceOf(CALA_APP, cur.run),
    array,
    ids: x.ids,
    frames: x.frames,
    fps: x.fps,
    frameTimes: x.frameTimes.seconds,
    traces: await x.readCellMajor(array),
  };
}
