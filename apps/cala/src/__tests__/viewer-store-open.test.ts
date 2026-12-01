import { createRoot } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { createViewerStore } from '../lib/viewer-store.ts';

const INFO = { frameCount: 5, width: 4, height: 4, files: [] };

/** A failed open never leaves the previous recording's facts in place. */
describe('viewer store: a failed open', () => {
  it('after an open recording, drops its info and label and says why', async () => {
    let fail = false;
    const client = {
      dispose: () => {},
      open: async () => {
        if (fail) throw new Error('session 2: the folder cannot be read');
        return INFO;
      },
      readFrame: async () => new Uint8Array(16),
    };
    await createRoot(async (dispose) => {
      const store = createViewerStore(client as never);
      await store.openFiles([], 'Session 1 of 2');
      expect(store.info()).toEqual(INFO);
      fail = true;
      await store.openFiles([], 'Session 2 of 2');
      expect(store.info()).toBeNull();
      expect(store.label()).toBe('');
      expect(store.frame()).toBeNull();
      expect(store.error()).toBe('session 2: the folder cannot be read');
      dispose();
    });
  });
});
