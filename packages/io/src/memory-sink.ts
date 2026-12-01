import type { ByteSink } from './zip-stream.ts';

/** A `ByteSink` that keeps every chunk in memory; `toArrayBuffer` joins them in write order. */
export function memorySink(): ByteSink & { toArrayBuffer(): ArrayBuffer; readonly size: number } {
  const parts: Uint8Array[] = [];
  let size = 0;
  return {
    write(chunk) {
      parts.push(chunk);
      size += chunk.length;
    },
    get size() {
      return size;
    },
    toArrayBuffer() {
      const out = new Uint8Array(size);
      let at = 0;
      for (const p of parts) {
        out.set(p, at);
        at += p.length;
      }
      return out.buffer;
    },
  };
}
