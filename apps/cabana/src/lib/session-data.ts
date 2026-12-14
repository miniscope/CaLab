/**
 * Reading what `resolve-inputs.ts` names for one session: the activity matrix and its cell ids and
 * frame times (from a CaDecon activity file, a cala export or an attached file), and the session's
 * `calab-behavior` artifact. Throws `SessionInputError` with a sentence the user can act on.
 */
import { errMsg } from '@calab/core';
import {
  openCadeconActivity,
  openCalaExport,
  parseNpy,
  sha256Hex,
  type ZipSource,
} from '@calab/io';
import {
  projectFile,
  readBehavior as readBehaviorFiles,
  type Behavior,
  type ProjectFolder,
} from '@calab/project';
import type { LooseActivity, ResolvedSession } from './resolve-inputs.ts';

/** An input that cannot be read, with what to do about it. */
export class SessionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionInputError';
  }
}

/** What a session's neural activity is, as read. */
export type ActivityKind =
  'CaDecon deconvolved events' | 'cala traces' | 'attached file' | 'CaBaNA file';

/**
 * The neural signal: deconvolved events (CaDecon), never negative, or fluorescence traces (cala),
 * whose noise runs below baseline. Place cells need events; auROC and PETH take either.
 */
export type NeuralSignal = 'events' | 'traces';

/** One session's neural activity on its frame times. */
export interface SessionActivity {
  kind: ActivityKind;
  signal: NeuralSignal;
  /** Negative samples and the cells holding them. */
  negative: { samples: number; cells: number };
  /** Cells x frames, cell after cell. */
  values: Float32Array;
  cellIds: Uint32Array;
  frames: number;
  /** Frames per second, Hz. */
  fs: number;
  /** Per-frame times, seconds, on the session clock; length `frames`. */
  frameTimes: Float64Array;
  /** What the user should know (a frame time source, an array chosen). */
  notes: string[];
}

/** Frame times that are all finite and strictly increasing, or a `SessionInputError`. */
function checkedTimes(t: Float64Array, what: string): Float64Array {
  for (let i = 0; i < t.length; i++) {
    if (!Number.isFinite(t[i]))
      throw new SessionInputError(
        `${what} has no frame times (cala did not know the recording's time stamps or rate). Run cala again with the recording's timeStamps.csv.`,
      );
    if (i > 0 && !(t[i] > t[i - 1]))
      throw new SessionInputError(`${what}'s frame times do not increase.`);
  }
  return t;
}

/** Negative samples of `values` (cells x `frames`, cell after cell) and the cells holding them. */
export function negativeSamples(
  values: Float32Array,
  frames: number,
): { samples: number; cells: number } {
  let samples = 0;
  let cells = 0;
  for (let c = 0; c * frames < values.length; c++) {
    let k = 0;
    for (let i = c * frames; i < (c + 1) * frames; i++) if (values[i] < 0) k++;
    samples += k;
    if (k > 0) cells++;
  }
  return { samples, cells };
}

/** A `SessionActivity` with its negative samples counted. */
const counted = (a: Omit<SessionActivity, 'negative'>): SessionActivity => ({
  ...a,
  negative: negativeSamples(a.values, a.frames),
});

/** An activity file or export as a `ZipSource`. */
const asSource = (f: File): ZipSource => f;

/** The activity of a resolved session. Throws when it is missing, blocked or unreadable. */
export async function readActivity(
  folder: ProjectFolder,
  r: ResolvedSession,
  loose?: { file: File; fs: number | null; signal: NeuralSignal | null },
): Promise<SessionActivity> {
  const a = r.activity;
  if (a.status === 'missing' || a.status === 'blocked')
    throw new SessionInputError(a.notes.join(' ') || 'The session has no neural data.');
  if (a.source === 'loose') {
    if (!loose) throw new SessionInputError('The attached neural data file is not loaded.');
    return readLoose(loose.file, loose.fs, loose.signal);
  }
  if (!a.result) throw new SessionInputError('The session has no neural data.');
  const file = await projectFile(folder, a.result.path);
  if (a.source === 'cadecon') {
    const x = await openCadeconActivity(asSource(file));
    return counted({
      kind: 'CaDecon deconvolved events',
      signal: 'events',
      values: x.activity,
      cellIds: x.cellIds,
      frames: x.frames,
      fs: x.samplingRateHz,
      frameTimes: checkedTimes(x.frameTimes, 'The CaDecon deconvolved events'),
      notes: [],
    });
  }
  const x = await openCalaExport(asSource(file), a.result.stream);
  const array = x.traceKinds.includes('traces_signed') ? 'traces_signed' : 'traces';
  return counted({
    kind: 'cala traces',
    signal: 'traces',
    values: await x.readCellMajor(array),
    cellIds: x.ids,
    frames: x.frames,
    fs: x.fps,
    frameTimes: checkedTimes(x.frameTimes.seconds, 'The cala export'),
    notes: [`${array}; frame times from ${x.frameTimes.source}.`],
  });
}

/**
 * An activity file attached by hand: a CaDecon activity (events) or cala export (traces) as `.npz`,
 * or a 2-D `.npy` of cells x frames at `fs` Hz holding `signal`, which the file cannot say. Cell ids
 * are the row numbers for a `.npy`.
 */
export async function readLoose(
  file: File,
  fs: number | null,
  signal: NeuralSignal | null = null,
): Promise<SessionActivity> {
  if (file.name.toLowerCase().endsWith('.npy')) {
    if (!fs || !(fs > 0))
      throw new SessionInputError('A .npy file has no frame rate: give its frame rate in Hz.');
    if (!signal)
      throw new SessionInputError(
        'A .npy file does not say what it holds: choose deconvolved events or fluorescence traces.',
      );
    const a = parseNpy(await file.arrayBuffer());
    if (a.shape.length !== 2)
      throw new SessionInputError('The .npy file must be a 2-D array of cells x frames.');
    const [cells, frames] = a.shape;
    return counted({
      kind: 'attached file',
      signal,
      values: Float32Array.from(a.data as ArrayLike<number>),
      cellIds: Uint32Array.from({ length: cells }, (_, i) => i),
      frames,
      fs,
      frameTimes: Float64Array.from({ length: frames }, (_, i) => i / fs),
      notes: ['Cell ids are row numbers; frame times are frame / rate.'],
    });
  }
  try {
    const x = await openCadeconActivity(asSource(file));
    return counted({
      kind: 'attached file',
      signal: 'events',
      values: x.activity,
      cellIds: x.cellIds,
      frames: x.frames,
      fs: x.samplingRateHz,
      frameTimes: checkedTimes(x.frameTimes, 'The attached file'),
      notes: [],
    });
  } catch (e) {
    try {
      const x = await openCalaExport(asSource(file), file.name);
      return counted({
        kind: 'attached file',
        signal: 'traces',
        values: await x.readCellMajor(
          x.traceKinds.includes('traces_signed') ? 'traces_signed' : 'traces',
        ),
        cellIds: x.ids,
        frames: x.frames,
        fs: x.fps,
        frameTimes: checkedTimes(x.frameTimes.seconds, 'The attached file'),
        notes: [],
      });
    } catch {
      throw new SessionInputError(
        `${file.name} is neither a CaDecon deconvolved-events file nor a cala export (${errMsg(e)}).`,
      );
    }
  }
}

/** The name, size and hash of an attached file, for the run record. */
export async function describeLoose(file: File): Promise<LooseActivity> {
  return { name: file.name, bytes: file.size, sha256: await sha256Hex(await file.arrayBuffer()) };
}

/**
 * The session's behavior artifact: its JSON and the npz beside it. Throws when either is missing
 * or cannot be read.
 */
export async function readBehavior(folder: ProjectFolder, r: ResolvedSession): Promise<Behavior> {
  const res = r.behavior.result;
  if (!res) throw new SessionInputError('The session has no behavior artifact.');
  const text = await (await projectFile(folder, res.path)).text();
  const dir = res.path.slice(0, res.path.lastIndexOf('/') + 1);
  const read = await readBehaviorFiles(text, async (name) => {
    try {
      return new Uint8Array(await (await projectFile(folder, dir + name)).arrayBuffer());
    } catch {
      return null;
    }
  });
  if (!read.ok) throw new SessionInputError(`${res.path} could not be read: ${read.error}`);
  return read.value;
}
