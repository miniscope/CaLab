// SHA-256 of a file of any size, for the `sha256` of a share's files
// (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md): solaris
// re-checks it after backup. WebCrypto cannot hash incrementally, so this
// streams the file through @noble/hashes one slice at a time and never holds
// more than one slice in memory.

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/** Bytes read per step. */
export const SHA256_SLICE_BYTES = 8 * 1024 * 1024;

export interface Sha256FileOptions {
  /** Bytes hashed so far and the file size, after each slice. */
  onProgress?: (doneBytes: number, totalBytes: number) => void;
  /** Stops between slices with the signal's reason. */
  signal?: AbortSignal;
  /** Slice size (default SHA256_SLICE_BYTES); for tests. */
  sliceBytes?: number;
}

/** Lowercase hex SHA-256 of `blob`. */
export async function sha256File(blob: Blob, opts: Sha256FileOptions = {}): Promise<string> {
  const step = Math.max(1, Math.floor(opts.sliceBytes ?? SHA256_SLICE_BYTES));
  const total = blob.size;
  const hash = sha256.create();
  opts.onProgress?.(0, total);
  for (let offset = 0; offset < total; offset += step) {
    opts.signal?.throwIfAborted();
    const end = Math.min(offset + step, total);
    hash.update(new Uint8Array(await blob.slice(offset, end).arrayBuffer()));
    opts.onProgress?.(end, total);
  }
  opts.signal?.throwIfAborted();
  return bytesToHex(hash.digest());
}
