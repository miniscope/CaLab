/**
 * Opening an animal folder (the folder that holds `calab-project/`) for reading, for any app:
 * through its directory handle (File System Access API) or, read-only, from the files of a folder
 * picked through a file input. Reads the project file and the run files (the index is rebuilt from
 * them) and reaches files below the project folder (results) and below the animal folder (the
 * recordings' data). Nothing here writes.
 */
import {
  existingDir,
  fileAt,
  fileInEntries,
  projectFilesFromEntries,
  readProjectFiles,
  type PickedFile,
} from './project-io.ts';
import { PROJECT_DIR, PROJECT_FILE, INDEX_FILE } from './formats.ts';
import { readIndexFile, readProjectFile } from './files.ts';
import { findRunFiles, interruptedRun, rebuildIndex, runIsGoing } from './run-index.ts';
import { streamRef } from './model.ts';
import type { ReadDirLike } from './dir.ts';
import type { IndexFile, IndexStream, ProjectFile } from './generated/files';

/** An animal folder (the folder holding `calab-project/`) as it was opened. */
export interface ProjectFolder {
  /** The animal folder's name. */
  rootName: string;
  /** Its handle (File System Access API); null when it was picked through a file input. */
  handle: ReadDirLike | null;
  /** The files of a folder picked through a file input (`relPath` starts with `rootName`). */
  entries: readonly PickedFile[];
}

/** A project as an app reads it. */
export interface OpenedProject {
  folder: ProjectFolder;
  project: ProjectFile;
  /** Rebuilt from the run files (a run file still going reads as interrupted); streams from `calab-index.json` when it reads, else the project file. */
  index: IndexFile;
  /** Files that were not read, each with the reason. */
  notes: string[];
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
 * `calab-project/calab-project.json` (cala makes projects).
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
    // No page runs a run file that still says `planned` or `running` at an open: it was interrupted
    // (in memory only; this module never writes).
    index: rebuildIndex(
      found.runs.map((f) => (runIsGoing(f.run) ? { ...f, run: interruptedRun(f.run, now) } : f)),
      streams,
      now,
    ),
    notes,
  };
}

/** A file below the project folder by its path relative to it (an index result's `path`). */
export async function projectFile(folder: ProjectFolder, path: string): Promise<File> {
  if (!folder.handle) return fileInEntries(folder.entries, folder.rootName, path);
  const dir = await projectDirOf(folder);
  if (!dir) throw new Error(`The ${PROJECT_DIR} folder is gone.`);
  return fileAt(dir, path);
}

/** A file below the animal folder by its path relative to it (a session file's `path`). */
export async function dataFile(folder: ProjectFolder, path: string): Promise<File> {
  if (folder.handle) return fileAt(folder.handle, path);
  const e = folder.entries.find((x) => x.relPath === `${folder.rootName}/${path}`);
  if (!e) throw new Error(`${path} is not among the files picked; pick the animal folder again.`);
  return e.file;
}

/** Deeper than a session's recording folder with its device folders. */
const DATA_DEPTH = 4;

/**
 * The files below the animal folder's folder `under` (e.g. a session's folder; `.` is the animal
 * folder), at most a few levels deep, never inside `calab-project/`. `wanted` picks them by name.
 * Paths are relative to the animal folder.
 */
export async function listDataFiles(
  folder: ProjectFolder,
  under: string,
  wanted: (name: string) => boolean,
): Promise<{ path: string; file: File }[]> {
  const base = under === '.' || under === '' ? '' : `${under.replace(/\/+$/, '')}/`;
  if (!folder.handle) {
    const prefix = `${folder.rootName}/${base}`;
    const skip = `${folder.rootName}/${PROJECT_DIR}/`;
    return folder.entries
      .filter(
        (e) =>
          e.relPath.startsWith(prefix) &&
          !e.relPath.startsWith(skip) &&
          e.relPath.slice(prefix.length).split('/').length <= DATA_DEPTH &&
          wanted(e.file.name),
      )
      .map((e) => ({ path: e.relPath.slice(folder.rootName.length + 1), file: e.file }))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
  }
  let dir: ReadDirLike | null = folder.handle;
  for (const part of base.split('/').filter(Boolean)) {
    dir = dir ? await existingDir(dir, part) : null;
  }
  const out: { path: string; file: File }[] = [];
  if (!dir) return out;
  const walk = async (d: ReadDirLike, prefix: string, depth: number): Promise<void> => {
    for await (const child of d.values()) {
      const path = `${prefix}${child.name}`;
      if (child.kind === 'directory') {
        if (depth < DATA_DEPTH && !(prefix === '' && base === '' && child.name === PROJECT_DIR))
          await walk(child, `${path}/`, depth + 1);
      } else if (wanted(child.name)) out.push({ path, file: await child.getFile() });
    }
  };
  await walk(dir, base, 1);
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}
