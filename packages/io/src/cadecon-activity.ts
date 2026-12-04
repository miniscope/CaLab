/**
 * CaDecon's activity artifact (`cadecon-activity.npz`, format `cadecon-activity` version 1): the
 * deconvolved activity of one stream's cells, written by CaDecon into its run folder and read by
 * CaBaNA through `openCadeconActivity`. An uncompressed npz (`np.load` reads it):
 *
 *   activity          float32 [N, T]  event counts per frame, C order; a skipped cell's row is NaN
 *   cell_ids          uint32  [N]     the cala cell ids, the row order of every per-cell array
 *   alpha             float32 [N]     amplitude per event, fluorescence units (NaN: skipped)
 *   baseline          float32 [N]     baseline, fluorescence units (NaN: skipped)
 *   pve               float32 [N]     proportion of variance explained, in [0, 1] (NaN: skipped)
 *   spike_size        float32 [N]     the cell's one spike size over every session of its run,
 *                                     trace units, the same in each session's file (NaN: never
 *                                     solved); optional: files without it still open
 *   sampling_rate_hz  float32 [1]     frames per second, Hz
 *   frame_times_s     float64 [T]     per-frame times, seconds, copied from the cala export
 *   meta_json         uint8   [bytes] UTF-8 JSON: `format`, `format_version`, `app_version`,
 *                                     `created`, `source` (`run`, `stream`, `id_space`,
 *                                     `artifact`, `array`), `skipped_reason` (per cell, null or
 *                                     the reason), `kernel` (seconds), `fs`, `convergence`, `run`
 *                                     (the run file); CaDecon adds `mode`, `session` (this
 *                                     stream's entry of the run's `record.sessions`),
 *                                     `size_session` and `spike_size_busiest_alone` (per cell)
 *
 * Only format version 1 opens: a file of another version is refused with the reason.
 */
import { parseNpy } from './npy-parser.ts';
import { writeNpy, type NpyWritable } from './npy-writer.ts';
import { ZipArchive, type ZipSource } from './zip-reader.ts';
import { ZipStreamWriter, type ByteSink } from './zip-stream.ts';

/** The `meta_json.format` of a CaDecon activity file. */
export const CADECON_ACTIVITY_FORMAT = 'cadecon-activity';
/** The only format version `openCadeconActivity` reads (the one CaDecon writes). */
export const CADECON_ACTIVITY_FORMAT_VERSION = 1;

/** What `writeCadeconActivity` writes. Per-cell arrays are in one row order, `cellIds`'. */
export interface CadeconActivityInput {
  /** Event counts per frame, cell after cell (`cellIds.length * frames` values). */
  activity: Float32Array;
  /** Frames per cell (T). */
  frames: number;
  cellIds: Uint32Array;
  alpha: Float32Array;
  baseline: Float32Array;
  pve: Float32Array;
  /** Per cell, its spike size in trace units; omitted: no `spike_size` array is written. */
  spikeSize?: Float32Array;
  /** Frames per second, Hz (> 0). */
  samplingRateHz: number;
  /** Per-frame times, seconds, length T. */
  frameTimes: Float64Array;
  /**
   * The rest of `meta_json` (source, skipped reasons, kernel, convergence, run file); `format`
   * and `format_version` are set by the writer.
   */
  meta: Record<string, unknown>;
}

/** A CaDecon activity file, opened. */
export interface CadeconActivity {
  formatVersion: number;
  /** `meta_json` as written. */
  meta: Record<string, unknown>;
  /** Cells (N). */
  cells: number;
  /** Frames (T). */
  frames: number;
  /** Event counts per frame, cell after cell (`cells * frames` values). */
  activity: Float32Array;
  cellIds: Uint32Array;
  alpha: Float32Array;
  baseline: Float32Array;
  pve: Float32Array;
  /** Per cell, its spike size in trace units; null when the file has no `spike_size`. */
  spikeSize: Float32Array | null;
  /** Frames per second, Hz. */
  samplingRateHz: number;
  /** Per-frame times, seconds. */
  frameTimes: Float64Array;
  /** Per cell: why it was not solved, or null for a solved cell. */
  skippedReason: (string | null)[];
  /** The run file the activity was written with (`meta_json.run`), or null. */
  run: Record<string, unknown> | null;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const npyBytes = (data: NpyWritable, shape: number[]) => new Uint8Array(writeNpy(data, shape));

/**
 * Write a CaDecon activity file to `sink` (an uncompressed zip). Throws when the arrays disagree
 * in length or the sampling rate is not a positive number.
 */
export async function writeCadeconActivity(
  sink: ByteSink,
  input: CadeconActivityInput,
): Promise<void> {
  const n = input.cellIds.length;
  const t = input.frames;
  if (!(input.samplingRateHz > 0)) throw new Error('The sampling rate must be a positive number.');
  if (input.activity.length !== n * t)
    throw new Error(`activity has ${input.activity.length} values for ${n} cells x ${t} frames.`);
  for (const [name, a] of [
    ['alpha', input.alpha],
    ['baseline', input.baseline],
    ['pve', input.pve],
    ['spike_size', input.spikeSize ?? new Float32Array(n)],
  ] as const)
    if (a.length !== n) throw new Error(`${name} has ${a.length} values for ${n} cells.`);
  if (input.frameTimes.length !== t)
    throw new Error(`frame_times_s has ${input.frameTimes.length} values for ${t} frames.`);
  const meta = {
    ...input.meta,
    format: CADECON_ACTIVITY_FORMAT,
    format_version: CADECON_ACTIVITY_FORMAT_VERSION,
  };
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  const zip = new ZipStreamWriter(sink);
  await zip.addFile('activity.npy', npyBytes(input.activity, [n, t]));
  await zip.addFile('cell_ids.npy', npyBytes(input.cellIds, [n]));
  await zip.addFile('alpha.npy', npyBytes(input.alpha, [n]));
  await zip.addFile('baseline.npy', npyBytes(input.baseline, [n]));
  await zip.addFile('pve.npy', npyBytes(input.pve, [n]));
  if (input.spikeSize) await zip.addFile('spike_size.npy', npyBytes(input.spikeSize, [n]));
  await zip.addFile('sampling_rate_hz.npy', npyBytes(Float32Array.of(input.samplingRateHz), [1]));
  await zip.addFile('frame_times_s.npy', npyBytes(input.frameTimes, [t]));
  await zip.addFile('meta_json.npy', npyBytes(metaBytes, [metaBytes.length]));
  await zip.finish();
}

async function readNpy(zip: ZipArchive, name: string) {
  if (!zip.has(`${name}.npy`)) throw new Error(`This CaDecon activity file has no ${name}.`);
  return parseNpy((await zip.read(`${name}.npy`)).slice().buffer);
}

/**
 * Open a CaDecon activity file. Throws with a readable message when it is not one of format
 * version 1, or its arrays disagree in shape.
 */
export async function openCadeconActivity(src: ZipSource): Promise<CadeconActivity> {
  let zip: ZipArchive;
  try {
    zip = await ZipArchive.open(src);
  } catch {
    throw new Error('This is not a CaDecon activity file (not an .npz file).');
  }
  if (!zip.has('meta_json.npy'))
    throw new Error('This is not a CaDecon activity file (no meta_json).');
  const raw = (await readNpy(zip, 'meta_json')).data;
  const meta: unknown = JSON.parse(
    new TextDecoder().decode(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)),
  );
  if (!isObj(meta) || meta.format !== CADECON_ACTIVITY_FORMAT)
    throw new Error('This is not a CaDecon activity file (meta_json names another format).');
  if (meta.format_version !== CADECON_ACTIVITY_FORMAT_VERSION)
    throw new Error(
      `This CaDecon activity file is format version ${String(meta.format_version)}; this build reads version ${CADECON_ACTIVITY_FORMAT_VERSION} only. Run CaDecon again to write it anew.`,
    );
  const act = await readNpy(zip, 'activity');
  if (act.shape.length !== 2) throw new Error('activity is not a 2-D array.');
  const [cells, frames] = act.shape;
  const f32 = async (name: string, len: number) => {
    const a = Float32Array.from((await readNpy(zip, name)).data);
    if (a.length !== len) throw new Error(`${name} has ${a.length} values, not ${len}.`);
    return a;
  };
  const cellIds = Uint32Array.from((await readNpy(zip, 'cell_ids')).data);
  if (cellIds.length !== cells)
    throw new Error(`cell_ids has ${cellIds.length} values for ${cells} cells.`);
  const frameTimes = Float64Array.from((await readNpy(zip, 'frame_times_s')).data);
  if (frameTimes.length !== frames)
    throw new Error(`frame_times_s has ${frameTimes.length} values for ${frames} frames.`);
  const reasons = Array.isArray(meta.skipped_reason) ? meta.skipped_reason : [];
  return {
    formatVersion: CADECON_ACTIVITY_FORMAT_VERSION,
    meta,
    cells,
    frames,
    activity: Float32Array.from(act.data),
    cellIds,
    alpha: await f32('alpha', cells),
    baseline: await f32('baseline', cells),
    pve: await f32('pve', cells),
    spikeSize: zip.has('spike_size.npy') ? await f32('spike_size', cells) : null,
    samplingRateHz: Number((await readNpy(zip, 'sampling_rate_hz')).data[0]),
    frameTimes,
    skippedReason: Array.from({ length: cells }, (_, i) =>
      typeof reasons[i] === 'string' ? (reasons[i] as string) : null,
    ),
    run: isObj(meta.run) ? meta.run : null,
  };
}
