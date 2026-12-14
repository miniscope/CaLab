/**
 * The run file every CaBaNA analysis writes (app `cabana`, step kind `session`): the parameters in
 * force, the links to the results the run was made from, the analysis' record and the results
 * artifact it wrote. Pure: nothing here touches a file.
 */
import type { RunFile, RunInput, RunLink } from '@calab/project';
import type { ResolvedSession } from './resolve-inputs.ts';
import type { ActivityKind, NeuralSignal } from './session-data.ts';
import { CABANA_APP, CABANA_PARAMS_SCHEMA_NAME } from './app-ids.ts';
import { CABANA_PARAMS_VERSION } from '../params/schema.ts';

/** What a run file takes besides the id and the time. */
export interface RunFileInput {
  project: string;
  session: string;
  links: RunLink[];
  /** The full params of the run (defaults filled in). */
  resolved: Record<string, unknown>;
  /** What the user set, with its source tags. */
  requested: Record<string, unknown>;
  sources: Record<string, string>;
  fingerprint: string | null;
  /** The analysis' record; `core_version` is the run's engine version. */
  record: { core_version: string };
  idSpace: string | null;
  started: string;
  appVersion: string;
  /** The artifact kind the run wrote and its path below the run folder. */
  artifact: string;
  path: string;
  /** The files the run read directly (a CaBaNA folder's), with their hashes; none for a cala project. */
  files?: RunInput[];
}

/** The run file of run `id`, finished at `now`. */
export function cabanaRunFile(id: string, input: RunFileInput, now: Date): RunFile {
  const t = now.toISOString();
  return {
    format: 'calab-run',
    version: 2,
    run: {
      id,
      app: CABANA_APP,
      app_version: input.appVersion,
      engine_version: input.record.core_version,
      git_commit: null,
      project: input.project,
      plan: null,
      status: 'finished',
      stopped: null,
      created: input.started,
      updated: t,
    },
    inputs: input.files ?? [],
    links: input.links,
    config: {
      schema: CABANA_PARAMS_SCHEMA_NAME,
      params_version: CABANA_PARAMS_VERSION,
      requested: input.requested,
      sources: input.sources,
      ignored: [],
      resolved: input.resolved,
      fingerprint: input.fingerprint,
    },
    derived: {},
    frame: null,
    stages: [],
    results: [
      {
        scope: 'session',
        stream: null,
        sessions: [input.session],
        status: 'written',
        artifact: input.artifact,
        path: input.path,
        id_space: input.idSpace,
        created: t,
      },
    ],
    record: { ...input.record },
  };
}

/** The artifact's path below the run folder for `session`. */
export function sessionArtifactPath(session: string, file: string): string {
  return `${session === '.' ? '_root' : session.replace(/\//g, '__')}/${file}`;
}

/** The links a run records: the results the session's activity, traces and behavior came from. */
export function inputLinks(s: ResolvedSession): RunLink[] {
  const out: RunLink[] = [];
  const a = s.activity.result;
  if (a && s.activity.source === 'cadecon')
    out.push({ role: 'activity', run: a.run, stream: a.stream, artifact: a.artifact });
  if (s.activity.calaRun)
    out.push({ role: 'traces', run: s.activity.calaRun, stream: s.activity.stream });
  const b = s.behavior.result;
  if (b)
    out.push({
      role: 'behavior',
      run: b.run,
      stream: null,
      artifact: b.artifact,
      sessions: [s.session],
    });
  return out;
}

/** The activity source a record names: `cadecon`, `cala:traces`, `cabana:<signal>` or `attached:<signal>`. */
export function activitySourceOf(a: { kind: ActivityKind; signal: NeuralSignal }): string {
  return a.kind === 'CaDecon deconvolved events'
    ? 'cadecon'
    : a.kind === 'cala traces'
      ? 'cala:traces'
      : a.kind === 'CaBaNA file'
        ? `cabana:${a.signal}`
        : `attached:${a.signal}`;
}

/** The neural signal a record's activity source names, for the results pages. */
export function signalText(source: unknown): string {
  const known: Record<string, string> = {
    cadecon: 'Deconvolved events (CaDecon)',
    'cala:traces': 'Fluorescence traces (cala)',
    cabana: 'CaBaNA file',
    'cabana:events': 'Deconvolved events (CaBaNA file)',
    'cabana:traces': 'Fluorescence traces (CaBaNA file)',
    'attached:events': 'Deconvolved events (attached file)',
    'attached:traces': 'Fluorescence traces (attached file)',
  };
  return known[String(source)] ?? (source ? `Attached file (${String(source)})` : 'unknown');
}

/** The seconds a session spans, from its frame count and rate. */
export const sessionSeconds = (frames: number, fsHz: number): number =>
  fsHz > 0 ? frames / fsHz : 0;

const CORRECTION_TEXT: Record<string, string> = {
  none: 'None',
  max_stat: 'Max-statistic across behaviors, within each cell',
  bonferroni: 'Bonferroni across cells',
  benjamini_hochberg: 'Benjamini-Hochberg across cells',
};

/** The multiple-comparison correction of a run, in words. */
export const correctionText = (correction: string): string =>
  CORRECTION_TEXT[correction] ?? correction;

/** The shift fields a record written before they existed lacks: the params' setting, else NaN. */
export function withShiftFields<T extends { min_shift_s?: number; min_shift_note?: string }>(
  record: T,
  params: Record<string, unknown>,
): T & { min_shift_s: number; min_shift_note: string } {
  const fromParams = (params.null as { min_shift_s?: number } | undefined)?.min_shift_s;
  return {
    ...record,
    min_shift_s: record.min_shift_s ?? fromParams ?? Number.NaN,
    min_shift_note: record.min_shift_note ?? '',
  };
}

/** The 'Smallest shift' and 'Shift rule' detail rows. */
export function shiftRows(
  record: { min_shift_s: number; min_shift_note: string },
  unitCount: string,
): [string, string][] {
  const rows: [string, string][] = [['Smallest shift', `${record.min_shift_s} s (${unitCount})`]];
  if (record.min_shift_note) rows.push(['Shift rule', record.min_shift_note]);
  return rows;
}
