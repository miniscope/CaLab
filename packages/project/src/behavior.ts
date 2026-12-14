/**
 * The `calab-behavior` artifact (version 2): one session's behaviour as a JSON document plus an npz
 * side file of per-sample arrays. {@link importBehavior} reads Miniscope DAQ files and the lab's
 * CSVs (readers in `@calab/io`), {@link buildBehavior} assembles the artifact, {@link readBehavior}
 * and {@link behaviorText} read and write it checked, and {@link registerBehaviorFiles} records the
 * source files on the session. The artifact's fields are in `schema/calab-behavior.schema.json`.
 *
 * Nothing is aligned here. Each series names a clock of the artifact's `clocks`; consumers put it
 * on the neural clock with {@link clockToNeural}.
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
  parseNpz,
  LOST_POSITION,
  parsePositionCsv,
  sha256Hex,
  writeNpy,
  zipFiles,
  type BehaviorFormat,
  type Epoch,
  type FrameLabelsTable,
  type FrameTimes,
  type HeadOrientationTable,
  type Marker,
  type PositionTable,
} from '@calab/io';
import type {
  BehaviorArena,
  BehaviorArrayEntry,
  BehaviorClock,
  BehaviorEpoch,
  BehaviorFile,
  BehaviorPoseModel,
  BehaviorProvenance,
  BehaviorSource,
  BehaviorSync,
  BehaviorZone,
  ProjectFile,
} from './generated/files';
import { describeErrors, validate, type SchemaNode } from './json-schema.ts';
import type { ReadResult } from './files.ts';
import behaviorSchema from './schema/calab-behavior.schema.json';

/** The `format` string of the artifact. */
export const BEHAVIOR_FORMAT = 'calab-behavior';
/** The artifact version this build reads and writes; no other version is read. */
export const BEHAVIOR_VERSION = 2;
/** The artifact's file name inside a behaviour run's folder. */
export const BEHAVIOR_FILE = 'calab-behavior.json';
/** The npz side file's name, beside {@link BEHAVIOR_FILE}. */
export const BEHAVIOR_ARRAYS_FILE = 'calab-behavior.npz';

/** The JSON Schema of the artifact's JSON document. */
export const BEHAVIOR_SCHEMA = behaviorSchema as SchemaNode;

/** One array of the npz side file: `<f8` as `Float64Array`, `<i4` as `Int32Array`; C order. */
export interface BehaviorArray {
  data: Float64Array | Int32Array;
  shape: number[];
}

/**
 * A read or built artifact: the JSON document, its arrays by npz key, and the npz bytes those
 * arrays were read from or written to (null when the document has no `arrays`).
 */
export interface Behavior {
  doc: BehaviorFile;
  arrays: ReadonlyMap<string, BehaviorArray>;
  npz: Uint8Array<ArrayBuffer> | null;
}

/** A behaviour file that cannot be imported, with what to do about it. */
export class BehaviorImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BehaviorImportError';
  }
}

/** One series of times is strictly increasing (a `NaN` breaks it). */
function increasing(t: ArrayLike<number>): boolean {
  for (let i = 1; i < t.length; i++) if (!(t[i] > t[i - 1])) return false;
  return true;
}

const dtypeOf = (a: BehaviorArray['data']) => (a instanceof Int32Array ? '<i4' : '<f8');
const sameShape = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * What the schema cannot say: every clock, sync end and array reference resolves; the npz holds
 * exactly the arrays the manifest lists, with their dtypes and shapes; arrays of one series agree
 * in length; times increase; coordinates are lost in pairs; geometry is well formed; epochs stop
 * after they start and are emitted after their onset; binary labels are 0 or 1; names are unique.
 * Empty: the artifact is consistent.
 */
export function behaviorProblems(b: Pick<Behavior, 'doc' | 'arrays'>): string[] {
  const { doc, arrays } = b;
  const out: string[] = [];
  const unique = (what: string, names: readonly string[]) => {
    if (new Set(names).size !== names.length) out.push(`${what}: two share a name`);
  };
  unique('individuals', doc.individuals);
  unique(
    'clocks',
    doc.clocks.map((c) => c.id),
  );
  const clockIds = new Set(doc.clocks.map((c) => c.id));
  if (doc.clocks.filter((c) => c.kind === 'neural').length > 1)
    out.push('clocks: more than one is neural');
  const pairs = new Set<string>();
  for (const s of doc.sync) {
    const what = `sync ${s.from} → ${s.to}`;
    if (!clockIds.has(s.from) || !clockIds.has(s.to)) out.push(`${what}: names an unknown clock`);
    if (s.from === s.to) out.push(`${what}: maps a clock onto itself`);
    if (pairs.has(`${s.from}\n${s.to}`)) out.push(`${what}: given twice`);
    pairs.add(`${s.from}\n${s.to}`);
    if (!Number.isFinite(s.offset_s) || !(Number.isFinite(s.scale) && s.scale > 0))
      out.push(`${what}: offset_s must be finite and scale above 0`);
  }
  const clock = (what: string, id: string) => {
    if (!clockIds.has(id)) out.push(`${what}: clock "${id}" is not in clocks`);
  };

  // The manifest against the arrays, and every reference against the manifest.
  const manifest = doc.arrays?.entries ?? [];
  unique(
    'arrays',
    manifest.map((e) => e.name),
  );
  for (const e of manifest) {
    const a = arrays.get(e.name);
    if (!a) out.push(`arrays: "${e.name}" is not in the npz`);
    else if (dtypeOf(a.data) !== e.dtype || !sameShape(a.shape, e.shape))
      out.push(`arrays: "${e.name}" is not ${e.dtype} of shape [${e.shape.join(', ')}]`);
  }
  if (arrays.size !== manifest.length) out.push('arrays: the npz and the manifest differ');
  const used = new Set<string>();
  /** The array `ref` of `dtype` with `dims` axes, or null (with the problem noted). */
  const get = (what: string, ref: string, dtype: '<f8' | '<i4', dims: number) => {
    used.add(ref);
    const a = arrays.get(ref);
    if (!a) {
      out.push(`${what}: array "${ref}" is missing`);
      return null;
    }
    if (dtypeOf(a.data) !== dtype || a.shape.length !== dims) {
      out.push(`${what}: array "${ref}" must be ${dtype} with ${dims} axes`);
      return null;
    }
    return a;
  };
  const length = (what: string, n: number, ...as: (BehaviorArray | null)[]) => {
    if (as.some((a) => a !== null && a.shape[0] !== n))
      out.push(`${what}: arrays differ in length`);
  };

  const c = doc.camera;
  if (c) {
    clock('camera', c.clock);
    const t = get('camera', c.t_s, '<f8', 1);
    const f = get('camera', c.frames, '<i4', 1);
    if (t) {
      length('camera', t.shape[0], f);
      if (!increasing(t.data)) out.push('camera: times do not increase');
    }
  }

  const p = doc.position;
  if (p) {
    clock('position', p.clock);
    if (p.individual >= doc.individuals.length)
      out.push(`position: individual ${p.individual} is not in individuals`);
    const t = get('position', p.t_s, '<f8', 1);
    const pair = (u: 'px' | 'cm') => {
      const xr = u === 'px' ? p.x_px : p.x_cm;
      const yr = u === 'px' ? p.y_px : p.y_cm;
      if ((xr === null) !== (yr === null)) {
        out.push(`position: x_${u} and y_${u} are not given together`);
        return false;
      }
      if (xr === null || yr === null) return false;
      const x = get('position', xr, '<f8', 1);
      const y = get('position', yr, '<f8', 1);
      if (t) length('position', t.shape[0], x, y);
      if (x && y && x.shape[0] === y.shape[0]) {
        for (let i = 0; i < x.data.length; i++)
          if (Number.isNaN(x.data[i]) !== Number.isNaN(y.data[i])) {
            out.push(`position: x_${u} and y_${u} are not lost together`);
            break;
          }
      }
      return true;
    };
    const hasPx = pair('px');
    const hasCm = pair('cm');
    if (!hasPx && !hasCm) out.push('position: neither pixels nor centimetres are given');
    if (t) {
      if (p.frames !== null) length('position', t.shape[0], get('position', p.frames, '<i4', 1));
      if (p.confidence !== null)
        length('position', t.shape[0], get('position', p.confidence, '<f8', 1));
      if (!increasing(t.data)) out.push('position: times do not increase');
    }
  }

  const q = doc.pose;
  if (q) {
    clock('pose', q.clock);
    unique('pose keypoints', q.keypoints);
    const k = q.keypoints.length;
    if (q.skeleton.some(([i, j]) => i >= k || j >= k))
      out.push('pose: a skeleton edge names a keypoint that is not there');
    const t = get('pose', q.t_s, '<f8', 1);
    const xy = get('pose', q.xy, '<f8', 4);
    const conf = get('pose', q.confidence, '<f8', 3);
    if (t) {
      const n = t.shape[0];
      const ind = doc.individuals.length;
      if (xy && !sameShape(xy.shape, [n, ind, k, 2]))
        out.push(`pose: xy must have shape [${n}, ${ind}, ${k}, 2]`);
      if (conf && !sameShape(conf.shape, [n, ind, k]))
        out.push(`pose: confidence must have shape [${n}, ${ind}, ${k}]`);
      if (q.frames !== null) length('pose', n, get('pose', q.frames, '<i4', 1));
      if (!increasing(t.data)) out.push('pose: times do not increase');
    }
  }

  const h = doc.head_orientation;
  if (h) {
    clock('head_orientation', h.clock);
    const t = get('head_orientation', h.t_s, '<f8', 1);
    const qs = [h.qw, h.qx, h.qy, h.qz].map((r) => get('head_orientation', r, '<f8', 1));
    if (t) {
      length('head_orientation', t.shape[0], ...qs);
      if (!increasing(t.data)) out.push('head_orientation: times do not increase');
    }
  }
  for (const ref of arrays.keys())
    if (!used.has(ref)) out.push(`arrays: "${ref}" is not referenced by any series`);

  const a = doc.arena;
  if (a) {
    const cal = a.calibration;
    if (cal.method === 'scale' && !(cal.homography === null && (cal.cm_per_px ?? 0) > 0))
      out.push('arena: a scale calibration needs cm_per_px above 0 and no homography');
    if (cal.method === 'homography' && !(cal.homography !== null && cal.cm_per_px === null))
      out.push('arena: a homography calibration needs the homography and no cm_per_px');
  } else if (doc.zones.length > 0) out.push('zones: given without an arena');
  unique(
    'zones',
    doc.zones.map((z) => z.id),
  );
  for (const z of doc.zones) {
    const ok =
      z.shape === 'polygon'
        ? z.points_cm.length >= 3 && z.radius_cm === null
        : z.points_cm.length === 1 && (z.radius_cm ?? 0) > 0;
    if (!ok)
      out.push(
        `zone "${z.id}": a polygon needs three or more points and no radius, a circle its centre and a radius above 0`,
      );
  }

  for (const e of doc.epochs) {
    clock(`epochs "${e.name}"`, e.clock);
    if (e.bouts.some((x) => x.stop_s < x.start_s))
      out.push(`epochs "${e.name}": an epoch stops before it starts`);
    if (e.bouts.some((x) => x.emit_s != null && x.emit_s < x.start_s))
      out.push(`epochs "${e.name}": an epoch is emitted before its onset`);
  }
  for (const m of doc.markers) {
    clock(`markers "${m.name}"`, m.clock);
    if (m.events.some((x) => x.emit_s != null && x.emit_s < x.time_s))
      out.push(`markers "${m.name}": a marker is emitted before its onset`);
  }
  const l = doc.frame_labels;
  if (l) {
    clock('frame_labels', l.clock);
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
  ] as const)
    unique(
      what,
      sets.map((s) => s.name),
    );
  return out;
}

/** The arrays of an npz's bytes, keyed by name; only `<f8` and `<i4` are taken. */
function npzArrays(npz: Uint8Array): Map<string, BehaviorArray> {
  const parsed = parseNpz(npz.slice().buffer);
  const out = new Map<string, BehaviorArray>();
  for (const name of parsed.arrayNames) {
    const a = parsed.arrays[name];
    if (a.fortranOrder) throw new Error(`"${name}" is in Fortran order`);
    if (a.dtype === '<f8' || a.dtype === '<i4')
      out.set(name, { data: a.data as Float64Array | Int32Array, shape: a.shape });
    else throw new Error(`"${name}" is ${a.dtype}; the artifact holds <f8 and <i4 only`);
  }
  return out;
}

/**
 * Read an artifact: the JSON text, then, when the document has `arrays`, its npz side file through
 * `loadArrays` (given the file name from `arrays.file`, a plain name in the JSON's folder; it
 * returns the bytes, or null when the file is not there). Checks the format and version (version 1
 * is refused: re-import the session), the schema, the side file's hash, then
 * {@link behaviorProblems}.
 */
export async function readBehavior(
  text: string,
  loadArrays: (file: string) => Promise<Uint8Array<ArrayBuffer> | null>,
): Promise<ReadResult<Behavior>> {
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
      error:
        o.version < BEHAVIOR_VERSION
          ? `calab-behavior is version ${o.version}; this build reads version ${BEHAVIOR_VERSION} only. Import the session's behaviour files again to write version ${BEHAVIOR_VERSION}.`
          : `calab-behavior is version ${o.version}; this build reads version ${BEHAVIOR_VERSION} only. Open it with a newer CaLab.`,
    };
  const errors = validate(BEHAVIOR_SCHEMA, o);
  if (errors.length > 0)
    return { ok: false, reason: 'invalid', error: `calab-behavior: ${describeErrors(errors)}` };
  const doc = o as unknown as BehaviorFile;
  let arrays = new Map<string, BehaviorArray>();
  let npz: Uint8Array<ArrayBuffer> | null = null;
  if (doc.arrays) {
    if (!/^[^/\\]+$/.test(doc.arrays.file) || doc.arrays.file.startsWith('.'))
      return {
        ok: false,
        reason: 'invalid',
        error: `calab-behavior: arrays.file ${JSON.stringify(doc.arrays.file)} is not a plain file name`,
      };
    npz = await loadArrays(doc.arrays.file);
    if (!npz)
      return {
        ok: false,
        reason: 'invalid',
        error: `calab-behavior: its arrays file ${doc.arrays.file} is missing`,
      };
    const hash = await sha256Hex(npz);
    if (hash !== doc.arrays.sha256)
      return {
        ok: false,
        reason: 'invalid',
        error: `calab-behavior: ${doc.arrays.file} is not the arrays file this artifact was written with (its hash differs)`,
      };
    try {
      arrays = npzArrays(npz);
    } catch (e) {
      return {
        ok: false,
        reason: 'invalid',
        error: `calab-behavior: ${doc.arrays.file} (${errMsg(e)})`,
      };
    }
  }
  const problems = behaviorProblems({ doc, arrays });
  if (problems.length > 0)
    return { ok: false, reason: 'invalid', error: `calab-behavior: ${problems.join('; ')}` };
  return { ok: true, value: { doc, arrays, npz } };
}

/** The artifact's JSON text, checked first (a broken artifact is a bug in the writer and throws). */
export function behaviorText(b: Behavior): string {
  const errors = validate(BEHAVIOR_SCHEMA, b.doc);
  const problems = errors.length > 0 ? [describeErrors(errors)] : behaviorProblems(b);
  if (problems.length > 0)
    throw new Error(`Refusing to write calab-behavior: ${problems.join('; ')}`);
  return JSON.stringify(b.doc);
}

/** The `<f8` array `ref` of `b`; throws when it is absent or of another dtype. */
export function behaviorF64(b: Pick<Behavior, 'arrays'>, ref: string): Float64Array {
  const a = b.arrays.get(ref)?.data;
  if (!(a instanceof Float64Array)) throw new Error(`calab-behavior has no <f8 array "${ref}"`);
  return a;
}

/** The artifact's neural clock, or null for a behaviour-only artifact. */
export function neuralClock(doc: BehaviorFile): BehaviorClock | null {
  return doc.clocks.find((c) => c.kind === 'neural') ?? null;
}

/** True when clock `id` is the artifact's neural clock. */
export function isNeuralClock(doc: BehaviorFile, id: string): boolean {
  return neuralClock(doc)?.id === id;
}

/**
 * How times on clock `id` reach the neural clock: `identity` when they are on it, `sync` with the
 * artifact's entry from `id` to it, `unsynced` when the artifact has neither a neural clock nor a
 * sync to it (the consumer's own setting, such as CaBaNA's `preprocess.clock`, maps them).
 */
export type ClockToNeural =
  { kind: 'identity' } | { kind: 'sync'; sync: BehaviorSync } | { kind: 'unsynced' };

/** See {@link ClockToNeural}. */
export function clockToNeural(doc: BehaviorFile, id: string): ClockToNeural {
  const n = neuralClock(doc);
  if (!n) return { kind: 'unsynced' };
  if (n.id === id) return { kind: 'identity' };
  const sync = doc.sync.find((s) => s.from === id && s.to === n.id);
  return sync ? { kind: 'sync', sync } : { kind: 'unsynced' };
}

/** The clock an import names: the behaviour camera's or the miniscope's (neural). */
export type ImportClock = 'camera' | 'neural';

/** The clocks {@link buildBehavior} declares, by the {@link ImportClock} they stand for. */
const IMPORT_CLOCKS: Record<ImportClock, Omit<BehaviorClock, 'stream'>> = {
  camera: { id: 'camera', kind: 'camera' },
  neural: { id: 'neural', kind: 'neural' },
};

/** The name of the one individual an import or a single-animal writer declares. */
export const DEFAULT_INDIVIDUAL = 'animal';

/** The provenance of a series read from a file with reader `method`. */
export function importedProvenance(method: string): BehaviorProvenance {
  return { run: null, method, params_fingerprint: null, causal: false, edited: false };
}

/** Pose keypoints for {@link buildBehavior}: `xy` (T×I×K×2) and `confidence` (T×I×K), C order. */
export interface PoseParts {
  keypoints: string[];
  skeleton?: [number, number][];
  units: 'px' | 'cm';
  clock: ImportClock;
  t_s: ArrayLike<number>;
  frames?: ArrayLike<number> | null;
  xy: Float64Array;
  confidence: Float64Array;
  model?: BehaviorPoseModel | null;
  provenance: BehaviorProvenance;
}

/** What {@link buildBehavior} takes. Absent parts become `null` or empty lists in the artifact. */
export interface BehaviorParts {
  /** The session id. */
  session: string;
  /** The behaviour camera's stream ref, when it is a registered stream. */
  stream?: string | null;
  created: Date;
  sources?: BehaviorSource[];
  /** Default `[DEFAULT_INDIVIDUAL]`. */
  individuals?: string[];
  /** The behaviour camera's frame times and the reader they came from. */
  camera?: (FrameTimes & { method: string }) | null;
  position?: {
    table: PositionTable;
    units: 'px' | 'cm';
    clock?: ImportClock;
    /** The frame times a frame-numbered table is placed by, in place of the camera's. */
    frameTimes?: FrameTimes | null;
    provenance: BehaviorProvenance;
  } | null;
  pose?: PoseParts | null;
  headOrientation?: {
    table: HeadOrientationTable;
    clock?: ImportClock;
    provenance: BehaviorProvenance;
  } | null;
  /** A sync from the camera clock to the neural clock (both are declared). */
  sync?: Omit<BehaviorSync, 'from' | 'to'> | null;
  arena?: BehaviorArena | null;
  zones?: BehaviorZone[];
  epochs?: {
    name: string;
    bouts: (Epoch & Pick<BehaviorEpoch, 'emit_s'>)[];
    clock: ImportClock;
    exclusive?: boolean | null;
    source?: string | null;
    origin?: 'manual' | 'auto' | 'imported';
    scorer?: string | null;
    provenance: BehaviorProvenance;
  }[];
  markers?: {
    name: string;
    events: (Marker & { emit_s?: number | null })[];
    clock: ImportClock;
    source?: string | null;
    provenance: BehaviorProvenance;
  }[];
  /** Per-frame labels; `clock` defaults to the camera's (the frames are camera frames). */
  frameLabels?: (FrameLabelsTable & { clock?: ImportClock; provenance: BehaviorProvenance }) | null;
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

/**
 * The npz of `arrays`: entries stored uncompressed (as `np.savez` does) with a fixed time stamp,
 * so the same arrays always give the same bytes and the same hash.
 */
function npzBytes(arrays: ReadonlyMap<string, BehaviorArray>): Uint8Array<ArrayBuffer> {
  const files: Record<string, Uint8Array> = {};
  for (const [name, a] of arrays) files[`${name}.npy`] = new Uint8Array(writeNpy(a.data, a.shape));
  return new Uint8Array(zipFiles(files, { level: 0, mtime: new Date(1980, 0, 1) }));
}

/**
 * Assemble the artifact from parsed parts: the document, its arrays and the npz bytes. Throws
 * {@link BehaviorImportError} when the parts do not fit.
 */
export async function buildBehavior(parts: BehaviorParts): Promise<Behavior> {
  const arrays = new Map<string, BehaviorArray>();
  const f64 = (name: string, v: ArrayLike<number | null>, shape?: number[]) => {
    arrays.set(name, {
      data: Float64Array.from(v, (x) => (x === null ? Number.NaN : x)),
      shape: shape ?? [v.length],
    });
    return name;
  };
  const i32 = (name: string, v: ArrayLike<number>) => {
    arrays.set(name, { data: Int32Array.from(v), shape: [v.length] });
    return name;
  };
  const used = new Set<ImportClock>();
  const on = (c: ImportClock) => (used.add(c), IMPORT_CLOCKS[c].id);
  if (parts.sync) used.add('camera').add('neural');

  const cam = parts.camera;
  const pos = parts.position;
  const pose = parts.pose;
  const head = parts.headOrientation;
  const individuals = parts.individuals ?? [DEFAULT_INDIVIDUAL];
  const doc: BehaviorFile = {
    format: BEHAVIOR_FORMAT,
    version: BEHAVIOR_VERSION,
    created: parts.created.toISOString(),
    session: parts.session,
    stream: parts.stream ?? null,
    sources: parts.sources ?? [],
    individuals,
    clocks: [],
    sync: [],
    arrays: null,
    camera: cam
      ? {
          clock: on('camera'),
          frames: i32('camera.frames', cam.frames),
          t_s: f64('camera.t_s', cam.t_s),
          provenance: importedProvenance(cam.method),
        }
      : null,
    position: pos
      ? {
          individual: 0,
          point: 'centroid',
          clock: on(pos.clock ?? 'camera'),
          frames: pos.table.frames ? i32('position.frames', pos.table.frames) : null,
          t_s: f64('position.t_s', positionTimes(pos.table, pos.frameTimes ?? cam)),
          x_px: pos.units === 'px' ? f64('position.x_px', pos.table.x) : null,
          y_px: pos.units === 'px' ? f64('position.y_px', pos.table.y) : null,
          x_cm: pos.units === 'cm' ? f64('position.x_cm', pos.table.x) : null,
          y_cm: pos.units === 'cm' ? f64('position.y_cm', pos.table.y) : null,
          confidence: null,
          provenance: pos.provenance,
        }
      : null,
    pose: pose
      ? {
          keypoints: pose.keypoints,
          skeleton: pose.skeleton ?? [],
          units: pose.units,
          clock: on(pose.clock),
          frames: pose.frames ? i32('pose.frames', pose.frames) : null,
          t_s: f64('pose.t_s', pose.t_s),
          xy: f64('pose.xy', pose.xy, [
            pose.t_s.length,
            individuals.length,
            pose.keypoints.length,
            2,
          ]),
          confidence: f64('pose.confidence', pose.confidence, [
            pose.t_s.length,
            individuals.length,
            pose.keypoints.length,
          ]),
          model: pose.model ?? null,
          provenance: pose.provenance,
        }
      : null,
    head_orientation: head
      ? {
          clock: on(head.clock ?? 'neural'),
          t_s: f64('head_orientation.t_s', head.table.t_s),
          qw: f64('head_orientation.qw', head.table.qw),
          qx: f64('head_orientation.qx', head.table.qx),
          qy: f64('head_orientation.qy', head.table.qy),
          qz: f64('head_orientation.qz', head.table.qz),
          provenance: head.provenance,
        }
      : null,
    arena: parts.arena ?? null,
    zones: parts.zones ?? [],
    epochs: (parts.epochs ?? []).map((e) => ({
      name: e.name,
      clock: on(e.clock),
      exclusive: e.exclusive ?? null,
      source: e.source ?? null,
      origin: e.origin ?? 'imported',
      scorer: e.scorer ?? null,
      provenance: e.provenance,
      bouts: e.bouts,
    })),
    markers: (parts.markers ?? []).map((m) => ({
      name: m.name,
      clock: on(m.clock),
      source: m.source ?? null,
      provenance: m.provenance,
      events: m.events,
    })),
    frame_labels: parts.frameLabels
      ? {
          clock: on(parts.frameLabels.clock ?? 'camera'),
          frames: parts.frameLabels.frames,
          columns: parts.frameLabels.columns,
          provenance: parts.frameLabels.provenance,
        }
      : null,
  };
  doc.clocks = (['camera', 'neural'] as const)
    .filter((c) => used.has(c))
    .map((c) => ({ ...IMPORT_CLOCKS[c], stream: c === 'camera' ? (parts.stream ?? null) : null }));
  if (parts.sync) doc.sync = [{ from: 'camera', to: 'neural', ...parts.sync }];
  let npz: Uint8Array<ArrayBuffer> | null = null;
  if (arrays.size > 0) {
    npz = npzBytes(arrays);
    const entries: BehaviorArrayEntry[] = [...arrays].map(([name, a]) => ({
      name,
      dtype: dtypeOf(a.data),
      shape: a.shape,
    }));
    doc.arrays = { file: BEHAVIOR_ARRAYS_FILE, sha256: await sha256Hex(npz), entries };
  }
  const problems = behaviorProblems({ doc, arrays });
  if (problems.length > 0) throw new BehaviorImportError(problems.join('; '));
  return { doc, arrays, npz };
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
  eventClock?: ImportClock;
  /** Names of epoch sets whose labels exclude each other (zones). */
  exclusiveEpochs?: string[];
  /**
   * The value both coordinates hold in a row the tracker lost; `null` marks none. Default
   * {@link LOST_POSITION}.
   */
  positionLostValue?: number | null;
  /**
   * The miniscope's frame numbers and times. Used only when no camera time stamps are given: a
   * position or frame-label file that counts frames then counts the miniscope's frames and is on
   * the neural clock, as CaBaNA's loader reads a session without behavior time stamps.
   */
  neuralFrames?: FrameTimes | null;
}

/** The result of an import. */
export interface BehaviorImport {
  behavior: Behavior;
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
 * is given). The camera and neural clocks are declared as the series use them, with no sync
 * between them. Throws {@link BehaviorImportError} for a file no reader matches or a choice the
 * files leave open.
 */
export async function importBehavior(
  files: readonly BehaviorFileInput[],
  options: BehaviorImportOptions,
): Promise<BehaviorImport> {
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
  const neuralFrames = camera ? null : (options.neuralFrames ?? null);
  let position: PositionTable | null = null;
  let positionSource = positionFile;
  const parsePosition = (text: string) =>
    parsePositionCsv(
      text,
      options.positionLostValue === undefined ? LOST_POSITION : options.positionLostValue,
    );
  if (positionFile) position = readWith(positionFile, parsePosition);
  else if (labelsFile && hasColumns(labelsFile.text, 'x', 'y')) {
    position = readWith(labelsFile, parsePosition);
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
      clock: eventClock as ImportClock,
      exclusive: options.exclusiveEpochs ? options.exclusiveEpochs.includes(name) : null,
      source: f.path,
      provenance: importedProvenance('epochs-csv'),
    };
  });
  const markers = (kinds.get('markers-csv') ?? []).map((f) => {
    source(f, 'markers-csv');
    return {
      name: baseName(f.path),
      events: readWith(f, parseMarkersCsv),
      clock: eventClock as ImportClock,
      source: f.path,
      provenance: importedProvenance('markers-csv'),
    };
  });

  const behavior = await buildBehavior({
    session: options.session,
    stream: options.stream,
    created: options.created,
    sources,
    camera: camera ? { ...camera, method: 'miniscope-timestamps' } : null,
    position:
      position && options.positionUnits
        ? {
            table: position,
            units: options.positionUnits,
            ...(neuralFrames && position.frames
              ? { clock: 'neural' as const, frameTimes: neuralFrames }
              : {}),
            provenance: importedProvenance(
              positionSource === labelsFile ? 'frame-labels-csv' : 'position-csv',
            ),
          }
        : null,
    headOrientation: headFile
      ? {
          table: readWith(headFile, parseHeadOrientation),
          provenance: importedProvenance('miniscope-head-orientation'),
        }
      : null,
    epochs,
    markers,
    frameLabels: labelsFile
      ? {
          ...readWith(labelsFile, parseFrameLabels),
          ...(neuralFrames ? { clock: 'neural' as const } : {}),
          provenance: importedProvenance('frame-labels-csv'),
        }
      : null,
  });
  return { behavior, warnings };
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
