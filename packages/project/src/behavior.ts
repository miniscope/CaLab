/**
 * The `calab-behavior` artifact: one session's behaviour normalised from the files it was imported
 * from. {@link importBehavior} reads Miniscope DAQ files and the lab's CSVs (readers in
 * `@calab/io`), {@link buildBehavior} assembles the artifact, {@link readBehaviorText} and
 * {@link behaviorText} read and write it checked, and {@link registerBehaviorFiles} records the
 * source files on the session. The artifact's fields are in `schema/calab-behavior.schema.json`.
 *
 * Nothing is aligned here. Each series keeps its own clock (`camera` or `neural`) and its own
 * position units; preprocessing (`crates/cabana`) puts them on the neural frame clock.
 */
import { errMsg } from '@calab/core';
import {
  BEHAVIOR_ROLES,
  CsvError,
  detectBehaviorFormat,
  hasColumns,
  parseEpochsCsv,
  parseFrameLabels,
  parseHeadOrientation,
  parseMarkersCsv,
  parseMiniscopeTimestamps,
  parsePositionCsv,
  type BehaviorFormat,
  type Epoch,
  type FrameLabelsTable,
  type FrameTimes,
  type HeadOrientationTable,
  type Marker,
  type PositionTable,
} from '@calab/io';
import type { BehaviorClock, BehaviorFile, BehaviorSource, ProjectFile } from './generated/files';
import { describeErrors, validate, type SchemaNode } from './json-schema.ts';
import type { ReadResult } from './files.ts';
import behaviorSchema from './schema/calab-behavior.schema.json';

/** The `format` string of the artifact. */
export const BEHAVIOR_FORMAT = 'calab-behavior';
/** The artifact version this build reads and writes. */
export const BEHAVIOR_VERSION = 1;
/** The artifact's file name inside a behaviour run's folder. */
export const BEHAVIOR_FILE = 'calab-behavior.json';

/** The JSON Schema of the artifact. */
export const BEHAVIOR_SCHEMA = behaviorSchema as SchemaNode;

/** A behaviour file that cannot be imported, with what to do about it. */
export class BehaviorImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BehaviorImportError';
  }
}

/** One series of times is strictly increasing. */
function increasing(t: readonly number[]): boolean {
  for (let i = 1; i < t.length; i++) if (!(t[i] > t[i - 1])) return false;
  return true;
}

/**
 * What the schema cannot say: equal array lengths, increasing times, lost samples lost in both
 * coordinates, epochs that stop after they start, binary labels that are 0 or 1, unique set names.
 * Empty: the artifact is consistent.
 */
export function behaviorProblems(doc: BehaviorFile): string[] {
  const out: string[] = [];
  const same = (what: string, ...lengths: number[]) => {
    if (new Set(lengths).size > 1) out.push(`${what}: arrays differ in length`);
  };
  const c = doc.camera;
  if (c) {
    same('camera', c.frames.length, c.t_s.length);
    if (!increasing(c.t_s)) out.push('camera: times do not increase');
  }
  const p = doc.position;
  if (p) {
    same('position', p.t_s.length, p.x.length, p.y.length, p.frames?.length ?? p.t_s.length);
    if (!increasing(p.t_s)) out.push('position: times do not increase');
    if (p.x.some((v, i) => (v === null) !== (p.y[i] === null)))
      out.push('position: x and y are not lost together');
  }
  const h = doc.head_orientation;
  if (h) {
    same('head_orientation', h.t_s.length, h.qw.length, h.qx.length, h.qy.length, h.qz.length);
    if (!increasing(h.t_s)) out.push('head_orientation: times do not increase');
  }
  for (const e of doc.epochs)
    if (e.bouts.some((b) => b.stop_s < b.start_s))
      out.push(`epochs "${e.name}": an epoch stops before it starts`);
  const l = doc.frame_labels;
  if (l) {
    if (!increasing(l.frames)) out.push('frame_labels: frames do not increase');
    for (const col of l.columns) {
      if (col.values.length !== l.frames.length)
        out.push(
          `frame_labels "${col.name}": ${col.values.length} values for ${l.frames.length} frames`,
        );
      if (col.kind === 'binary' && col.values.some((v) => v !== null && v !== 0 && v !== 1))
        out.push(`frame_labels "${col.name}": a binary column holds a value other than 0 and 1`);
    }
  }
  for (const [what, sets] of [
    ['epochs', doc.epochs],
    ['markers', doc.markers],
  ] as const) {
    const names = sets.map((s) => s.name);
    if (new Set(names).size !== names.length) out.push(`${what}: two sets share a name`);
  }
  return out;
}

/** Read an artifact's text: JSON, the format and version, the schema, then {@link behaviorProblems}. */
export function readBehaviorText(text: string): ReadResult<BehaviorFile> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { ok: false, reason: 'json', error: `calab-behavior is not valid JSON (${errMsg(e)})` };
  }
  const o = json as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null || Array.isArray(o))
    return { ok: false, reason: 'invalid', error: 'calab-behavior is not a JSON object' };
  if (o.format !== BEHAVIOR_FORMAT)
    return {
      ok: false,
      reason: 'other-format',
      error: `not a ${BEHAVIOR_FORMAT} file (format ${JSON.stringify(o.format ?? null)})`,
    };
  if (typeof o.version !== 'number' || !Number.isInteger(o.version))
    return { ok: false, reason: 'invalid', error: 'calab-behavior has no version' };
  if (o.version !== BEHAVIOR_VERSION)
    return {
      ok: false,
      reason: o.version < BEHAVIOR_VERSION ? 'older' : 'newer',
      error: `calab-behavior is version ${o.version}; this build reads version ${BEHAVIOR_VERSION} only`,
    };
  const errors = validate(BEHAVIOR_SCHEMA, o);
  if (errors.length > 0)
    return { ok: false, reason: 'invalid', error: `calab-behavior: ${describeErrors(errors)}` };
  const doc = o as unknown as BehaviorFile;
  const problems = behaviorProblems(doc);
  if (problems.length > 0)
    return { ok: false, reason: 'invalid', error: `calab-behavior: ${problems.join('; ')}` };
  return { ok: true, value: doc };
}

/** The artifact as text, checked first (a broken artifact is a bug in the writer and throws). */
export function behaviorText(doc: BehaviorFile): string {
  const errors = validate(BEHAVIOR_SCHEMA, doc);
  const problems = errors.length > 0 ? [describeErrors(errors)] : behaviorProblems(doc);
  if (problems.length > 0)
    throw new Error(`Refusing to write calab-behavior: ${problems.join('; ')}`);
  return JSON.stringify(doc);
}

/** What {@link buildBehavior} takes. Absent parts become `null` or empty lists in the artifact. */
export interface BehaviorParts {
  /** The session id. */
  session: string;
  /** The behaviour camera's stream ref, when it is a registered stream. */
  stream?: string | null;
  created: Date;
  sources?: BehaviorSource[];
  /** The behaviour camera's frame times. */
  camera?: FrameTimes | null;
  position?: { table: PositionTable; units: 'px' | 'cm'; clock?: BehaviorClock } | null;
  headOrientation?: { table: HeadOrientationTable; clock?: BehaviorClock } | null;
  epochs?: {
    name: string;
    bouts: Epoch[];
    clock: BehaviorClock;
    exclusive?: boolean | null;
    source?: string | null;
  }[];
  markers?: {
    name: string;
    events: Marker[];
    clock: BehaviorClock;
    source?: string | null;
  }[];
  frameLabels?: FrameLabelsTable | null;
}

/**
 * The time of each position row. A file with times keeps them; one with frame numbers takes each
 * frame's time from the camera's frame times, and a frame the camera has no time for is an error:
 * guessing it would shift every later sample.
 */
function positionTimes(table: PositionTable, camera: FrameTimes | null | undefined): number[] {
  if (table.t_s) return table.t_s;
  if (!table.frames)
    throw new BehaviorImportError('The position file has neither frames nor times.');
  if (!camera)
    throw new BehaviorImportError(
      "The position file counts camera frames: add the behaviour camera's time stamps (timeStamps.csv) to place them in time.",
    );
  const at = new Map<number, number>();
  camera.frames.forEach((f, i) => at.set(f, camera.t_s[i]));
  const missing = table.frames.filter((f) => !at.has(f));
  if (missing.length > 0)
    throw new BehaviorImportError(
      `${missing.length} position frame(s) have no time stamp (the first is frame ${missing[0]}): the camera's time stamps and the position file are from different recordings.`,
    );
  return table.frames.map((f) => at.get(f) as number);
}

/** Assemble the artifact from parsed parts; throws {@link BehaviorImportError} when they do not fit. */
export function buildBehavior(parts: BehaviorParts): BehaviorFile {
  const pos = parts.position;
  const doc: BehaviorFile = {
    format: BEHAVIOR_FORMAT,
    version: BEHAVIOR_VERSION,
    created: parts.created.toISOString(),
    session: parts.session,
    stream: parts.stream ?? null,
    sources: parts.sources ?? [],
    camera: parts.camera ? { frames: parts.camera.frames, t_s: parts.camera.t_s } : null,
    position: pos
      ? {
          units: pos.units,
          clock: pos.clock ?? 'camera',
          frames: pos.table.frames,
          t_s: positionTimes(pos.table, parts.camera),
          x: pos.table.x,
          y: pos.table.y,
        }
      : null,
    head_orientation: parts.headOrientation
      ? { clock: parts.headOrientation.clock ?? 'neural', ...parts.headOrientation.table }
      : null,
    epochs: (parts.epochs ?? []).map((e) => ({
      name: e.name,
      clock: e.clock,
      exclusive: e.exclusive ?? null,
      source: e.source ?? null,
      bouts: e.bouts,
    })),
    markers: (parts.markers ?? []).map((m) => ({
      name: m.name,
      clock: m.clock,
      source: m.source ?? null,
      events: m.events,
    })),
    frame_labels: parts.frameLabels ?? null,
  };
  const problems = behaviorProblems(doc);
  if (problems.length > 0) throw new BehaviorImportError(problems.join('; '));
  return doc;
}

/** A file offered to {@link importBehavior}. */
export interface BehaviorFileInput {
  /** Below the data root, as it will be registered on the session. */
  path: string;
  text: string;
  bytes?: number | null;
  sha256?: string | null;
}

/** The choices an import cannot read from the files. */
export interface BehaviorImportOptions {
  session: string;
  stream?: string | null;
  created: Date;
  /** The units of the position file; required when one is imported. */
  positionUnits?: 'px' | 'cm';
  /** Which of several Miniscope-format time-stamp files is the behaviour camera's, by path. */
  cameraTimestamps?: string;
  /**
   * The clock epochs and markers were scored on: the behaviour camera's or the miniscope's. Required
   * when epochs or markers are imported; a file does not say.
   */
  eventClock?: BehaviorClock;
  /** Names of epoch sets whose labels exclude each other (zones). */
  exclusiveEpochs?: string[];
}

/** The result of an import. */
export interface BehaviorImport {
  doc: BehaviorFile;
  /** Things worth telling the user: files left out, columns used twice. */
  warnings: string[];
}

const baseName = (path: string) => {
  const file = path.split('/').pop() ?? path;
  const dot = file.lastIndexOf('.');
  return dot > 0 ? file.slice(0, dot) : file;
};

function readWith<T>(file: BehaviorFileInput, parse: (text: string) => T): T {
  try {
    return parse(file.text);
  } catch (e) {
    if (e instanceof CsvError) throw new BehaviorImportError(`${file.path}: ${e.message}`);
    throw e;
  }
}

/**
 * Import a session's behaviour files: each is recognised by its header, parsed, and assembled into
 * one artifact. Recognised: Miniscope DAQ time stamps and head orientation, position
 * (`frame,x,y` or `time_s,x,y`), epochs (`label,start_s,stop_s`), markers (`label,time_s`) and
 * per-frame labels (`frame` and label columns; its `x`, `y` also give position when no position file
 * is given). Throws {@link BehaviorImportError} for a file no reader matches or a choice the files
 * leave open.
 */
export function importBehavior(
  files: readonly BehaviorFileInput[],
  options: BehaviorImportOptions,
): BehaviorImport {
  const warnings: string[] = [];
  const kinds = new Map<BehaviorFormat, BehaviorFileInput[]>();
  for (const f of files) {
    const format = detectBehaviorFormat(f.text);
    if (!format)
      throw new BehaviorImportError(
        `${f.path}: not a behaviour file CaLab reads (the header matches none of: Miniscope time stamps, head orientation, position, epochs, markers, frame labels).`,
      );
    kinds.set(format, [...(kinds.get(format) ?? []), f]);
  }
  const single = (format: BehaviorFormat, what: string) => {
    const list = kinds.get(format) ?? [];
    if (list.length > 1)
      throw new BehaviorImportError(
        `Two ${what} files were given (${list.map((f) => f.path).join(', ')}): import one.`,
      );
    return list[0] ?? null;
  };

  let stampFile: BehaviorFileInput | null;
  const stamps = kinds.get('miniscope-timestamps') ?? [];
  if (stamps.length > 1) {
    stampFile = stamps.find((f) => f.path === options.cameraTimestamps) ?? null;
    if (!stampFile)
      throw new BehaviorImportError(
        `${stamps.length} Miniscope-format time-stamp files were given (${stamps.map((f) => f.path).join(', ')}): say which is the behaviour camera's.`,
      );
    warnings.push(
      `Other time-stamp files were left out: ${stamps
        .filter((f) => f !== stampFile)
        .map((f) => f.path)
        .join(', ')}.`,
    );
  } else stampFile = stamps[0] ?? null;

  const positionFile = single('position-csv', 'position');
  const headFile = single('miniscope-head-orientation', 'head-orientation');
  const labelsFile = single('frame-labels-csv', 'frame-labels');

  const camera = stampFile ? readWith(stampFile, parseMiniscopeTimestamps) : null;
  let position: PositionTable | null = null;
  let positionSource = positionFile;
  if (positionFile) position = readWith(positionFile, parsePositionCsv);
  else if (labelsFile && hasColumns(labelsFile.text, 'x', 'y')) {
    position = readWith(labelsFile, parsePositionCsv);
    positionSource = labelsFile;
    warnings.push(`${labelsFile.path} also gives the position.`);
  }
  if (position && !options.positionUnits)
    throw new BehaviorImportError(
      'Say whether the positions are in pixels (px) or centimetres (cm).',
    );

  const sources: BehaviorSource[] = [];
  const source = (f: BehaviorFileInput, format: BehaviorFormat) =>
    sources.push({
      path: f.path,
      role: BEHAVIOR_ROLES[format],
      format,
      bytes: f.bytes ?? null,
      sha256: f.sha256 ?? null,
    });
  if (stampFile) source(stampFile, 'miniscope-timestamps');
  if (positionSource) source(positionSource, 'position-csv');
  if (headFile) source(headFile, 'miniscope-head-orientation');
  if (labelsFile) source(labelsFile, 'frame-labels-csv');

  const eventClock = options.eventClock;
  if (!eventClock && (kinds.has('epochs-csv') || kinds.has('markers-csv')))
    throw new BehaviorImportError(
      "Say which clock the epochs and markers were scored on: the behaviour camera's (camera) or the miniscope's (neural).",
    );
  const epochs = (kinds.get('epochs-csv') ?? []).map((f) => {
    source(f, 'epochs-csv');
    const name = baseName(f.path);
    return {
      name,
      bouts: readWith(f, parseEpochsCsv),
      clock: eventClock as BehaviorClock,
      exclusive: options.exclusiveEpochs ? options.exclusiveEpochs.includes(name) : null,
      source: f.path,
    };
  });
  const markers = (kinds.get('markers-csv') ?? []).map((f) => {
    source(f, 'markers-csv');
    return {
      name: baseName(f.path),
      events: readWith(f, parseMarkersCsv),
      clock: eventClock as BehaviorClock,
      source: f.path,
    };
  });

  const doc = buildBehavior({
    session: options.session,
    stream: options.stream,
    created: options.created,
    sources,
    camera,
    position:
      position && options.positionUnits ? { table: position, units: options.positionUnits } : null,
    headOrientation: headFile ? { table: readWith(headFile, parseHeadOrientation) } : null,
    epochs,
    markers,
    frameLabels: labelsFile ? readWith(labelsFile, parseFrameLabels) : null,
  });
  return { doc, warnings };
}

/**
 * The project with `sources` registered on session `sessionId`: a file with the same path and role
 * is replaced, any other kept. `stream` is the behaviour camera the files were made from. Throws
 * when the session is not in the project.
 */
export function registerBehaviorFiles(
  project: ProjectFile,
  sessionId: string,
  sources: readonly BehaviorSource[],
  stream: string | null,
  now: Date,
): ProjectFile {
  const index = project.sessions.findIndex((s) => s.id === sessionId);
  if (index < 0) throw new Error(`The project has no session "${sessionId}".`);
  const session = project.sessions[index];
  const added = now.toISOString();
  const incoming = sources.map((s) => ({
    path: s.path,
    role: s.role,
    format: s.format,
    bytes: s.bytes,
    sha256: s.sha256,
    stream,
    added,
  }));
  const replaced = (f: { path: string; role: string }) =>
    incoming.some((n) => n.path === f.path && n.role === f.role);
  const sessions = project.sessions.slice();
  sessions[index] = {
    ...session,
    files: [...session.files.filter((f) => !replaced(f)), ...incoming],
  };
  return { ...project, project: { ...project.project, updated: added }, sessions };
}
