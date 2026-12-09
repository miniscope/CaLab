import { describe, expect, it } from 'vitest';
import {
  filesFromInput,
  fitKinds,
  kindsWithin,
  safeShareName,
  stageFiles,
  stagedKinds,
  stagedProblems,
  type IncomingFile,
} from '../lib/staged.ts';
import { GiB, LIMITS } from './mock-community.ts';

const file = (name: string, bytes = 10, lastModified = 1): File => {
  const f = new File([new Uint8Array(Math.min(bytes, 16))], name, { lastModified });
  Object.defineProperty(f, 'size', { value: bytes });
  return f;
};
const inc = (path: string, bytes = 10): IncomingFile => ({
  file: file(path.split('/').pop()!, bytes),
  path,
});

describe('stageFiles', () => {
  it('guesses each kind from the name', () => {
    const { staged } = stageFiles(
      [],
      [
        inc('rec/0.avi'),
        inc('rec/timeStamps.csv'),
        inc('rec/metaData.json'),
        inc('mouse1DLC_resnet50.h5'),
        inc('traces.npz'),
        inc('results.zip'),
        inc('protocol.pdf'),
        inc('setup.exe'),
      ],
    );
    expect(staged.map((s) => [s.name, s.kind])).toEqual([
      ['0.avi', 'raw-imaging'],
      ['timeStamps.csv', 'raw-imaging'],
      ['metaData.json', 'raw-imaging'],
      ['mouse1DLC_resnet50.h5', 'behavior'],
      ['traces.npz', 'traces'],
      ['results.zip', 'results'],
      ['protocol.pdf', 'other'],
      ['setup.exe', null],
    ]);
  });

  it('names a second file of the same name after its folder, then numbers it', () => {
    const { staged } = stageFiles(
      [],
      [
        inc('My_V4_Miniscope/timeStamps.csv'),
        inc('BehavCam_0/timeStamps.csv'),
        inc('BehavCam_0/timeStamps.csv', 99),
      ],
    );
    expect(staged.map((s) => s.name)).toEqual([
      'timeStamps.csv',
      'BehavCam_0_timeStamps.csv',
      'timeStamps-2.csv',
    ]);
  });

  it('leaves out hidden files, OS clutter and the same file added twice', () => {
    const first = stageFiles([], [inc('a/0.avi'), inc('a/.DS_Store'), inc('a/Thumbs.db')]);
    expect(first.staged.map((s) => s.name)).toEqual(['0.avi']);
    expect(first.skipped).toEqual(['a/.DS_Store', 'a/Thumbs.db']);
    const again = stageFiles(first.staged, [{ file: first.staged[0].file, path: 'a/0.avi' }]);
    expect(again.staged).toHaveLength(1);
  });

  it('makes names the server accepts', () => {
    expect(safeShareName('rec (1)ä.avi')).toBe('rec _1__.avi');
    expect(safeShareName('..hidden.csv')).toBe('hidden.csv');
    const long = safeShareName(`${'x'.repeat(300)}.calaraw.gz`);
    expect(long).toHaveLength(200);
    expect(long.endsWith('.calaraw.gz')).toBe(true);
  });

  it('reads folder paths from an input', () => {
    const f = file('0.avi');
    Object.defineProperty(f, 'webkitRelativePath', { value: 'rec/0.avi' });
    expect(filesFromInput([f] as unknown as FileList)).toEqual([{ file: f, path: 'rec/0.avi' }]);
  });
});

describe('stagedProblems', () => {
  const space = (used: number) => ({
    limits: LIMITS,
    space: { limit: 500 * GiB, used },
    spaceName: 'your personal space',
  });

  it('accepts a good share and lists its kinds', () => {
    const { staged } = stageFiles([], [inc('0.avi', GiB), inc('pose_DLC.csv')]);
    expect(stagedProblems(staged, space(0))).toEqual([]);
    expect(stagedKinds(staged)).toEqual(['raw-imaging', 'behavior']);
  });

  it('names files no kind accepts, or accepted as another kind', () => {
    const { staged } = stageFiles([], [inc('setup.exe'), inc('0.avi')]);
    staged[1] = { ...staged[1], kind: 'traces' };
    expect(stagedProblems(staged, null)).toEqual([
      'setup.exe: not an accepted file type',
      '0.avi: not accepted as Traces',
    ]);
  });

  it('refuses empty shares', () => {
    const { staged } = stageFiles([], [inc('0.avi', 0)]);
    expect(stagedProblems(staged, null)).toEqual(['the share is empty: every file has 0 bytes']);
  });

  it('checks the share, space, global and open-share limits', () => {
    const { staged } = stageFiles([], [inc('big.tif', 600 * GiB)]);
    const p = stagedProblems(staged, {
      ...space(450 * GiB),
      limits: { ...LIMITS, open_used: 3, global_free: 100 * GiB },
    });
    expect(p).toHaveLength(4);
    expect(p[0]).toContain('one share may hold at most 500.0 GB');
    expect(p[1]).toContain('Not enough room in your personal space: 50.0 GB free');
    expect(p[2]).toBe('CaLab storage is nearly full; please contact the CaLab team.');
    expect(p[3]).toContain('3 shares uploading or awaiting review');
  });
});

describe('fitKinds', () => {
  const files = () =>
    stageFiles([], [inc('0.avi'), inc('pose_DLC.csv'), inc('traces.npz'), inc('notes.pdf')]).staged;

  it('keeps the guessed or picked kind when its section is checked', () => {
    const all = ['raw-imaging', 'behavior', 'traces', 'results', 'other'] as const;
    const staged = files();
    expect(fitKinds(staged, all)).toEqual(staged);
    const picked = staged.map((s) =>
      s.name === 'pose_DLC.csv' ? { ...s, kind: 'traces' as const } : s,
    );
    expect(fitKinds(picked, all)[1].kind).toBe('traces');
  });

  it('moves a file to an allowed kind, or to none with the section it needs', () => {
    const fitted = fitKinds(files(), ['behavior', 'other']);
    expect(fitted.map((s) => s.kind)).toEqual(['behavior', 'behavior', null, 'other']);
    expect(stagedProblems(fitted, null)).toEqual([
      'traces.npz: fits only Traces or Results; check that section above or remove the file',
    ]);
    expect(kindsWithin('0.avi', ['behavior', 'other'])).toEqual(['behavior']);
    expect(kindsWithin('pose_DLC.csv', ['traces', 'results', 'other'])).toEqual([
      'traces',
      'results',
    ]);
  });
});
