/**
 * The QC record in a project folder: a saved record sets the session's review marks when the
 * session opens, and a click on a box writes the record back.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeNpy } from '@calab/io';
import { MemoryDir, PROJECT_DIR } from '@calab/project';

vi.mock('../nav-store.ts', () => ({ goTo: () => {} }));
vi.mock('../tutorial-actions.ts', () => ({ notifyIfWaiting: () => {} }));
vi.mock('../cabana-client.ts', () => ({ cabanaClient: () => ({}) }));

const store = await import('../project-store.ts');
const marks = await import('../review-marks.ts');
await import('../qc-record-store.ts');

const enc = (s: string) => new TextEncoder().encode(s);
const FILES: Record<string, Uint8Array> = {
  'config.yaml': enc('neural: {file: neural.npy, orientation: frames_x_cells}\n'),
  'neural.npy': new Uint8Array(writeNpy(new Float32Array(12), [4, 3])),
  [`${PROJECT_DIR}/qc/_root.json`]: enc('{"reviewed": ["position", "timing"]}'),
};

const RECORD = `${PROJECT_DIR}/qc/_root.json`;

afterEach(() => {
  vi.unstubAllGlobals();
  store.closeProject();
});

describe('the QC record', () => {
  it('sets the marks when the session opens and is written when a box is marked', async () => {
    const dir = MemoryDir.fromFiles(
      'mouse9',
      Object.entries(FILES).map(([p, b]) => [p, new Uint8Array(b)]),
    );
    vi.stubGlobal('window', { showDirectoryPicker: async () => dir });
    await store.pickProjectFolder();
    const [id] = store.folderSessions().keys();
    store.selectSession(id);
    await vi.waitFor(() => expect(marks.reviewed('mouse9', id)).toEqual(['arena']));

    marks.markReviewed('mouse9', id, 'neural');
    await vi.waitFor(() => {
      const saved = JSON.parse(new TextDecoder().decode(dir.allFiles().get(RECORD)));
      expect(saved.reviewed).toEqual(['timing', 'cells', 'decon', 'position']);
    });
  });
});
