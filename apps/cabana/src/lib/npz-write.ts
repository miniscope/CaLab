/** Writing a set of named arrays as the uncompressed `.npz` `np.savez` makes (shared by every analysis' results file). */
import { writeNpy, zipFiles } from '@calab/io';

/** One array of a results file. */
export type NpzArray = {
  data: Float64Array | Uint32Array | Uint8Array | Int32Array;
  shape: number[];
};

/** `arrays` as an uncompressed zip of `.npy` files, one per name. */
export function arraysNpz(arrays: Record<string, NpzArray>): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const [name, { data, shape }] of Object.entries(arrays))
    files[`${name}.npy`] = new Uint8Array(writeNpy(data, shape));
  return new Uint8Array(zipFiles(files, { level: 0 }));
}

/** A number as a CSV cell: empty when not finite. */
export const csvNum = (v: number): string => (Number.isFinite(v) ? String(v) : '');
