import { describe, expect, it } from 'vitest';
import { fileText } from '../files.ts';
import {
  dataFile,
  listDataFiles,
  openProject,
  projectDirOf,
  projectFile,
} from '../open-project.ts';
import type { ProjectFolder } from '../open-project.ts';
import { calaRun, T0, threeSessionProject } from './fixtures.ts';
import { MemDir } from './mem-dir.ts';

const SESSION = '2026_11_10/09_00_00';
const STREAM = `${SESSION}/My_V4_Miniscope`;

/** The animal folder `mouse1` in memory, written the way cala writes it. */
async function animalDir(): Promise<MemDir> {
  const root = new MemDir('mouse1');
  await root.put('calab-project/calab-project.json', fileText('project', threeSessionProject()));
  const run = calaRun('cala-1', [STREAM], '2026-11-10T10:00:00.000Z');
  await root.put('calab-project/runs/cala-1/calab-run.json', fileText('run', run));
  await root.put(`${SESSION}/BehavCam_0/position.csv`, 'x,y\n1,2\n');
  await root.put(`${SESSION}/BehavCam_0/timeStamps.csv`, 'ms\n0\n');
  await root.put(`${SESSION}/BehavCam_0/0.avi`, 'video');
  return root;
}

/** The same folder as the entries of a folder picked through a file input. */
async function pickedFolder(): Promise<ProjectFolder> {
  const dir = await animalDir();
  const entries: { file: File; relPath: string }[] = [];
  const walk = async (d: MemDir, prefix: string): Promise<void> => {
    for (const [name, child] of d.dirs) await walk(child, `${prefix}${name}/`);
    for (const [name, text] of d.files)
      entries.push({ file: new File([text], name), relPath: `${prefix}${name}` });
  };
  await walk(dir, 'mouse1/');
  return { rootName: 'mouse1', handle: null, entries };
}

const handled = async (): Promise<ProjectFolder> => ({
  rootName: 'mouse1',
  handle: await animalDir(),
  entries: [],
});

describe('openProject', () => {
  for (const [how, make] of [
    ['a folder handle', handled],
    ['picked files', pickedFolder],
  ] as const) {
    describe(`through ${how}`, () => {
      it('reads the project and rebuilds the index from the run files', async () => {
        const p = await openProject(await make(), T0);
        expect(p.project.sessions).toHaveLength(3);
        expect(p.index.runs.map((r) => r.id)).toEqual(['cala-1']);
        expect(p.notes).toEqual([]);
      });

      it('reads a file below the project folder and one below the animal folder', async () => {
        const f = await make();
        expect(await (await projectFile(f, 'runs/cala-1/calab-run.json')).text()).toContain(
          'cala-1',
        );
        expect(await (await dataFile(f, `${SESSION}/BehavCam_0/position.csv`)).text()).toBe(
          'x,y\n1,2\n',
        );
        await expect(dataFile(f, 'nope.csv')).rejects.toThrow();
      });

      it('lists the data files under a folder by name, never inside calab-project', async () => {
        const f = await make();
        const csv = (n: string) => n.endsWith('.csv');
        const got = await listDataFiles(f, SESSION, csv);
        expect(got.map((x) => x.path)).toEqual([
          `${SESSION}/BehavCam_0/position.csv`,
          `${SESSION}/BehavCam_0/timeStamps.csv`,
        ]);
        expect((await listDataFiles(f, '.', (n) => n.endsWith('.json'))).length).toBe(0);
        expect(await listDataFiles(f, 'absent', csv)).toEqual([]);
      });
    });
  }

  it('reads a run file that still says it is going as interrupted', async () => {
    const root = await animalDir();
    const going = calaRun('cala-2', [STREAM], '2026-11-10T11:00:00.000Z');
    going.run.status = 'running';
    await root.put('calab-project/runs/cala-2/calab-run.json', fileText('run', going));
    const p = await openProject({ rootName: 'mouse1', handle: root, entries: [] }, T0);
    expect(p.index.runs.find((r) => r.id === 'cala-2')?.status).toBe('stopped');
  });

  it('refuses a folder without a project, and a project that does not read', async () => {
    const none = { rootName: 'mouse1', handle: new MemDir('mouse1'), entries: [] };
    await expect(openProject(none, T0)).rejects.toThrow(/holds no calab-project/);
    expect(await projectDirOf({ rootName: 'x', handle: null, entries: [] })).toBeNull();
    const bad = new MemDir('mouse1');
    await bad.put('calab-project/calab-project.json', '{not json');
    await expect(openProject({ rootName: 'mouse1', handle: bad, entries: [] }, T0)).rejects.toThrow(
      /could not be read/,
    );
    const gone = { rootName: 'mouse1', handle: new MemDir('mouse1'), entries: [] };
    await expect(projectFile(gone, 'a.json')).rejects.toThrow(/folder is gone/);
  });

  it('falls back to the project file streams when the index file does not read', async () => {
    const root = await animalDir();
    await root.put('calab-project/calab-index.json', 'garbage');
    const p = await openProject({ rootName: 'mouse1', handle: root, entries: [] }, T0);
    expect(p.index.streams.map((s) => s.ref)).toContain(STREAM);
  });
});
