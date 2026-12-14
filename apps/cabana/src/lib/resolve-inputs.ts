/**
 * What CaBaNA reads for each session of a project, resolved from the project's results, and what
 * is missing or out of date. A pure function of the project file and the index: no file is read
 * here (`session-data.ts` reads what this names).
 *
 * Per session:
 *
 * - **Activity**: the current CaDecon result of the session's Miniscope stream (its `traces` link
 *   names the cala run it was made from), else the current cala result's traces, else a loose file
 *   attached to the session. The cell ids, footprints and frame times come from the cala run the
 *   activity traces to, never from a newer cala result: a CaDecon result made from a cala result
 *   that is no longer current is `stale`, and its rows still match the older cala result.
 * - **Footprints**: that cala result.
 * - **Behavior**: the session's current `calab-behavior` artifact; else files registered on the
 *   session that can be imported; else nothing.
 * - **CaBaNA results**: the session's analysis runs, and whether the newest was made from inputs
 *   that have since been replaced.
 *
 * Nothing is joined by row position across results of different id spaces: a result whose cala run
 * is not in the project, or whose id space differs from the cala result's, is `blocked`.
 *
 * A session of a CaBaNA folder (`cabana-folder.ts`) reads its neural data, footprints and behavior
 * from the folder's files instead; its footprints are optional.
 */
import {
  currentResult,
  currentResultFor,
  resultsFor,
  resultsOf,
  staleLinks,
  streamRef,
  type IndexFile,
  type IndexResult,
  type ProjectFile,
  type StreamResult,
} from '@calab/project';
import { BEHAVIOR_APP, CABANA_APP, CADECON_APP, CALA_APP } from './app-ids.ts';
import type { CabanaSession } from './cabana-folder.ts';

/** How far an input can be used. */
export type InputStatus = 'ok' | 'stale' | 'blocked' | 'missing';

/** Where a session's neural activity comes from. */
export type ActivitySource = 'cadecon' | 'cala' | 'loose' | 'cabana';

/** A file attached to a session by hand as its activity (kept in the page; see `session-data.ts`). */
export interface LooseActivity {
  name: string;
  /** SHA-256 of the file, lower-case hex. */
  sha256: string;
  bytes: number;
}

/** The session's neural activity input. */
export interface ActivityInput {
  status: InputStatus;
  source: ActivitySource | null;
  /** The Miniscope stream it is read from. */
  stream: string | null;
  /** The result holding the activity (`cadecon-activity` or `cala-export`), or null for a loose file. */
  result: StreamResult | null;
  loose: LooseActivity | null;
  /** The cala run the activity was made from (CaDecon's link), or the cala result's own run. */
  calaRun: string | null;
  /** Why the status is not `ok`, or what the user should know. */
  notes: string[];
}

/** The cala result that gives cell ids, footprints and frame times. */
export interface FootprintsInput {
  status: InputStatus;
  result: StreamResult | null;
  /** A CaBaNA session's footprint file (relative to the folder); absent for a cala project. */
  file?: string;
  notes: string[];
}

/** The session's behavior. */
export interface BehaviorInput {
  /** `importable`: no artifact yet, but files are registered on the session. */
  status: 'ok' | 'importable' | 'missing';
  result: IndexResult | null;
  /** Paths of the registered behavior files. */
  files: string[];
  notes: string[];
}

/** Where a session's CaBaNA analyses stand. */
export interface CabanaStatus {
  state: 'none' | 'current' | 'stale';
  runs: number;
  /** The newest run's id. */
  latest: string | null;
  notes: string[];
}

/** One session, resolved. */
export interface ResolvedSession {
  session: string;
  label: string | null;
  start: string | null;
  /** Miniscope streams of the session. */
  miniscopes: string[];
  /** The Miniscope stream used; null when there is none. */
  stream: string | null;
  /** More than one Miniscope stream and none chosen: the choice is shown, never guessed. */
  ambiguous: boolean;
  activity: ActivityInput;
  footprints: FootprintsInput;
  behavior: BehaviorInput;
  cabana: CabanaStatus;
  /** Activity and behavior can both be read (stale inputs can; blocked and missing cannot). */
  ready: boolean;
  /** The CaBaNA session the inputs come from, or null for a session of a cala project. */
  folder: CabanaSession | null;
}

/** What the page knows beyond the project's files. */
export interface ResolveOptions {
  /** The Miniscope stream chosen for a session with several (session id → stream ref). */
  streamChoice?: ReadonlyMap<string, string>;
  /** Files attached as a session's activity (session id → file). */
  loose?: ReadonlyMap<string, LooseActivity>;
  /** The sessions of an open CaBaNA folder (session id → session). */
  cabana?: ReadonlyMap<string, CabanaSession>;
}

type Project = Pick<ProjectFile, 'sessions' | 'current'>;

const behaviorTarget = (session: string) => ({
  scope: 'session' as const,
  stream: null,
  sessions: [session],
});

/** Whether `run` of `index` has a `traces` link for `ref` that is no longer current. */
function tracesStale(index: IndexFile, project: Project, run: string, ref: string): boolean {
  return staleLinks(index, project.current, run).some(
    (l) => l.role === 'traces' && l.stream === ref,
  );
}

function resolveActivity(
  index: IndexFile,
  project: Project,
  session: string,
  ref: string | null,
  loose: LooseActivity | undefined,
): { activity: ActivityInput; footprints: FootprintsInput } {
  const missing = (notes: string[]): ActivityInput => ({
    status: 'missing',
    source: null,
    stream: ref,
    result: null,
    loose: null,
    calaRun: null,
    notes,
  });
  const noFootprints = (notes: string[]): FootprintsInput => ({
    status: 'missing',
    result: null,
    notes,
  });
  const attached = (notes: string[]): ActivityInput | null =>
    loose
      ? {
          status: 'ok',
          source: 'loose',
          stream: ref,
          result: null,
          loose,
          calaRun: null,
          notes: [...notes, `Using the attached file ${loose.name}; rows are matched by index.`],
        }
      : null;
  if (!ref) {
    const a = attached([]);
    return {
      activity: a ?? missing(['The session has no Miniscope stream.']),
      footprints: noFootprints(['The session has no Miniscope stream.']),
    };
  }
  const cala = currentResult(index, project.current, CALA_APP, ref);
  const cadecon = currentResult(index, project.current, CADECON_APP, ref);

  if (cadecon) {
    const run = index.runs.find((r) => r.id === cadecon.run);
    const link = run?.links.find((l) => l.role === 'traces' && l.stream === ref) ?? null;
    const calaRun = link?.run ?? null;
    const source = calaRun
      ? (resultsOf(index, CALA_APP, ref).find((r) => r.run === calaRun) ?? null)
      : null;
    if (!calaRun || !source) {
      const why = calaRun
        ? `The cala run ${calaRun} that the CaDecon deconvolved events were made from is not in the project.`
        : 'The CaDecon run names no cala run it was made from.';
      return {
        activity: {
          status: 'blocked',
          source: 'cadecon',
          stream: ref,
          result: cadecon,
          loose: null,
          calaRun,
          notes: [`${why} Its cell ids cannot be matched to footprints.`],
        },
        footprints: noFootprints([why]),
      };
    }
    if (
      cadecon.id_space !== null &&
      source.id_space !== null &&
      cadecon.id_space !== source.id_space
    ) {
      const why = `The CaDecon deconvolved events' cell ids (${cadecon.id_space}) are not the cala result's (${source.id_space}).`;
      return {
        activity: {
          status: 'blocked',
          source: 'cadecon',
          stream: ref,
          result: cadecon,
          loose: null,
          calaRun,
          notes: [why],
        },
        footprints: { status: 'blocked', result: source, notes: [why] },
      };
    }
    const stale = tracesStale(index, project, cadecon.run, ref);
    const notes = stale
      ? [
          `The CaDecon deconvolved events were made from cala run ${calaRun}; cala has a newer result${cala ? ` (${cala.run})` : ''}. Run CaDecon again to use it.`,
        ]
      : [];
    return {
      activity: {
        status: stale ? 'stale' : 'ok',
        source: 'cadecon',
        stream: ref,
        result: cadecon,
        loose: null,
        calaRun,
        notes,
      },
      footprints: { status: stale ? 'stale' : 'ok', result: source, notes },
    };
  }
  if (cala) {
    return {
      activity: {
        status: 'ok',
        source: 'cala',
        stream: ref,
        result: cala,
        loose: null,
        calaRun: cala.run,
        notes: ['No CaDecon deconvolved events for this stream: using cala’s traces.'],
      },
      footprints: { status: 'ok', result: cala, notes: [] },
    };
  }
  const a = attached([]);
  const none = ['No cala or CaDecon result for this stream. Run cala first.'];
  return { activity: a ?? missing(none), footprints: noFootprints(none) };
}

function resolveBehavior(
  index: IndexFile,
  project: Project & { sessions: ProjectFile['sessions'] },
  session: string,
): BehaviorInput {
  const s = project.sessions.find((x) => x.id === session);
  const files = (s?.files ?? []).filter((f) => f.role.startsWith('behavior-')).map((f) => f.path);
  const result = currentResultFor(index, project.current, BEHAVIOR_APP, behaviorTarget(session));
  if (result) return { status: 'ok', result, files, notes: [] };
  if (files.length > 0)
    return {
      status: 'importable',
      result: null,
      files,
      notes: [
        `${files.length} behavior file${files.length === 1 ? ' is' : 's are'} registered but not imported.`,
      ],
    };
  return { status: 'missing', result: null, files, notes: ['No behavior for this session.'] };
}

function resolveCabana(index: IndexFile, project: Project, session: string): CabanaStatus {
  const runs = resultsFor(index, CABANA_APP, behaviorTarget(session));
  const latest = runs[0] ?? null;
  if (!latest) return { state: 'none', runs: 0, latest: null, notes: [] };
  const stale = staleLinks(index, project.current, latest.run).filter(
    (l) => l.role === 'activity' || l.role === 'behavior' || l.role === 'traces',
  );
  return {
    state: stale.length > 0 ? 'stale' : 'current',
    runs: runs.length,
    latest: latest.run,
    notes: stale.map((l) => `Made from a ${l.role} result that has since been replaced.`),
  };
}

/** A CaBaNA session's inputs: its own files, with footprints optional. */
function fromFolder(index: IndexFile, project: ProjectFile, c: CabanaSession): ResolvedSession {
  const b = c.behavior;
  const files = [
    ...new Set(
      [b.timestamps, b.position?.path, b.frameLabels, ...b.epochs.map((e) => e.path)]
        .concat(b.markers.map((m) => m.path))
        .filter((p): p is string => !!p),
    ),
  ];
  const activity: ActivityInput = {
    status: c.neural ? 'ok' : 'missing',
    source: 'cabana',
    stream: null,
    result: null,
    loose: null,
    calaRun: null,
    notes: c.neural ? [] : ['The session has no neural file the app reads.'],
  };
  const footprints: FootprintsInput = c.footprints
    ? { status: 'ok', result: null, file: c.footprints, notes: [] }
    : {
        status: 'missing',
        result: null,
        notes: ['No footprint file: the footprint map is empty.'],
      };
  const behavior: BehaviorInput =
    files.length > 0
      ? { status: 'ok', result: null, files, notes: [] }
      : {
          status: 'missing',
          result: null,
          files,
          notes: ['No behavior files in the session folder.'],
        };
  return {
    session: c.id,
    label: c.label,
    start: null,
    miniscopes: [],
    stream: null,
    ambiguous: false,
    activity,
    footprints,
    behavior,
    cabana: resolveCabana(index, project, c.id),
    ready: activity.status === 'ok' && behavior.status === 'ok',
    folder: c,
  };
}

/** Resolve one session of `project`. Throws when the session is not in the project. */
export function resolveSession(
  project: ProjectFile,
  index: IndexFile,
  session: string,
  opts: ResolveOptions = {},
): ResolvedSession {
  const s = project.sessions.find((x) => x.id === session);
  if (!s) throw new Error(`Session ${session} is not in the project.`);
  const folder = opts.cabana?.get(session);
  if (folder) return fromFolder(index, project, folder);
  const miniscopes = s.streams
    .filter((x) => x.role === 'miniscope')
    .map((x) => streamRef(s.id, x.id));
  const chosen = opts.streamChoice?.get(session);
  let ref: string | null = null;
  let ambiguous = false;
  if (miniscopes.length === 1) ref = miniscopes[0];
  else if (miniscopes.length > 1) {
    if (chosen && miniscopes.includes(chosen)) ref = chosen;
    else ambiguous = true;
  }
  const { activity, footprints } = resolveActivity(
    index,
    project,
    session,
    ref,
    opts.loose?.get(session),
  );
  if (ambiguous) {
    const why = `The session has ${miniscopes.length} Miniscope streams: choose one.`;
    activity.notes = [why];
    footprints.notes = [why];
  }
  const behavior = resolveBehavior(index, project, session);
  const readable = (a: InputStatus) => a === 'ok' || a === 'stale';
  return {
    session,
    label: s.label,
    start: s.start,
    miniscopes,
    stream: ref,
    ambiguous,
    activity,
    footprints,
    behavior,
    cabana: resolveCabana(index, project, session),
    ready: readable(activity.status) && readable(footprints.status) && behavior.status === 'ok',
    folder: null,
  };
}

/** Every session of the project in order. */
export function resolveSessions(
  project: ProjectFile,
  index: IndexFile,
  opts: ResolveOptions = {},
): ResolvedSession[] {
  return project.sessions.map((s) => resolveSession(project, index, s.id, opts));
}
