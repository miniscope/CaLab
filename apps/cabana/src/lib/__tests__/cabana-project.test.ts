import { describe, expect, it } from 'vitest';
import { MemoryDir, emptyProject, fileText, type ProjectFolder } from '@calab/project';
import { cabanaProject, findFolderSessions } from '../cabana-project.ts';
import { resolveSessions } from '../resolve-inputs.ts';
import { setupStatus } from '../readiness.ts';
import { exampleAnimalFiles } from '../examples/example-project.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const NOW = new Date('2026-12-07T00:00:00.000Z');

/** Two CaBaNA session folders, one with footprints; an optional saved calab-project/. */
function folder(extra: Record<string, string> = {}): ProjectFolder {
  const session = (dir: string, footprints: boolean): [string, string][] => [
    [
      `${dir}/config.yaml`,
      'neural: {file: neural_deconvolved.npy, timestamps: neural_timestamps.csv}\nbehavior: {timestamps: behavior_timestamps.csv, position: {file: position.csv}}\narena: {size: [40, 40]}\n',
    ],
    [`${dir}/neural_deconvolved.npy`, ''],
    [`${dir}/neural_timestamps.csv`, ''],
    [`${dir}/behavior_timestamps.csv`, ''],
    [`${dir}/position.csv`, ''],
    ...(footprints ? ([[`${dir}/footprints.npy`, '']] as [string, string][]) : []),
  ];
  const files = [...session('day1', true), ...session('day2', false), ...Object.entries(extra)];
  return {
    rootName: 'mouse',
    handle: MemoryDir.fromFiles(
      'mouse',
      files.map(([p, s]) => [p, new Uint8Array(enc(s))]),
    ),
    entries: [],
  };
}

describe('a CaBaNA folder as a project', () => {
  it('lists each session folder, with its inputs from the CaBaNA files', async () => {
    const f = folder();
    const found = await findFolderSessions(f);
    const p = await cabanaProject(f, found, NOW);
    expect(p.project.project.name).toBe('mouse');
    expect(p.project.sessions.map((s) => s.id)).toEqual(['day1', 'day2']);
    expect(p.index.runs).toEqual([]);
    const [day1, day2] = resolveSessions(p.project, p.index, {
      cabana: new Map(found.map((s) => [s.id, s])),
    });
    expect(day1).toMatchObject({
      ready: true,
      activity: { status: 'ok', source: 'cabana' },
      footprints: { status: 'ok', file: 'day1/footprints.npy' },
      behavior: { status: 'ok', files: ['day1/behavior_timestamps.csv', 'day1/position.csv'] },
    });
    expect(day2.footprints.status).toBe('missing');
    expect(day2.ready).toBe(true);
    expect(setupStatus(day2)).toBe('Complete');
  });

  it('keeps the id and defaults of a saved calab-project/, with sessions from the CaBaNA files', async () => {
    const saved = {
      ...emptyProject('mouse', NOW, 'p-0123abcd'),
      sessions: [{ id: 'gone', start: null, label: null, streams: [], files: [] }],
    };
    const f = folder({ 'calab-project/calab-project.json': fileText('project', saved) });
    const p = await cabanaProject(f, await findFolderSessions(f), NOW);
    expect(p.project.project.id).toBe('p-0123abcd');
    expect(p.project.sessions.map((s) => s.id)).toEqual(['day1', 'day2']);
  });

  it('finds no CaBaNA session in a cala animal folder', async () => {
    const handle = MemoryDir.fromFiles('mouse1', await exampleAnimalFiles());
    expect(await findFolderSessions({ rootName: 'mouse1', handle, entries: [] })).toEqual([]);
  });
});
