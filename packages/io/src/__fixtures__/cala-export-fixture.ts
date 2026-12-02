/**
 * A minimal valid cala export (format version 10) for tests: every array `openCalaExport` reads,
 * the trace matrices in Fortran order as cala writes them. Used by the io tests, CaDecon's tests
 * and the e2e (which loads it in Node, so this file imports modules directly, not the barrel).
 */
import { writeNpy, writeNpyHeader, type NpyWritable } from '../npy-writer.ts';
import { ZipStreamWriter } from '../zip-stream.ts';
import { memorySink } from '../memory-sink.ts';
import type { ZipSource } from '../zip-reader.ts';

/** What the fixture export holds. Matrices are cell after cell (`ids.length * frames` values). */
export interface CalaExportFixture {
  ids: number[];
  frames: number;
  /** Frames per second, Hz (0: unknown). */
  fps: number;
  traces: Float32Array;
  /** `traces_signed`, when the export has it. */
  signed?: Float32Array;
  /** `meta_json.run`. */
  run?: Record<string, unknown> | null;
  /** `meta_json.format_version` (default 10). */
  formatVersion?: number;
  recording?: string;
  /** `qc_pass` per cell (1 pass, 0 fail, -1 not measured); default: every cell passes. */
  qcPass?: number[];
  /** Per-frame times, seconds (read from the recording's time stamps); absent: frame / fps. */
  frameTimes?: Float64Array;
  /** Footprint centres, `(row, column)` per cell, px (default: the middle of the 8 x 8 field). */
  centroidsYx?: Float32Array;
  /** Field of view `(height, width)`, px (default 8 x 8). */
  fov?: [number, number];
  /** Footprints, CSR over `row * width + column` (default: none). */
  footprints?: { starts: Uint32Array; pixels: Uint32Array; values: Float32Array };
}

/** Cell-major traces of `cells` x `frames`: cell `c` at frame `f` is `c + f / 1000`. */
export function rampTraces(cells: number, frames: number): Float32Array {
  const out = new Float32Array(cells * frames);
  for (let c = 0; c < cells; c++)
    for (let f = 0; f < frames; f++) out[c * frames + f] = c + f / 1000;
  return out;
}

const npy = (data: NpyWritable, shape: number[]) => new Uint8Array(writeNpy(data, shape));

/** A cells x frames matrix as a Fortran-order `.npy` (frame after frame on disk). */
function fortranNpy(cellMajor: Float32Array, cells: number, frames: number): Uint8Array {
  const head = writeNpyHeader('<f4', [cells, frames], true);
  const body = new Float32Array(cells * frames);
  for (let c = 0; c < cells; c++)
    for (let f = 0; f < frames; f++) body[f * cells + c] = cellMajor[c * frames + f];
  const out = new Uint8Array(head.length + body.byteLength);
  out.set(head);
  out.set(new Uint8Array(body.buffer), head.length);
  return out;
}

/** The bytes of a cala export `.npz` holding `fx`. */
export async function buildCalaExport(fx: CalaExportFixture): Promise<Uint8Array<ArrayBuffer>> {
  const n = fx.ids.length;
  const t = fx.frames;
  const meta = {
    format: 'cala-export',
    format_version: fx.formatVersion ?? 10,
    recording: fx.recording ?? 'fixture',
    frames: t,
    frame_times: { source: fx.frameTimes ? 'timestamps' : fx.fps > 0 ? 'rate' : 'none' },
    um_per_pixel_source: 'assumed:miniscope-v4',
    run: fx.run ?? null,
  };
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  const times = new Float64Array(t);
  for (let f = 0; f < t; f++) times[f] = fx.frameTimes?.[f] ?? (fx.fps > 0 ? f / fx.fps : NaN);
  const sink = memorySink();
  const zip = new ZipStreamWriter(sink);
  const add = (name: string, bytes: Uint8Array) => zip.addFile(`${name}.npy`, bytes);
  await add('meta_json', npy(metaBytes, [metaBytes.length]));
  await add('cell_ids', npy(Uint32Array.from(fx.ids), [n]));
  await add('fov_shape', npy(Int32Array.from(fx.fov ?? [8, 8]), [2]));
  await add('sampling_rate_hz', npy(Float32Array.of(fx.fps), [1]));
  await add('frame_times_s', npy(times, [t]));
  await add('um_per_pixel', npy(Float32Array.of(2.5), [1]));
  await add('centroids_yx', npy(fx.centroidsYx ?? new Float32Array(2 * n).fill(4), [n, 2]));
  await add('radii_px', npy(new Float32Array(n).fill(2), [n]));
  const fp = fx.footprints ?? {
    starts: new Uint32Array(n + 1),
    pixels: new Uint32Array(0),
    values: new Float32Array(0),
  };
  await add('footprint_starts', npy(fp.starts, [n + 1]));
  await add('footprint_pixels', npy(fp.pixels, [fp.pixels.length]));
  await add('footprint_values', npy(fp.values, [fp.values.length]));
  await add('first_seen_frame', npy(new Int32Array(n), [n]));
  await add('qc_peak_snr', npy(new Float32Array(n).fill(10), [n]));
  await add('qc_pass', npy(fx.qcPass ? Int8Array.from(fx.qcPass) : new Int8Array(n).fill(1), [n]));
  await add('qc_flags', npy(new Uint32Array(n), [n]));
  await add('traces', fortranNpy(fx.traces, n, t));
  if (fx.signed) await add('traces_signed', fortranNpy(fx.signed, n, t));
  await zip.finish();
  return new Uint8Array(sink.toArrayBuffer());
}

/** A `ZipSource` over bytes in memory (no Blob needed). */
export function bytesSource(bytes: Uint8Array): ZipSource {
  return {
    size: bytes.length,
    slice: (start, end) => ({
      arrayBuffer: async () => bytes.slice(start, end).buffer,
    }),
  };
}
