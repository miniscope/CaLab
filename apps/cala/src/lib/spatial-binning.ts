/**
 * Spatial binning (`input.spatial_binning`): every reader of the recording that feeds the engine
 * (the pipeline's front stage, look-back, the factors inspector's Raw view) reads through
 * `binnedReader`, so every stage sees the same binned frames. The arithmetic is the engine's
 * (`crates/cala/src/preprocess/binning.rs`): each K × K block's mean as a `Float32Array` sample,
 * not rounded back to the recording's integer type; a partial last row or column is dropped.
 */
import { binFrames, binFrames16 } from './cala-wasm.ts';
import type { FramePixels } from './frame-source.ts';
import { binnedSize } from './run-params.ts';

/** What `binnedReader` reads from: a frame source's dimensions and its reads. */
interface RawReader {
  readonly info: { width: number; height: number; bitDepth: number };
  readFrames(start: number, count: number, out?: FramePixels): Promise<FramePixels>;
}

/**
 * `reader` with its frames binned `k` × `k`: frames come back as `Float32Array` block means,
 * `info.width` and `info.height` are the binned size (`info.recordedWidth` and
 * `info.recordedHeight` the recording's) and `info.spatialBinning` is `k`; every other `info` field
 * (copied: a reader's `info` is fixed once it is open) and method passes through. `k = 1` returns
 * `reader` itself.
 */
export function binnedReader<R extends RawReader>(reader: R, k: number): R {
  if (k === 1) return reader;
  const { width, height } = reader.info;
  const [bw, bh] = binnedSize(width, height, k);
  if (bw < 1 || bh < 1)
    throw new RangeError(`A ${width} × ${height} frame cannot be binned ${k} × ${k}.`);
  // A plain copy (structured-cloneable); the readers' `info` never changes after opening.
  const info = {
    ...reader.info,
    width: bw,
    height: bh,
    recordedWidth: width,
    recordedHeight: height,
    spatialBinning: k,
  };
  let scratch: FramePixels | null = null;
  const readFrames = async (
    start: number,
    count: number,
    out?: FramePixels,
  ): Promise<FramePixels> => {
    const sixteen = reader.info.bitDepth === 16;
    const total = width * height * count;
    if (!scratch || scratch.length !== total || scratch instanceof Uint16Array !== sixteen)
      scratch = sixteen ? new Uint16Array(total) : new Uint8Array(total);
    const raw = await reader.readFrames(start, count, scratch);
    const binned = sixteen
      ? binFrames16(raw as Uint16Array, width, height, k)
      : binFrames(raw as Uint8Array, width, height, k);
    if (!out) return binned;
    if (out.length !== binned.length || !(out instanceof Float32Array))
      throw new TypeError(`out must be a Float32Array of ${binned.length} elements.`);
    out.set(binned);
    return out;
  };
  return new Proxy(reader, {
    get(target, key, receiver) {
      if (key === 'info') return info;
      if (key === 'readFrames') return readFrames;
      const v = Reflect.get(target, key, receiver) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}
