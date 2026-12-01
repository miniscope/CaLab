/**
 * `calab-index.json`: a cache of the run files plus the stream scan, and the queries the project
 * table makes on it (a stream's results, its current result, which streams share cell ids).
 * Everything here is rebuilt from the run files; the hand-set current results live in the
 * project file (`current`), not here.
 */
import type {
  CurrentPick,
  IndexFile,
  IndexResult,
  IndexRun,
  IndexStream,
  ProjectFile,
  RunFile,
} from './generated/files';
import { FORMATS, RUN_FILE, RUNS_DIR, VERSIONS } from './formats.ts';
import { readRunFile } from './files.ts';

/** A text file below the project folder; `path` is relative to it. */
export interface ProjectTextFile {
  path: string;
  text: string;
}

/** A run file as found on disk, with its folder relative to the project folder. */
export interface FoundRun {
  folder: string;
  run: RunFile;
}

const join = (...parts: string[]) => parts.filter((p) => p !== '' && p !== '.').join('/');
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const isoMs = (s: string | null | undefined): number => {
  const t = s ? Date.parse(s) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

/** An index with no streams or runs. */
export function emptyIndex(now: Date): IndexFile {
  return {
    format: FORMATS.index,
    version: VERSIONS.index,
    built: now.toISOString(),
    streams: [],
    runs: [],
    results: [],
  };
}

/** A run file as an index entry. */
export function indexRun(run: RunFile, folder: string): IndexRun {
  const byStream = new Map(run.results.map((r) => [r.stream, r]));
  const refs = [...run.inputs.map((i) => i.stream), ...run.results.map((r) => r.stream)].filter(
    (r): r is string => r !== null,
  );
  return {
    id: run.run.id,
    app: run.run.app,
    kind: run.run.plan?.kind ?? null,
    status: run.run.status,
    folder,
    plan: run.run.plan ? { id: run.run.plan.id, step: run.run.plan.step } : null,
    fingerprint: run.config.fingerprint,
    created: run.run.created,
    updated: run.run.updated,
    stopped: run.run.stopped,
    links: run.links.map((l) => ({
      role: l.role,
      run: l.run,
      stream: l.stream,
      ...(l.sessions ? { sessions: l.sessions } : {}),
      ...(l.project !== undefined ? { project: l.project } : {}),
    })),
    streams: [...new Set(refs)].map((stream) => {
      const r = byStream.get(stream);
      return {
        stream,
        status: r?.status ?? 'pending',
        ...(r?.note ? { note: r.note } : {}),
        boundary: (r?.boundary as Record<string, unknown> | null | undefined) ?? null,
      };
    }),
    stages: run.stages.map((s) => ({ ...s })),
  };
}

/** The written results of a run file, with paths relative to the project folder. */
export function indexResults(run: RunFile, folder: string): IndexResult[] {
  return run.results
    .filter((r) => r.status === 'written' && r.path !== null)
    .map((r) => ({
      run: run.run.id,
      app: run.run.app,
      scope: r.scope,
      stream: r.stream,
      sessions: [...r.sessions],
      artifact: r.artifact,
      path: join(folder, r.path!),
      id_space: r.id_space,
      cells: r.cells ?? null,
      library_version: r.library_version ?? null,
      created: r.created ?? run.run.updated,
    }));
}

/** The index with `run` added, or put in place of the entry with its id. */
export function withRun(index: IndexFile, run: RunFile, folder: string, now: Date): IndexFile {
  const entry = indexRun(run, folder);
  const runs = index.runs.filter((r) => r.id !== entry.id);
  runs.push(entry);
  runs.sort((a, b) => isoMs(a.created) - isoMs(b.created) || (a.id < b.id ? -1 : 1));
  return {
    ...index,
    built: now.toISOString(),
    runs,
    results: [...index.results.filter((r) => r.run !== entry.id), ...indexResults(run, folder)],
  };
}

/** What a walk of a project folder found among its run files. */
export interface FoundRuns {
  runs: FoundRun[];
  /** Files that were not read, each with the reason (old formats included). */
  refused: { path: string; error: string }[];
}

/**
 * The run files among the files of a project folder, read where they are
 * (`runs/<id>/calab-run.json`). A run file that cannot be read is reported with the reason.
 */
export function findRunFiles(files: readonly ProjectTextFile[]): FoundRuns {
  const runs: FoundRun[] = [];
  const refused: FoundRuns['refused'] = [];
  for (const f of files) {
    if (baseOf(f.path) !== RUN_FILE) continue;
    const r = readRunFile(f.text);
    if (!r.ok) refused.push({ path: f.path, error: r.error });
    else runs.push({ folder: dirOf(f.path), run: r.value });
  }
  return { runs, refused };
}

/** The `stopped` reason of a run file that still said its run was going when no page ran it. */
export const INTERRUPTED_REASON =
  'Interrupted: the page was closed or reloaded, or the browser stopped, before the run ended.';

/** The outcome of a stage that was still going when its run was interrupted. */
export const INTERRUPTED_OUTCOME = 'interrupted';

/** Whether a run file says its run is going (`planned` or `running`). */
export function runIsGoing(run: RunFile): boolean {
  return run.run.status === 'planned' || run.run.status === 'running';
}

/**
 * A run file that says its run is going, as it reads once no page runs it: `stopped` with
 * `INTERRUPTED_REASON`, each stage still `running` given `INTERRUPTED_OUTCOME` (its end time
 * stays unknown), `updated` set to `now`. A run file of an ended run is returned as it is.
 */
export function interruptedRun(run: RunFile, now: Date): RunFile {
  if (!runIsGoing(run)) return run;
  return {
    ...run,
    run: { ...run.run, status: 'stopped', stopped: INTERRUPTED_REASON, updated: now.toISOString() },
    stages: run.stages.map((s) =>
      s.outcome === 'running' ? { ...s, outcome: INTERRUPTED_OUTCOME } : s,
    ),
  };
}

/** The index made again from the run files and the scanned streams. */
export function rebuildIndex(
  runs: readonly FoundRun[],
  streams: readonly IndexStream[],
  now: Date,
): IndexFile {
  let index: IndexFile = { ...emptyIndex(now), streams: [...streams] };
  for (const f of runs) index = withRun(index, f.run, f.folder, now);
  return index;
}

/** The folder of run `id` below the project folder. */
export function runFolder(id: string): string {
  return `${RUNS_DIR}/${id}`;
}

/** What a result covers, as results, links and current picks name it. */
export type ResultTarget = Pick<CurrentPick, 'scope' | 'stream' | 'sessions'>;

/** The target of a stream result. */
export function streamTarget(ref: string): ResultTarget {
  return { scope: 'stream', stream: ref, sessions: [] };
}

/** Whether two targets are the same (session lists compare in order). */
export function sameTarget(a: ResultTarget, b: ResultTarget): boolean {
  return (
    a.scope === b.scope &&
    a.stream === b.stream &&
    a.sessions.length === b.sessions.length &&
    a.sessions.every((s, i) => s === b.sessions[i])
  );
}

/** The refs a stream is known by: its own and those it had before a rename. */
function refsOf(index: IndexFile, ref: string): Set<string> {
  const s = index.streams.find((x) => x.ref === ref);
  return new Set([ref, ...(s?.previous_refs ?? [])]);
}

/** Whether `r` is a result for `target` (a stream result also under a previous ref of its stream). */
function covers(index: IndexFile, r: ResultTarget, target: ResultTarget): boolean {
  if (target.scope !== 'stream' || r.scope !== 'stream') return sameTarget(r, target);
  return r.stream !== null && target.stream !== null && refsOf(index, target.stream).has(r.stream);
}

/** Every result of `app` for `target`, newest first. */
export function resultsFor(index: IndexFile, app: string, target: ResultTarget): IndexResult[] {
  return index.results
    .filter((r) => r.app === app && covers(index, r, target))
    .sort((a, b) => isoMs(b.created) - isoMs(a.created) || (a.run < b.run ? 1 : -1));
}

/**
 * The current result of `app` for `target`: the one the project's `current` picks by hand when
 * that run still has a result for it, else the app's newest. Each app has its own.
 */
export function currentResultFor(
  index: IndexFile,
  current: ProjectFile['current'],
  app: string,
  target: ResultTarget,
): IndexResult | null {
  const all = resultsFor(index, app, target);
  // A pick of exactly this target wins over one under a stream's previous ref.
  const mine = current.filter((c) => c.app === app);
  const picked = (
    mine.find((c) => sameTarget(c, target)) ?? mine.find((c) => covers(index, c, target))
  )?.run;
  return all.find((r) => r.run === picked) ?? all[0] ?? null;
}

/** A result of one stream. */
export type StreamResult = IndexResult & { scope: 'stream'; stream: string };

/** Every result of `app` for a stream (under its ref or a previous one), newest first. */
export function resultsOf(index: IndexFile, app: string, ref: string): StreamResult[] {
  return resultsFor(index, app, streamTarget(ref)) as StreamResult[];
}

/** The current result of `app` for a stream (`currentResultFor` of a stream target). */
export function currentResult(
  index: IndexFile,
  current: ProjectFile['current'],
  app: string,
  ref: string,
): StreamResult | null {
  return currentResultFor(index, current, app, streamTarget(ref)) as StreamResult | null;
}

/** `current` with run `run` picked for `app` and `target` (replacing that target's pick). */
export function withCurrent(
  current: ProjectFile['current'],
  app: string,
  target: ResultTarget,
  run: string,
): ProjectFile['current'] {
  return [
    ...current.filter((c) => !(c.app === app && sameTarget(c, target))),
    { app, scope: target.scope, stream: target.stream, sessions: [...target.sessions], run },
  ];
}

/** A group of streams whose current results share an id space. */
export interface IdGroup {
  space: string;
  /** For the table: `A`, `B`, ... for spaces shared by several streams; '' for a stream's own. */
  label: string;
  streams: string[];
  /** 0-based colour slot for shared spaces; -1 for own. */
  colour: number;
}

/** Which streams share cell ids: their current results of `app` are in the same id space. */
export function idSpaceGroups(
  index: IndexFile,
  current: ProjectFile['current'],
  app: string,
): Map<string, IdGroup> {
  const bySpace = new Map<string, string[]>();
  for (const s of index.streams) {
    const cur = currentResult(index, current, app, s.ref);
    if (cur?.id_space) bySpace.set(cur.id_space, [...(bySpace.get(cur.id_space) ?? []), s.ref]);
  }
  const out = new Map<string, IdGroup>();
  let n = 0;
  for (const [space, streams] of bySpace) {
    const shared = streams.length > 1;
    const g: IdGroup = {
      space,
      label: shared
        ? String.fromCharCode(65 + (n % 26)) + (n >= 26 ? String(Math.floor(n / 26)) : '')
        : '',
      streams,
      colour: shared ? n : -1,
    };
    if (shared) n++;
    for (const id of streams) out.set(id, g);
  }
  return out;
}
