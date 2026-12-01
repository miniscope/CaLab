/**
 * The CaBaNA worker: the WASM calls of preprocessing and the position checks in their own thread,
 * so a recording of any length never blocks the page. Requests are answered in arrival order.
 */
import { handle, initCabanaWasm } from '../lib/cabana-core.ts';
import { errMsg } from '@calab/core';
import type { CabanaMessage, CabanaReply } from './cabana-types.ts';

const scope = globalThis as unknown as {
  postMessage(msg: CabanaReply, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<CabanaMessage>) => void) | null;
};

let queue: Promise<void> = Promise.resolve();

scope.onmessage = (e) => {
  const m = e.data;
  queue = queue
    .then(() => initCabanaWasm())
    .then(() => {
      const result = handle(m, (progress) => scope.postMessage({ id: m.id, progress }));
      scope.postMessage({ id: m.id, ok: true, result }, transferablesOf(result));
    })
    .catch((err: unknown) => {
      scope.postMessage({ id: m.id, ok: false, error: errMsg(err) });
    });
};

/** The typed-array buffers of a result, so they move instead of being copied. */
function transferablesOf(result: unknown): Transferable[] {
  if (ArrayBuffer.isView(result)) return [result.buffer as ArrayBuffer];
  if (typeof result !== 'object' || result === null) return [];
  return Object.values(result).flatMap((v) =>
    ArrayBuffer.isView(v) ? [v.buffer as ArrayBuffer] : [],
  );
}
