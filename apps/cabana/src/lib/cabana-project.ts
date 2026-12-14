/**
 * A folder of CaBaNA sessions opened as this app's project. The sessions and their inputs always
 * come from the CaBaNA files (`cabana-folder.ts`); `calab-project/` inside the folder, once a run
 * has been saved there, keeps the project id, the saved runs and any saved defaults. CaBaNA's own
 * files are never written.
 */
import {
  PROJECT_DIR,
  PROJECT_FILE,
  dataFile,
  emptyIndex,
  emptyProject,
  listDataFiles,
  openProject,
  projectDirOf,
  type OpenedProject,
  type ProjectFile,
  type ProjectFolder,
} from '@calab/project';
import { findCabanaSessions, type CabanaSession } from './cabana-folder.ts';

/** The CaBaNA sessions of a folder; empty when it holds none (a cala animal folder, say). */
export async function findFolderSessions(folder: ProjectFolder): Promise<CabanaSession[]> {
  const files = await listDataFiles(folder, '.', () => true);
  const byPath = new Map(files.map((f) => [f.path, f.file]));
  return findCabanaSessions(files, async (p) =>
    (byPath.get(p) ?? (await dataFile(folder, p))).text(),
  );
}

/** Whether the folder holds `calab-project/calab-project.json`. */
async function hasProjectFile(folder: ProjectFolder): Promise<boolean> {
  if (!folder.handle)
    return folder.entries.some(
      (e) => e.relPath === `${folder.rootName}/${PROJECT_DIR}/${PROJECT_FILE}`,
    );
  const dir = await projectDirOf(folder);
  if (!dir) return false;
  for await (const child of dir.values()) if (child.name === PROJECT_FILE) return true;
  return false;
}

/** The project's sessions as the project file lists them: no streams, no registered files. */
const projectSessions = (sessions: readonly CabanaSession[]): ProjectFile['sessions'] =>
  sessions.map((s) => ({ id: s.id, start: null, label: s.label, streams: [], files: [] }));

/**
 * The folder as an opened project with `sessions`: the saved `calab-project/` when there is one
 * (its id, defaults and runs), else a new project named after the folder.
 */
export async function cabanaProject(
  folder: ProjectFolder,
  sessions: readonly CabanaSession[],
  now: Date,
): Promise<OpenedProject> {
  const saved = (await hasProjectFile(folder)) ? await openProject(folder, now) : null;
  const base = saved?.project ?? emptyProject(folder.rootName, now);
  return {
    folder,
    project: { ...base, sessions: projectSessions(sessions) },
    index: saved?.index ?? emptyIndex(now),
    notes: saved?.notes ?? [],
  };
}
