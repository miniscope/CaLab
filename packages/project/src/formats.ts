/**
 * Names, format strings and versions of the CaLab files (`packages/project/README.md`). A project
 * folder holds `calab-project.json` (intent), `calab-index.json` (a cache), one folder per run
 * under `runs/`, each with its `calab-run.json`, and cell-match files under `identity/`. Config
 * files (`calab-config`) live wherever the user keeps them; a cohort file (`calab-cohort.json`)
 * lists several project folders.
 *
 * Every file carries `format` and an integer `version`, and is read only at this build's
 * version: an older or newer file is refused, never migrated.
 */

/** The results folder of a project, inside the data folder by default. */
export const PROJECT_DIR = 'calab-project';
export const PROJECT_FILE = 'calab-project.json';
export const RUN_FILE = 'calab-run.json';
export const INDEX_FILE = 'calab-index.json';
export const COHORT_FILE = 'calab-cohort.json';
/** Run folders: `<project folder>/runs/<run id>/` (a cohort's: `<cohort folder>/runs/<run id>/`). */
export const RUNS_DIR = 'runs';
/** Cell-match files: `<project folder>/identity/`. */
export const IDENTITY_DIR = 'identity';

/** The kinds of CaLab file. */
export type FileKind = 'project' | 'run' | 'index' | 'config' | 'cell-match' | 'cohort';

/** Every file kind, in a fixed order. */
export const FILE_KINDS: readonly FileKind[] = [
  'project',
  'run',
  'index',
  'config',
  'cell-match',
  'cohort',
];

/** The `format` string of each file. */
export const FORMATS = {
  project: 'calab-project',
  run: 'calab-run',
  index: 'calab-index',
  config: 'calab-config',
  'cell-match': 'calab-cell-match',
  cohort: 'calab-cohort',
} as const satisfies Record<FileKind, string>;

/** The version this build reads and writes, per file. */
export const VERSIONS = {
  project: 2,
  run: 2,
  index: 2,
  config: 2,
  'cell-match': 2,
  cohort: 2,
} as const satisfies Record<FileKind, number>;

/** The fixed file name of the kinds that have one (a config or cell-match file is named by its maker). */
export const FILE_NAMES: Partial<Record<FileKind, string>> = {
  project: PROJECT_FILE,
  run: RUN_FILE,
  index: INDEX_FILE,
  cohort: COHORT_FILE,
};

/** How a file of `kind` is named in a message. */
export function fileLabel(kind: FileKind): string {
  return FILE_NAMES[kind] ?? `This ${FORMATS[kind]} file`;
}
