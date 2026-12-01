/**
 * Links: typed edges from a run to what earlier runs made. They are stored in the consuming
 * run's file, so provenance reads backwards from any run; the index answers the forward
 * questions (who used this run, which links went stale). Inputs that are other runs' results are
 * always links, never `inputs`.
 */
import type { IndexFile, ProjectFile, RunLink, StepLink } from './generated/files';
import { currentResultFor, streamTarget, type ResultTarget } from './run-index.ts';

export type LinkRole = RunLink['role'];
/**
 * Every link role: `seed` (cells a run starts from), `library` (a library applied as it is),
 * `traces` and `footprints` (a cala run's), `config` (settings taken from a run), `activity` (a
 * CaDecon run's), `behavior` (a behaviour import's artifact), `results` (an analysis run's
 * results read by a later run, e.g. a cohort run).
 */
export const LINK_ROLES: readonly LinkRole[] = [
  'seed',
  'library',
  'traces',
  'config',
  'activity',
  'footprints',
  'behavior',
  'results',
];

/** The result a link points at, or null when it names neither a stream nor sessions. */
function linkTarget(l: { stream: string | null; sessions?: string[] }): ResultTarget | null {
  if (l.stream !== null) return streamTarget(l.stream);
  if (!l.sessions || l.sessions.length === 0) return null;
  return {
    scope: l.sessions.length === 1 ? 'session' : 'sessions',
    stream: null,
    sessions: l.sessions,
  };
}

/**
 * A plan step's link as a run link: a pointer to an earlier step becomes that step's run once
 * it has run. Throws when the step has no run yet or the link names neither.
 */
export function resolveStepLink(link: StepLink, stepRuns: ReadonlyMap<string, string>): RunLink {
  const { step, ...rest } = link;
  const run = link.run ?? (step !== undefined ? stepRuns.get(step) : undefined);
  if (run === undefined)
    throw new Error(
      step !== undefined ? `step ${step} has not run yet` : 'a link names no run and no step',
    );
  return { ...rest, role: link.role, run, stream: link.stream ?? null };
}

/** Links of the index's runs whose target run is not in the index. */
export function brokenLinks(
  index: IndexFile,
): { run: string; link: IndexFile['runs'][number]['links'][number] }[] {
  const ids = new Set(index.runs.map((r) => r.id));
  return index.runs.flatMap((r) =>
    r.links.filter((l) => !ids.has(l.run)).map((link) => ({ run: r.id, link })),
  );
}

/** The runs that link to run `id`. */
export function linkedFrom(index: IndexFile, id: string): string[] {
  return index.runs.filter((r) => r.links.some((l) => l.run === id)).map((r) => r.id);
}

/**
 * Links of run `id` to a result that is no longer the current result of its app for that target
 * (e.g. a CaDecon run made from a cala result that a newer cala run replaced). Links to another
 * project (`project` set) are not judged here.
 */
export function staleLinks(
  index: IndexFile,
  current: ProjectFile['current'],
  id: string,
): IndexFile['runs'][number]['links'] {
  const run = index.runs.find((r) => r.id === id);
  if (!run) return [];
  return run.links.filter((l) => {
    const run = index.runs.find((r) => r.id === l.run);
    const target = linkTarget(l);
    if (!run || !target || l.project !== undefined) return false;
    const cur = currentResultFor(index, current, run.app, target);
    return cur !== null && cur.run !== l.run;
  });
}
