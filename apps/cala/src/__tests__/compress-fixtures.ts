/** A compress runner on the real WASM compressor and an in-memory store, for the compress tests. */
import {
  factorHeader,
  FactorWindow,
  quantizeTiles,
  tileLayout,
  TileCompressor,
  TraceEngine,
  TraceLibrary,
} from '../lib/cala-wasm.ts';
import { CompressRunner, type CompressRunnerDeps } from '../lib/compress-runner.ts';
import { paramsHandle } from '../lib/params-handle.ts';
import { memoryStore } from '../lib/window-store.ts';
import type { CompressToMain } from '../workers/compress-types.ts';
import { DEFAULT_PARAMS } from './params-fixtures.ts';

/** A runner writing to `store`, with what it posts to the main thread collected in `toMain`. */
export function runner(
  store = memoryStore(),
  toFast?: CompressRunnerDeps['toFast'],
  tap?: CompressRunnerDeps['tap'],
) {
  const toMain: CompressToMain[] = [];
  const r = new CompressRunner({
    ...(toFast ? { toFast } : {}),
    ...(tap ? { tap } : {}),
    store,
    quantize: quantizeTiles,
    layout: tileLayout,
    header: factorHeader,
    create: (quant) => new TileCompressor(quant),
    engine: (bytes) => {
      const lib = TraceLibrary.fromBytes(bytes);
      const engine = new TraceEngine(lib, paramsHandle(DEFAULT_PARAMS));
      const ids = lib.ids();
      lib.free();
      return {
        ids: () => ids,
        processFrames: (frames, count) => engine.processFrames(frames, count),
        free: () => engine.free(),
      };
    },
    factors: (bytes) => FactorWindow.fromBytes(bytes),
    toMain: { postMessage: (m) => toMain.push(m) },
    yieldNow: () => Promise.resolve(),
  });
  return { r, store, toMain };
}
