/**
 * Reading a cala export (`cala-export.npz`, format version 10; the layout is described in
 * `apps/cala/src/lib/export.ts` and `apps/cala/docs/projects.md`) for any CaLab app: cala's
 * result viewer, CaDecon and CaBaNA read it through `openCalaExport`.
 *
 * The archive is opened lazily (`ZipArchive`: its directory only, ZIP64-aware), so a file of any
 * size opens without being read whole. The small arrays are read at open; the trace matrices
 * are not: `readFrames` reads a block of frames, `readCellMajor` the whole matrix cell by cell.
 * A matrix is stored Fortran order (cells x frames), which is frame-major on disk, so a block of
 * frames is one contiguous byte range (a C-order file, e.g. re-saved by NumPy, is read whole
 * once and transposed per block).
 *
 * Only format version 10 opens: an export of another version is refused with the reason.
 */
import type { NumericTypedArray } from '@calab/core';
import { parseNpy, parseNpyHeader } from './npy-parser.ts';
import { ZipArchive, type ZipSource } from './zip-reader.ts';

/** The `meta_json.format` of a cala export. */
export const CALA_EXPORT_FORMAT = 'cala-export';
/** The only format version `openCalaExport` reads (the one cala writes). */
export const CALA_EXPORT_FORMAT_VERSION = 10;

/**
 * Where `frame_times_s` comes from: the recording's `timeStamps.csv` (`timestamps`), the
 * acquisition side of a live stream (`stream`), frame index ÷ frame rate when neither gave one
 * time per frame (`rate`), or nothing (`none`: no rate either; every time is NaN).
 */
export type FrameTimeSource = 'timestamps' | 'stream' | 'rate' | 'none';

/**
 * Where `um_per_pixel` comes from: the run's optics (`optics`), or the assumed Miniscope V4 when
 * the run did not give them (`assumed:miniscope-v4`).
 */
export type PixelScaleSource = 'optics' | 'assumed:miniscope-v4';

/** The trace matrices an export can hold. */
export type CalaTraceKind = 'traces' | 'traces_signed' | 'traces_live';

/**
 * The rows (cell indices, in order) a hand-off to CaDecon keeps: with `passOnly`, those whose
 * `qc_pass` is 1, or every row when QC judged none (every value below 0); without it, every row.
 * `judged` says whether QC judged any cell.
 */
export function qcPassRows(
  pass: ArrayLike<number>,
  passOnly: boolean,
): { rows: number[]; judged: boolean } {
  const all = Array.from({ length: pass.length }, (_, i) => i);
  let judged = false;
  for (let i = 0; i < pass.length && !judged; i++) judged = pass[i] >= 0;
  if (!passOnly || !judged) return { rows: all, judged };
  return { rows: all.filter((i) => pass[i] === 1), judged };
}

/** A cala export, opened. Frame arrays cover the export's own frames (one session). */
export interface CalaExport {
  formatVersion: number;
  /** `meta_json` as written. */
  meta: Record<string, unknown>;
  /** The recording's label (`meta_json.recording`), else the label given to `openCalaExport`. */
  label: string;
  width: number;
  height: number;
  /** Frames of the export (T). */
  frames: number;
  /** Frames per second, Hz (0: unknown). */
  fps: number;
  /**
   * Per-frame times in seconds on the session clock, length T: the clock the recording's
   * `timeStamps.csv` (and a behaviour camera's in the same session) is on, or the acquisition
   * side's for a live stream. With `source` `rate`, frame index ÷ `fps`.
   */
  frameTimes: { seconds: Float64Array; source: FrameTimeSource };
  /** Size of one frame pixel at the sample, µm, and where it comes from; null when unknown. */
  umPerPixel: { value: number; source: PixelScaleSource } | null;
  /** Library cell ids, the row order of every per-cell array. */
  ids: Uint32Array;
  /** (row, column) of each footprint's centre, px: `2 * cells` values. */
  centroidsYx: Float32Array;
  radiiPx: Float32Array;
  /** Footprints, CSR over the flat pixel index `row * width + column` (unfiltered weights). */
  footprints: { starts: Uint32Array; pixels: Uint32Array; values: Float32Array };
  /** The light outside each footprint's support on the moat grid; null when the run had none. */
  skirt: { starts: Uint32Array; blocks: Uint32Array; values: Float32Array; blockPx: number } | null;
  /** Frame at which each cell was first seen, on the run's frame axis (-1: unknown). */
  firstSeenFrame: Int32Array;
  /** QC columns: peak SNR (NaN: not measured), pass (1, 0, -1 not measured), flag bits. */
  qc: { peakSnr: Float32Array; pass: Int8Array; flags: Uint32Array };
  /**
   * The final keep region (`keep_mask`, `width * height`, 1 = kept): the pixels of the registered
   * frame that held data in every frame of Discover; null when the export has none.
   */
  keepMask: Uint8Array | null;
  /** The run file the export was written with (`meta_json.run`, a `calab-run` v2 document). */
  run: Record<string, unknown> | null;
  /** The trace matrices present. `traces` is always there. */
  traceKinds: CalaTraceKind[];
  /** Whether the archive holds `<name>.npy`. */
  has(name: string): boolean;
  /** `<name>.npy`, parsed (Fortran order already flipped to C order). */
  array(name: string): Promise<NumericTypedArray>;
  /** A UTF-8 JSON byte array (`meta_json`, `run_events_json`), parsed. */
  json(name: string): Promise<unknown>;
  /**
   * Frames `[from, to)` of every cell of trace matrix `kind`, frame after frame
   * (`(to - from) * cells` values). Throws when the export has no such matrix.
   */
  readFrames(from: number, to: number, kind?: CalaTraceKind): Promise<Float32Array>;
  /** Trace matrix `kind` whole, cell after cell (`cells * frames` values, row-major). */
  readCellMajor(kind?: CalaTraceKind): Promise<Float32Array>;
}

const asF32 = (a: NumericTypedArray): Float32Array =>
  a instanceof Float32Array ? a : Float32Array.from(a);
const asU32 = (a: NumericTypedArray): Uint32Array =>
  a instanceof Uint32Array ? a : Uint32Array.from(a);
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

async function readNpy(zip: ZipArchive, name: string) {
  return parseNpy((await zip.read(`${name}.npy`)).slice().buffer);
}

async function readJson(zip: ZipArchive, name: string): Promise<unknown> {
  const a = await readNpy(zip, name);
  const bytes = new Uint8Array(a.data.buffer, a.data.byteOffset, a.data.byteLength);
  return JSON.parse(new TextDecoder().decode(bytes));
}

/** The block reader of one trace matrix (Fortran order: byte ranges; C order: read once). */
async function frameReader(zip: ZipArchive, name: string, cells: number, frames: number) {
  if (cells === 0) return async () => new Float32Array(0);
  const head = parseNpyHeader(await zip.readRange(name, 0, Math.min(zip.entry(name).size, 65536)));
  if (head.dtype !== '<f4') throw new Error(`${name} is ${head.dtype}; float32 is expected.`);
  if (head.shape.length !== 2 || head.shape[0] !== cells || head.shape[1] !== frames)
    throw new Error(`${name} has shape (${head.shape.join(', ')}), not (${cells}, ${frames}).`);
  const check = (from: number, to: number) => {
    if (from < 0 || to > frames || to < from)
      throw new RangeError(`Frames ${from}..${to} are not in the traces.`);
  };
  if (head.fortranOrder) {
    return async (from: number, to: number) => {
      check(from, to);
      const bytes = await zip.readRange(
        name,
        head.dataOffset + from * cells * 4,
        head.dataOffset + to * cells * 4,
      );
      return new Float32Array(bytes.slice().buffer);
    };
  }
  let whole: Float32Array | null = null;
  return async (from: number, to: number) => {
    check(from, to);
    if (!whole) {
      const bytes = await zip.readRange(
        name,
        head.dataOffset,
        head.dataOffset + cells * frames * 4,
      );
      whole = new Float32Array(bytes.slice().buffer);
    }
    const out = new Float32Array((to - from) * cells);
    for (let f = from; f < to; f++)
      for (let j = 0; j < cells; j++) out[(f - from) * cells + j] = whole[j * frames + f];
    return out;
  };
}

/** `keep_mask`, or null when absent or not one byte per pixel of the frame. */
async function readKeep(zip: ZipArchive, px: number): Promise<Uint8Array | null> {
  if (!zip.has('keep_mask.npy')) return null;
  const a = (await readNpy(zip, 'keep_mask')).data;
  return a.length === px ? Uint8Array.from(a) : null;
}

/** Largest block of frames `readCellMajor` reads at once, bytes. */
const BLOCK_BYTES = 16 * 1048576;

/**
 * The run file a cala export carries (`meta_json.run`), or null when it has none. Throws with a
 * readable message when the file is not a cala export of this format version.
 */
export async function calaExportRunFile(src: ZipSource): Promise<Record<string, unknown> | null> {
  const { meta } = await openMeta(src);
  return isObj(meta.run) ? meta.run : null;
}

async function openMeta(
  src: ZipSource,
): Promise<{ zip: ZipArchive; meta: Record<string, unknown> }> {
  let zip: ZipArchive;
  try {
    zip = await ZipArchive.open(src);
  } catch {
    throw new Error('This is not a cala export (not an .npz file).');
  }
  if (!zip.has('meta_json.npy')) throw new Error('This is not a cala export (no meta_json).');
  const meta = await readJson(zip, 'meta_json');
  if (!isObj(meta) || meta.format !== CALA_EXPORT_FORMAT)
    throw new Error('This is not a cala export (meta_json names another format).');
  const v = meta.format_version;
  if (v !== CALA_EXPORT_FORMAT_VERSION)
    throw new Error(
      `This cala export is format version ${String(v)}; this build reads version ${CALA_EXPORT_FORMAT_VERSION} only. Run cala again to write it anew.`,
    );
  return { zip, meta };
}

const FRAME_TIME_SOURCES: readonly FrameTimeSource[] = ['timestamps', 'stream', 'rate', 'none'];
const PIXEL_SCALE_SOURCES: readonly PixelScaleSource[] = ['optics', 'assumed:miniscope-v4'];

/** Open a cala export. Throws with a readable message when it is not one of format version 10. */
export async function openCalaExport(src: ZipSource, label = ''): Promise<CalaExport> {
  const { zip, meta } = await openMeta(src);
  for (const k of [
    'cell_ids',
    'fov_shape',
    'footprint_starts',
    'traces',
    'frame_times_s',
    'um_per_pixel',
  ])
    if (!zip.has(`${k}.npy`)) throw new Error(`This cala export is incomplete (no ${k}).`);
  const shape = (await readNpy(zip, 'fov_shape')).data;
  const height = Number(shape[0]);
  const width = Number(shape[1]);
  const ids = asU32((await readNpy(zip, 'cell_ids')).data);
  const n = ids.length;
  const frames = num(meta.frames, 0);
  const rate = Number((await readNpy(zip, 'sampling_rate_hz')).data[0]);
  const times = (await readNpy(zip, 'frame_times_s')).data;
  if (times.length !== frames)
    throw new Error(`frame_times_s has ${times.length} values for ${frames} frames.`);
  const ft = isObj(meta.frame_times) ? meta.frame_times : {};
  const timeSource = FRAME_TIME_SOURCES.find((s) => s === ft.source) ?? 'none';
  const um = Number((await readNpy(zip, 'um_per_pixel')).data[0]);
  const umSource = PIXEL_SCALE_SOURCES.find((s) => s === meta.um_per_pixel_source);
  const skirt = zip.has('footprint_skirt_starts.npy')
    ? {
        starts: asU32((await readNpy(zip, 'footprint_skirt_starts')).data),
        blocks: asU32((await readNpy(zip, 'footprint_skirt_blocks')).data),
        values: asF32((await readNpy(zip, 'footprint_skirt_values')).data),
        blockPx: Number((await readNpy(zip, 'footprint_skirt_block_px')).data[0]),
      }
    : null;
  const kinds = (['traces', 'traces_signed', 'traces_live'] as const).filter((k) =>
    zip.has(`${k}.npy`),
  );
  const readers = new Map<CalaTraceKind, (from: number, to: number) => Promise<Float32Array>>();
  for (const k of kinds) readers.set(k, await frameReader(zip, `${k}.npy`, n, frames));
  const readFrames = (from: number, to: number, kind: CalaTraceKind = 'traces') => {
    const r = readers.get(kind);
    if (!r) throw new Error(`This cala export has no ${kind}.`);
    return r(from, to);
  };
  return {
    formatVersion: CALA_EXPORT_FORMAT_VERSION,
    meta,
    label: typeof meta.recording === 'string' && meta.recording ? meta.recording : label,
    width,
    height,
    frames,
    fps: rate > 0 ? rate : 0,
    frameTimes: { seconds: Float64Array.from(times), source: timeSource },
    umPerPixel: Number.isFinite(um) && um > 0 && umSource ? { value: um, source: umSource } : null,
    ids,
    centroidsYx: asF32((await readNpy(zip, 'centroids_yx')).data),
    radiiPx: asF32((await readNpy(zip, 'radii_px')).data),
    footprints: {
      starts: asU32((await readNpy(zip, 'footprint_starts')).data),
      pixels: asU32((await readNpy(zip, 'footprint_pixels')).data),
      values: asF32((await readNpy(zip, 'footprint_values')).data),
    },
    skirt,
    firstSeenFrame: Int32Array.from((await readNpy(zip, 'first_seen_frame')).data),
    qc: {
      peakSnr: asF32((await readNpy(zip, 'qc_peak_snr')).data),
      pass: Int8Array.from((await readNpy(zip, 'qc_pass')).data),
      flags: asU32((await readNpy(zip, 'qc_flags')).data),
    },
    keepMask: await readKeep(zip, width * height),
    run: isObj(meta.run) ? meta.run : null,
    traceKinds: [...kinds],
    has: (name) => zip.has(`${name}.npy`),
    array: async (name) => (await readNpy(zip, name)).data,
    json: (name) => readJson(zip, name),
    readFrames,
    async readCellMajor(kind: CalaTraceKind = 'traces') {
      const out = new Float32Array(n * frames);
      const step = Math.max(1, Math.floor(BLOCK_BYTES / Math.max(1, n * 4)));
      for (let f0 = 0; f0 < frames; f0 += step) {
        const f1 = Math.min(frames, f0 + step);
        const block = await readFrames(f0, f1, kind);
        for (let f = f0; f < f1; f++)
          for (let j = 0; j < n; j++) out[j * frames + f] = block[(f - f0) * n + j];
      }
      return out;
    },
  };
}
