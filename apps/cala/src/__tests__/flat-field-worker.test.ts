import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FlatFieldEvent } from '../lib/flat-field.ts';

vi.mock('../lib/cala-wasm.ts', () => ({
  initCalaWasm: () => Promise.reject(new Error('WASM failed to load.')),
}));

/** The flat-field worker module, loaded on a fake worker scope; its port is the test's. */
async function loadWorker() {
  const posted: FlatFieldEvent[] = [];
  const scope = globalThis as unknown as {
    postMessage: (m: FlatFieldEvent) => void;
    onmessage: ((e: { data: unknown }) => void) | null;
  };
  vi.stubGlobal('postMessage', (m: FlatFieldEvent) => posted.push(m));
  await import('../workers/flat-field-worker.ts');
  const port = {
    postMessage: vi.fn(),
    close: vi.fn(),
    onmessage: null as ((e: { data: unknown }) => void) | null,
  };
  scope.onmessage?.({ data: { type: 'flat-link', port } });
  return { posted, port };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('flat-field worker', () => {
  it("a failed module init is the run's estimator error, not swallowed", async () => {
    const { posted, port } = await loadWorker();
    port.onmessage?.({
      data: {
        type: 'start',
        session: 7,
        width: 2,
        height: 2,
        fovMask: new Uint8Array(4),
        params: '{}',
        sixteen: false,
      },
    });
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ type: 'error', session: 7, message: 'WASM failed to load.' });
  });
});
