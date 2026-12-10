/**
 * A run saved after its source files changed keeps the hashes from when it read them: open a
 * CaBaNA folder, take the run's inputs, edit and reload a source, then save the earlier run and
 * read its run file back from the folder.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex, writeNpy } from '@calab/io';
import { MemoryDir, PROJECT_DIR, RUN_FILE, readRunFile, runFolder } from '@calab/project';

vi.mock('../nav-store.ts', () => ({ goTo: () => {} }));
vi.mock('../tutorial-actions.ts', () => ({ notifyIfWaiting: () => {} }));
// No worker in Node: behavior preparation never finishes, which this test does not need.
vi.mock('../cabana-client.ts', () => ({ cabanaClient: () => ({}) }));

const store = await import('../project-store.ts');
const { saveCabanaRun } = await import('../project-write.ts');

const enc = (s: string) => new TextEncoder().encode(s);
const stamps = (ms: number[]) =>
  `Frame Number,Time Stamp (ms),Buffer Index\n${ms.map((t, i) => `${i},${t},0`).join('\n')}\n`;

const POSITION = 'frame,x,y\n0,1,2\n1,2,3\n2,3,4\n3,5,6\n';
const FILES: Record<string, Uint8Array> = {
  'config.yaml': enc(`name: tiny
neural: {file: neural.npy, timestamps: neural_timestamps.csv, orientation: frames_x_cells}
behavior:
  timestamps: behavior_timestamps.csv
  position: {file: position.csv, units: cm}
`),
  'neural.npy': new Uint8Array(writeNpy(new Float32Array(12), [4, 3])),
  'neural_timestamps.csv': enc(stamps([0, 33, 66, 100])),
  'behavior_timestamps.csv': enc(stamps([0, 33, 66, 100])),
  'position.csv': enc(POSITION),
};

/** Open `dir` through the picker, select its one session, and wait until its inputs are read. */
async function openAndRead(dir: MemoryDir): Promise<string> {
  vi.stubGlobal('window', { showDirectoryPicker: async () => dir });
  store.closeProject();
  await store.pickProjectFolder();
  const [id] = store.folderSessions().keys();
  store.selectSession(id);
  await vi.waitFor(() => expect(store.load().state).toBe('ready'));
  return id;
}

afterEach(() => {
  vi.unstubAllGlobals();
  store.closeProject();
});

describe('a saved run', () => {
  it('records the source hashes from when it ran, not from when it was saved', async () => {
    const dir = MemoryDir.fromFiles(
      'tiny',
      Object.entries(FILES).map(([p, b]) => [p, new Uint8Array(b)]),
    );
    const id = await openAndRead(dir);
    // What a run takes as its inputs (place-store, auroc-store and peth-store do the same).
    const files = [...(store.sourceFiles().get(id) ?? [])];
    const hashAt = (list: readonly { path?: string; sha256?: string | null }[], path: string) =>
      list.find((f) => f.path === path)?.sha256;
    const ranWith = hashAt(files, 'position.csv');
    expect(ranWith).toBe(await sha256Hex(enc(POSITION).buffer));
    expect(files.map((f) => f.path)).toContain('config.yaml');

    // Edit a source file and reload the folder: the session now reads the new bytes.
    const edited = POSITION.replace('3,5,6', '3,7,8');
    const w = await (await dir.getFileHandle('position.csv')).createWritable();
    await w.write(edited);
    await w.close();
    await openAndRead(dir);
    const now = hashAt(store.sourceFiles().get(id) ?? [], 'position.csv');
    expect(now).toBe(await sha256Hex(enc(edited).buffer));

    const view = {
      session: id,
      params: {},
      started: '2026-12-10T00:00:00.000Z',
      record: { core_version: 'test' },
    };
    const { run, inFolder } = await saveCabanaRun(
      view,
      [],
      files,
      { kind: 'cabana-results', file: 'results.npz' },
      new Uint8Array(),
    );
    expect(inFolder).toBe(true);

    const written = dir.allFiles().get(`${PROJECT_DIR}/${runFolder(run.run.id)}/${RUN_FILE}`);
    const read = readRunFile(new TextDecoder().decode(written));
    if (!read.ok) throw new Error(read.error);
    const saved = read.value.inputs;
    expect(hashAt(saved, 'position.csv')).toBe(ranWith);
    expect(hashAt(saved, 'position.csv')).not.toBe(now);
    expect(saved.map((f) => f.path)).toContain('config.yaml');
  });
});
