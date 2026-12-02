/**
 * A minimal valid cala export for tests (`buildCalaExport`, re-exported) and helpers around it.
 * Used by the io tests, CaDecon's tests and the e2e (which loads it in Node, so this file imports
 * modules directly, not the barrel).
 */
import type { ZipSource } from '../zip-reader.ts';
export {
  buildCalaExport,
  type CalaExportContents as CalaExportFixture,
} from '../cala-export-build.ts';

/** Cell-major traces of `cells` x `frames`: cell `c` at frame `f` is `c + f / 1000`. */
export function rampTraces(cells: number, frames: number): Float32Array {
  const out = new Float32Array(cells * frames);
  for (let c = 0; c < cells; c++)
    for (let f = 0; f < frames; f++) out[c * frames + f] = c + f / 1000;
  return out;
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
