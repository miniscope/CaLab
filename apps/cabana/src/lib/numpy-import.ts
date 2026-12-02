/**
 * Behaviour from NumPy arrays: `.npy` and `.npz` files read with `@calab/io`, arrays the user maps
 * to roles (position x/y or N x 2, times or a sample rate, per-frame labels, epoch starts and
 * stops, marker times), checked for matching lengths and normalised into the same `calab-behavior`
 * artifact the CSV importers make. Pure apart from reading the files; no role or unit is guessed.
 */
import { parseNpy, parseNpz, sha256Hex } from '@calab/io';
import {
  BehaviorImportError,
  buildBehavior,
  importedProvenance,
  listDataFiles,
  type BehaviorImport,
  type ImportClock,
  type BehaviorSource,
  type ProjectFolder,
} from '@calab/project';
import type { NpyResult } from '@calab/core';

/** One array of a `.npy` or `.npz` file: what the mapping refers to by `ref`. */
export interface NumpyArray {
  /** `<path>#<array name>` (`<path>` alone for a `.npy` file); unique within a session. */
  ref: string;
  path: string;
  name: string;
  shape: number[];
  /** The on-disk dtype descriptor (`<f8`, `|b1`, ...). */
  dtype: string;
  data: NpyResult['data'];
  fortranOrder: boolean;
  /** Size and hash of the file it came from (shared by its arrays). */
  bytes: number;
  sha256: string;
}

/** `.npy` and `.npz` files below a session's folder, by path. */
export async function findNumpyFiles(
  folder: ProjectFolder,
  session: string,
): Promise<{ path: string; file: File }[]> {
  return listDataFiles(folder, session, (n) => /\.(npy|npz)$/i.test(n));
}

/** The arrays of one file; throws a sentence the user can act on when it cannot be read. */
export async function readNumpyArrays(path: string, file: File): Promise<NumpyArray[]> {
  const buf = await file.arrayBuffer();
  const sha256 = await sha256Hex(buf);
  const make = (name: string, a: NpyResult, ref: string): NumpyArray => ({
    ref,
    path,
    name,
    shape: a.shape,
    dtype: a.dtype,
    data: a.data,
    fortranOrder: a.fortranOrder,
    bytes: buf.byteLength,
    sha256,
  });
  try {
    if (/\.npz$/i.test(path)) {
      const z = parseNpz(buf);
      return z.arrayNames.map((n) => make(n, z.arrays[n], `${path}#${n}`));
    }
    return [make(path.split('/').pop() ?? path, parseNpy(buf), path)];
  } catch (e) {
    throw new BehaviorImportError(`${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The element at `(i, j)` of a 2-D array, whichever order it is stored in. */
function at2(a: NumpyArray, i: number, j: number): number {
  const [rows, cols] = a.shape;
  return Number(a.data[a.fortranOrder ? i + j * rows : i * cols + j]);
}

/** How the times of the position samples (and of per-frame labels) are given. */
export type TimeSource =
  { kind: 'times'; ref: string } | { kind: 'rate'; hz: number; t0_s: number };

/** A per-frame label column. */
export interface LabelMap {
  name: string;
  ref: string;
  kind: 'binary' | 'categorical';
}

/** The roles the user gave the arrays; `null` or empty: not provided. */
export interface NumpyMapping {
  position: { kind: 'xy'; x: string; y: string } | { kind: 'xy2'; xy: string } | null;
  /** Times of the position samples, seconds. */
  time: TimeSource | null;
  labels: LabelMap[];
  epochs: { name: string; label: string; starts: string; stops: string }[];
  markers: { name: string; label: string; times: string }[];
}

/** No role mapped. */
export const emptyMapping = (): NumpyMapping => ({
  position: null,
  time: null,
  labels: [],
  epochs: [],
  markers: [],
});

/** The number of elements of a 1-D array (or N x 1); null for any other shape. */
export function vectorLength(a: NumpyArray): number | null {
  if (a.shape.length === 1) return a.shape[0];
  if (a.shape.length === 2 && a.shape[1] === 1) return a.shape[0];
  return null;
}

/** The unit the user gives position in. */
export type PositionUnits = 'px' | 'cm';

/**
 * What is wrong with `mapping` over `arrays`, one sentence each; empty when it can be imported.
 * Length checks are exact: a position, its times and the labels are one sample each.
 */
export function mappingProblems(
  arrays: ReadonlyMap<string, NumpyArray>,
  m: NumpyMapping,
): string[] {
  const out: string[] = [];
  const get = (ref: string, what: string): NumpyArray | null => {
    const a = arrays.get(ref);
    if (!a)
      out.push(
        ref === '' ? `${what}: choose an array.` : `${what}: the array ${ref} is not loaded.`,
      );
    return a ?? null;
  };
  const vec = (ref: string, what: string): number | null => {
    const a = get(ref, what);
    if (!a) return null;
    const n = vectorLength(a);
    if (n === null)
      out.push(`${what}: ${a.name} has shape (${a.shape.join(', ')}); it must be 1-D.`);
    return n;
  };
  let samples: number | null = null;
  if (m.position?.kind === 'xy') {
    const nx = vec(m.position.x, 'Position x');
    const ny = vec(m.position.y, 'Position y');
    if (nx !== null && ny !== null && nx !== ny)
      out.push(`Position x has ${nx} samples but y has ${ny}.`);
    samples = nx;
  } else if (m.position?.kind === 'xy2') {
    const a = get(m.position.xy, 'Position');
    if (a) {
      if (a.shape.length !== 2 || a.shape[1] !== 2)
        out.push(
          `Position: ${a.name} has shape (${a.shape.join(', ')}); it must be N x 2 (x and y per sample).`,
        );
      else samples = a.shape[0];
    }
  }
  if (m.position) {
    if (!m.time) out.push('Position needs its times: give a times array or a sample rate.');
    else if (m.time.kind === 'rate') {
      if (!(m.time.hz > 0) || !Number.isFinite(m.time.hz))
        out.push('The sample rate must be a positive number of Hz.');
      if (!Number.isFinite(m.time.t0_s)) out.push('The first sample’s time must be a number.');
    } else {
      const nt = vec(m.time.ref, 'Times');
      if (nt !== null && samples !== null && nt !== samples)
        out.push(`Position has ${samples} samples but the times array has ${nt}.`);
    }
  }
  for (const l of m.labels) {
    const n = vec(l.ref, `Labels "${l.name}"`);
    if (n !== null && samples !== null && n !== samples)
      out.push(`Labels "${l.name}" has ${n} frames but position has ${samples} samples.`);
    const a = arrays.get(l.ref);
    if (a && l.kind === 'binary') {
      const bad = Array.from(a.data as ArrayLike<number>).some(
        (v) => Number.isFinite(v) && v !== 0 && v !== 1,
      );
      if (bad) out.push(`Labels "${l.name}" is marked binary but holds values other than 0 and 1.`);
    }
  }
  for (const e of m.epochs) {
    const ns = vec(e.starts, `Epochs "${e.name}" starts`);
    const ne = vec(e.stops, `Epochs "${e.name}" stops`);
    if (ns !== null && ne !== null && ns !== ne)
      out.push(`Epochs "${e.name}" has ${ns} starts but ${ne} stops.`);
  }
  for (const k of m.markers) vec(k.times, `Markers "${k.name}"`);
  const names = [
    ...m.labels.map((l) => l.name),
    ...m.epochs.map((e) => e.name),
    ...m.markers.map((k) => k.name),
  ];
  if (names.some((n) => n.trim() === ''))
    out.push('Every label column, epoch set and marker set needs a name.');
  const dup = (xs: string[]) => new Set(xs).size !== xs.length;
  if (
    dup(m.epochs.map((e) => e.name)) ||
    dup(m.markers.map((k) => k.name)) ||
    dup(m.labels.map((l) => l.name))
  )
    out.push('Two sets of the same kind share a name.');
  if (!m.position && m.epochs.length + m.markers.length + m.labels.length === 0)
    out.push('Map at least one role.');
  return out;
}

const finiteOrNull = (v: number): number | null => (Number.isFinite(v) ? v : null);

/** The values of a vector array as numbers (NaN where not finite). */
function values(a: NumpyArray): number[] {
  return Array.from(a.data as ArrayLike<number>, Number);
}

/**
 * Normalise mapped arrays into a `calab-behavior` artifact for `session`. `units` and `clock` are
 * the user's answers: the clock applies to the position and to every epoch and marker set. Throws
 * {@link BehaviorImportError} with the first problem when the mapping does not fit the arrays.
 */
export async function buildNumpyBehavior(
  arrays: ReadonlyMap<string, NumpyArray>,
  m: NumpyMapping,
  opts: {
    session: string;
    stream?: string | null;
    created: Date;
    units?: PositionUnits;
    clock: ImportClock;
  },
): Promise<BehaviorImport> {
  const problems = mappingProblems(arrays, m);
  if (problems.length > 0) throw new BehaviorImportError(problems.join(' '));
  if (m.position && !opts.units)
    throw new BehaviorImportError(
      'Say whether the positions are in pixels (px) or centimetres (cm).',
    );
  const arr = (ref: string) => arrays.get(ref) as NumpyArray;
  const used = new Map<string, Set<string>>();
  const use = (ref: string, role: string) => {
    const a = arr(ref);
    used.set(a.path, (used.get(a.path) ?? new Set()).add(role));
  };

  const provenance = importedProvenance('numpy-array');
  let position: Parameters<typeof buildBehavior>[0]['position'] = null;
  let samples = 0;
  if (m.position && m.time) {
    let x: number[];
    let y: number[];
    if (m.position.kind === 'xy') {
      x = values(arr(m.position.x));
      y = values(arr(m.position.y));
      use(m.position.x, 'behavior-position');
      use(m.position.y, 'behavior-position');
    } else {
      const a = arr(m.position.xy);
      const n = a.shape[0];
      x = Array.from({ length: n }, (_, i) => at2(a, i, 0));
      y = Array.from({ length: n }, (_, i) => at2(a, i, 1));
      use(m.position.xy, 'behavior-position');
    }
    samples = x.length;
    let t: number[];
    if (m.time.kind === 'times') {
      t = values(arr(m.time.ref));
      use(m.time.ref, 'behavior-position');
    } else {
      const { hz, t0_s } = m.time;
      t = Array.from({ length: samples }, (_, i) => t0_s + i / hz);
    }
    // A sample lost in one coordinate is lost in both.
    const lost = x.map((v, i) => !Number.isFinite(v) || !Number.isFinite(y[i]));
    position = {
      table: {
        frames: null,
        t_s: t,
        x: x.map((v, i) => (lost[i] ? null : v)),
        y: y.map((v, i) => (lost[i] ? null : finiteOrNull(v))),
        n_lost: lost.filter(Boolean).length,
      },
      units: opts.units as PositionUnits,
      clock: opts.clock,
      provenance,
    };
  }

  const frameLabels =
    m.labels.length > 0
      ? {
          frames: Array.from({ length: vectorLength(arr(m.labels[0].ref)) as number }, (_, i) => i),
          columns: m.labels.map((l) => {
            use(l.ref, 'behavior-frame-labels');
            const v = values(arr(l.ref));
            return {
              name: l.name,
              kind: l.kind,
              values: v.map((x) =>
                !Number.isFinite(x) ? null : l.kind === 'categorical' ? String(x) : x,
              ),
            };
          }),
          clock: opts.clock,
          provenance,
        }
      : null;
  if (frameLabels) {
    const n = frameLabels.frames.length;
    if (
      frameLabels.columns.length !== m.labels.length ||
      m.labels.some((l) => vectorLength(arr(l.ref)) !== n)
    )
      throw new BehaviorImportError('The label arrays differ in length.');
  }

  const epochs = m.epochs.map((e) => {
    const a = values(arr(e.starts));
    const b = values(arr(e.stops));
    use(e.starts, 'behavior-epochs');
    use(e.stops, 'behavior-epochs');
    return {
      name: e.name,
      clock: opts.clock,
      source: arr(e.starts).path,
      provenance,
      bouts: a.map((s, i) => ({ label: e.label, start_s: s, stop_s: b[i] })),
    };
  });
  const markers = m.markers.map((k) => {
    use(k.times, 'behavior-markers');
    return {
      name: k.name,
      clock: opts.clock,
      source: arr(k.times).path,
      provenance,
      events: values(arr(k.times)).map((t) => ({ label: k.label, time_s: t })),
    };
  });

  const sources: BehaviorSource[] = [];
  for (const [path, roles] of used) {
    const any = [...arrays.values()].find((a) => a.path === path) as NumpyArray;
    for (const role of roles)
      sources.push({ path, role, format: 'numpy-array', bytes: any.bytes, sha256: any.sha256 });
  }
  const behavior = await buildBehavior({
    session: opts.session,
    stream: opts.stream,
    created: opts.created,
    sources,
    position,
    epochs,
    markers,
    frameLabels,
  });
  const warnings: string[] = [];
  if (position && position.table.n_lost > 0)
    warnings.push(
      `${position.table.n_lost} of ${samples} position samples are not finite and count as lost.`,
    );
  return { behavior, warnings };
}
