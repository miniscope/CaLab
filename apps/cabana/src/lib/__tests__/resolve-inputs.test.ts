import { describe, expect, it } from 'vitest';
import type { ProjectFile, RunFile } from '@calab/project';
import { currentResultFor, rebuildIndex } from '@calab/project';
import { resolveSession, resolveSessions } from '../resolve-inputs.ts';
import { exampleOpened } from './example-folder.ts';
import {
  BEHAV_CAM,
  CADECON_RUN_A,
  CALA_RUN_A,
  CALA_RUN_B,
  CELL_IDS,
  exampleAnimalFiles,
  REF_A,
  SESSION_A,
  SESSION_B,
} from '../examples/example-project.ts';

/** The example's run files with the folder each is in, below the project folder. */
async function runFilesOf(): Promise<{ run: RunFile; folder: string }[]> {
  const files = await exampleAnimalFiles();
  return [...files]
    .filter(([p]) => p.endsWith('calab-run.json'))
    .map(([p, b]) => ({
      run: JSON.parse(new TextDecoder().decode(b)) as RunFile,
      folder: p.replace('calab-project/', '').replace('/calab-run.json', ''),
    }));
}

const NOW = new Date('2026-12-03T00:00:00.000Z');

async function opened() {
  return exampleOpened();
}

describe('input resolution on the example animal', () => {
  it('session A reads CaDecon deconvolved events, its cala footprints and the imported behavior', async () => {
    const o = await opened();
    const r = resolveSession(o.project, o.index, SESSION_A);
    expect(r.activity).toMatchObject({
      status: 'ok',
      source: 'cadecon',
      stream: REF_A,
      calaRun: CALA_RUN_A,
    });
    expect(r.activity.result?.run).toBe(CADECON_RUN_A);
    expect(r.footprints).toMatchObject({ status: 'ok' });
    expect(r.footprints.result?.run).toBe(CALA_RUN_A);
    expect(r.footprints.result?.cells).toBe(CELL_IDS.length);
    expect(r.behavior.status).toBe('ok');
    expect(r.behavior.files.length).toBe(4);
    expect(r.cabana.state).toBe('none');
    expect(r.ready).toBe(true);
  });

  it('session B falls back to cala traces and has behavior to import', async () => {
    const o = await opened();
    const r = resolveSession(o.project, o.index, SESSION_B);
    expect(r.activity).toMatchObject({ status: 'ok', source: 'cala', calaRun: CALA_RUN_B });
    expect(r.activity.notes.join(' ')).toMatch(/No CaDecon deconvolved events/);
    expect(r.behavior).toMatchObject({ status: 'missing' });
    expect(r.ready).toBe(false);
  });

  it('resolves every session in the project order', async () => {
    const o = await opened();
    expect(resolveSessions(o.project, o.index).map((s) => s.session)).toEqual([
      SESSION_A,
      SESSION_B,
    ]);
  });

  it('CaDecon deconvolved events made from a replaced cala result is stale and keeps its own footprints', async () => {
    const o = await opened();
    const runs = await runFilesOf();
    const base = runs.find((r) => r.run.run.id === CALA_RUN_A)!.run;
    const id = '2026-12-03_09-00-00_cala';
    const when = '2026-12-03T09:00:00.000Z';
    const newer: RunFile = {
      ...base,
      run: { ...base.run, id, created: when, updated: when },
      results: base.results.map((x) => ({ ...x, id_space: `cala:${id}`, created: when })),
    };
    const index = rebuildIndex(
      [...runs, { run: newer, folder: `runs/${id}` }],
      o.index.streams,
      NOW,
    );
    const r = resolveSession(o.project, index, SESSION_A);
    expect(r.activity.status).toBe('stale');
    expect(r.activity.source).toBe('cadecon');
    expect(r.footprints.result?.run).toBe(CALA_RUN_A);
    expect(r.activity.notes.join(' ')).toMatch(/newer result/);
    expect(r.ready).toBe(true);
  });

  it('CaDecon deconvolved events whose cala run is not in the project is blocked, not joined by row', async () => {
    const o = await opened();
    const runs = (await runFilesOf()).filter((r) => r.run.run.id !== CALA_RUN_A);
    const index = rebuildIndex(runs, o.index.streams, NOW);
    const r = resolveSession(o.project, index, SESSION_A);
    expect(r.activity.status).toBe('blocked');
    expect(r.footprints.status).toBe('missing');
    expect(r.ready).toBe(false);
  });

  it('a session with two Miniscope streams asks which; a choice resolves it', async () => {
    const o = await opened();
    const project: ProjectFile = {
      ...o.project,
      sessions: o.project.sessions.map((s) =>
        s.id === SESSION_A
          ? {
              ...s,
              streams: [
                ...s.streams,
                { id: 'Second_Miniscope', role: 'miniscope', frames: 10, previous_ids: [] },
              ],
            }
          : s,
      ),
    };
    const asked = resolveSession(project, o.index, SESSION_A);
    expect(asked.ambiguous).toBe(true);
    expect(asked.stream).toBeNull();
    expect(asked.activity.status).toBe('missing');
    const chosen = resolveSession(project, o.index, SESSION_A, {
      streamChoice: new Map([[SESSION_A, REF_A]]),
    });
    expect(chosen.ambiguous).toBe(false);
    expect(chosen.activity.status).toBe('ok');
  });

  it('a session with no Miniscope stream uses an attached file, else reports missing', async () => {
    const o = await opened();
    const project: ProjectFile = {
      ...o.project,
      sessions: o.project.sessions.map((s) =>
        s.id === SESSION_B ? { ...s, streams: s.streams.filter((x) => x.id === BEHAV_CAM) } : s,
      ),
    };
    const none = resolveSession(project, o.index, SESSION_B);
    expect(none.activity.status).toBe('missing');
    const file = { name: 'activity.npy', sha256: 'ab', bytes: 3 };
    const loose = resolveSession(project, o.index, SESSION_B, {
      loose: new Map([[SESSION_B, file]]),
    });
    expect(loose.activity).toMatchObject({ status: 'ok', source: 'loose', loose: file });
    expect(loose.footprints.status).toBe('missing');
  });

  it('behavior is picked per session: a behavior result of another session is not used', async () => {
    const o = await opened();
    const target = { scope: 'session' as const, stream: null, sessions: [SESSION_B] };
    expect(currentResultFor(o.index, o.project.current, 'behavior', target)).toBeNull();
    const a = { scope: 'session' as const, stream: null, sessions: [SESSION_A] };
    expect(currentResultFor(o.index, o.project.current, 'behavior', a)?.artifact).toBe(
      'calab-behavior',
    );
  });

  it('registered but unimported behavior files read as importable', async () => {
    const o = await opened();
    const project: ProjectFile = {
      ...o.project,
      sessions: o.project.sessions.map((s) =>
        s.id === SESSION_B
          ? {
              ...s,
              files: [
                {
                  path: `${SESSION_B}/position.csv`,
                  role: 'behavior-position',
                  format: 'position-csv',
                  bytes: 1,
                  sha256: null,
                  stream: null,
                  added: '2026-12-03T00:00:00.000Z',
                },
              ],
            }
          : s,
      ),
    };
    expect(resolveSession(project, o.index, SESSION_B).behavior).toMatchObject({
      status: 'importable',
    });
  });

  it('an unknown session is an error', async () => {
    const o = await opened();
    expect(() => resolveSession(o.project, o.index, 'nope')).toThrow(/not in the project/);
  });
});
