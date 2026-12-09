// Files picked for a new share: where they came from, the name each gets in
// the share, its kind, and every reason the share would be refused before
// anything is hashed or uploaded.

import {
  SHARE_FILE_NAME_MAX,
  guessKind,
  kindAccepts,
  kindsFor,
  shareFileNameError,
  shareFilesError,
  type ShareKind,
  type ShareLimits,
  type UsageLimit,
} from '@calab/community';
import { formatBytes, KIND_LABEL } from './format.ts';

/** A file as picked or dropped: `path` is its place inside a folder, or its name. */
export interface IncomingFile {
  file: File;
  path: string;
}

/** A file staged for a new share. */
export interface StagedFile {
  id: number;
  file: File;
  /** Where it came from (folder path or file name); shown under the name. */
  path: string;
  /** Its name in the share (unique, only characters the server accepts). */
  name: string;
  /** Null: no kind accepts this file. */
  kind: ShareKind | null;
}

let nextId = 1;

/** Operating-system clutter inside folders, never shared. */
const JUNK = new Set(['thumbs.db', 'desktop.ini']);

/** True for files left out of a folder silently: hidden files and OS clutter. */
export function isJunk(baseName: string): boolean {
  return baseName.startsWith('.') || JUNK.has(baseName.toLowerCase());
}

const COMPOUND_EXT = '.calaraw.gz';

/** Split `name` into stem and extension (`.calaraw.gz` kept whole). */
function splitExt(name: string): [string, string] {
  if (name.toLowerCase().endsWith(COMPOUND_EXT) && name.length > COMPOUND_EXT.length) {
    return [name.slice(0, -COMPOUND_EXT.length), name.slice(-COMPOUND_EXT.length)];
  }
  const dot = name.lastIndexOf('.');
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

/**
 * A name the server accepts: other characters become `_`, leading dots go, and
 * a name too long is shortened in the middle, keeping its extension.
 */
export function safeShareName(raw: string): string {
  let name = raw.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^[.\s]+/, '');
  if (name === '') name = 'file';
  if (name.length > SHARE_FILE_NAME_MAX) {
    const [stem, ext] = splitExt(name);
    name = stem.slice(0, SHARE_FILE_NAME_MAX - ext.length) + ext;
  }
  return name;
}

/** `name` with `-n` before its extension. */
function numbered(name: string, n: number): string {
  const [stem, ext] = splitExt(name);
  return safeShareName(`${stem}-${n}${ext}`);
}

function baseName(path: string): string {
  return path.split('/').pop() ?? path;
}

/**
 * Add picked or dropped files to the staged list. Each keeps its own name when
 * it is free; a second `timeStamps.csv` from another folder is named after its
 * folder path (`BehavCam_0_timeStamps.csv`), then numbered. The same file added
 * twice is left out, and so are hidden files and OS clutter (`skipped`).
 */
export function stageFiles(
  existing: readonly StagedFile[],
  incoming: readonly IncomingFile[],
): { staged: StagedFile[]; skipped: string[] } {
  const staged = [...existing];
  const skipped: string[] = [];
  const taken = new Set(existing.map((s) => s.name.toLowerCase()));
  const same = (a: StagedFile, b: IncomingFile) =>
    a.path === b.path && a.file.size === b.file.size && a.file.lastModified === b.file.lastModified;
  for (const inc of incoming) {
    const base = baseName(inc.path) || inc.file.name;
    if (isJunk(base)) {
      skipped.push(inc.path);
      continue;
    }
    if (staged.some((s) => same(s, inc))) continue;
    let name = safeShareName(base);
    if (taken.has(name.toLowerCase())) name = safeShareName(inc.path.replace(/\//g, '_'));
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = numbered(safeShareName(base), n);
    taken.add(name.toLowerCase());
    staged.push({ id: nextId++, file: inc.file, path: inc.path, name, kind: guessKind(name) });
  }
  return { staged, skipped };
}

/** Total size of the staged files. */
export function stagedBytes(staged: readonly StagedFile[]): number {
  return staged.reduce((sum, s) => sum + s.file.size, 0);
}

/** The kinds a staged share declares: every file's kind, once, in the canonical order. */
export function stagedKinds(staged: readonly StagedFile[]): ShareKind[] {
  const set = new Set(staged.map((s) => s.kind).filter((k): k is ShareKind => k !== null));
  return (['raw-imaging', 'behavior', 'traces', 'results', 'other'] as ShareKind[]).filter((k) =>
    set.has(k),
  );
}

/** The kinds a file may take within `allowed` (the checked sections). */
export function kindsWithin(name: string, allowed: readonly ShareKind[]): ShareKind[] {
  return kindsFor(name).filter((k) => allowed.includes(k));
}

/**
 * The staged files with each kind fitted to `allowed`: a file keeps its kind
 * (guessed or picked) if allowed, else takes the guess if allowed, else the
 * first allowed kind that accepts it, else none (then `stagedFileError` says
 * which section it needs). The picked kinds are kept, so unchecking a section
 * brings them back.
 */
export function fitKinds(
  staged: readonly StagedFile[],
  allowed: readonly ShareKind[],
): StagedFile[] {
  return staged.map((s) => {
    if (s.kind !== null && allowed.includes(s.kind)) return s;
    const guess = guessKind(s.name);
    const kind =
      guess !== null && allowed.includes(guess) ? guess : (kindsWithin(s.name, allowed)[0] ?? null);
    return kind === s.kind ? s : { ...s, kind };
  });
}

/** Why one staged file cannot be shared as it is, or null. */
export function stagedFileError(s: StagedFile): string | null {
  const nameError = shareFileNameError(s.name);
  if (nameError) return nameError;
  if (s.kind === null) {
    const fits = kindsFor(s.name);
    return fits.length === 0
      ? 'not an accepted file type'
      : `fits only ${fits.map((k) => KIND_LABEL[k]).join(' or ')}; check that section above or remove the file`;
  }
  if (!kindAccepts(s.kind, s.name)) return `not accepted as ${KIND_LABEL[s.kind]}`;
  return null;
}

/** The limits that apply to a new share in one space (personal or one lab). */
export interface SpaceLimits {
  limits: ShareLimits;
  /** The chosen space's limit and usage. */
  space: UsageLimit;
  /** "your personal space" or the lab's name, for messages. */
  spaceName: string;
}

/**
 * Every reason the staged share would be refused (empty: it can go). Mirrors
 * the server's checks so a share is not hashed only to be refused; the server
 * stays the authority.
 */
export function stagedProblems(
  staged: readonly StagedFile[],
  limits: SpaceLimits | null,
): string[] {
  const problems: string[] = [];
  for (const s of staged) {
    const e = stagedFileError(s);
    if (e) problems.push(`${s.name}: ${e}`);
  }
  if (problems.length === 0) {
    const e = shareFilesError(
      staged.map((s) => ({ name: s.name, bytes: s.file.size, sha256: '', kind: s.kind! })),
    );
    if (e) problems.push(e);
  }
  if (!limits || staged.length === 0) return problems;
  const total = stagedBytes(staged);
  const { limits: l, space, spaceName } = limits;
  if (total > l.max_share_bytes) {
    problems.push(
      `This share is ${formatBytes(total)}; one share may hold at most ${formatBytes(l.max_share_bytes)}.`,
    );
  }
  const free = Math.max(0, space.limit - space.used);
  if (total > free) {
    problems.push(
      `Not enough room in ${spaceName}: ${formatBytes(free)} free, this share is ${formatBytes(total)}.`,
    );
  }
  if (total > l.global_free) {
    problems.push('CaLab storage is nearly full; please contact the CaLab team.');
  }
  if (l.open_used >= l.open_max) {
    problems.push(
      `You already have ${l.open_used} shares uploading or awaiting review (at most ${l.open_max}). A new one can start once the CaLab team has reviewed one.`,
    );
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Reading picks and drops
// ---------------------------------------------------------------------------

/** Files of an `<input type=file>` (with `webkitdirectory`, paths inside the folder). */
export function filesFromInput(list: FileList | null): IncomingFile[] {
  return Array.from(list ?? []).map((file) => ({
    file,
    path: file.webkitRelativePath || file.name,
  }));
}

function readAll(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const out: FileSystemEntry[] = [];
    const next = () =>
      reader.readEntries((batch) => {
        if (batch.length === 0) resolve(out);
        else {
          out.push(...batch);
          next();
        }
      }, reject);
    next();
  });
}

async function walk(entry: FileSystemEntry, prefix: string, out: IncomingFile[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    );
    out.push({ file, path: prefix + entry.name });
  } else if (entry.isDirectory) {
    if (isJunk(entry.name)) return;
    const children = await readAll((entry as FileSystemDirectoryEntry).createReader());
    for (const child of children) await walk(child, `${prefix}${entry.name}/`, out);
  }
}

/**
 * Files of a drop, folders walked recursively. The entries are taken before the
 * first await: a DataTransfer is emptied once the drop event returns.
 */
export async function filesFromDataTransfer(dt: DataTransfer): Promise<IncomingFile[]> {
  const items = Array.from(dt.items ?? []).filter((i) => i.kind === 'file');
  const entries = items.map((i) => i.webkitGetAsEntry?.() ?? null);
  const plain = Array.from(dt.files ?? []);
  if (entries.length === 0 || entries.some((e) => e === null)) {
    return plain.map((file) => ({ file, path: file.name }));
  }
  const out: IncomingFile[] = [];
  for (const e of entries) await walk(e!, '', out);
  return out;
}
