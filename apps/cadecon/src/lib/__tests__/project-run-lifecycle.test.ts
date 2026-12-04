import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRunFile } from '@calab/project';
import { MemDir } from '../../../../../packages/project/src/__tests__/mem-dir.ts';
import { importStore } from '../data-store.ts';
import {
  addConvergenceSnapshot,
  bulkUpdateTraceResults,
  setCurrentTauDecay,
  setCurrentTauRise,
  resetIterationState,
  setRunError,
  setRunState,
} from '../iteration-store.ts';
import {
  markRunStopped,
  notifyRunEnded,
  notifyRunStarted,
  snapshotRunStart,
} from '../cadecon-app.ts';
import { RESET_REASON, STOPPED_BY_USER } from '../project-run.ts';
import {
  closeProject,
  loadStream,
  opened,
  pickProjectFolder,
  rows,
  runFileError,
  saveToProject,
  setPassQcOnly,
} from '../project-store.ts';
import { animalFiles, CELL_IDS, FRAMES, REF } from './project-fixture.ts';

/** A folder in memory that also holds binary files (the cala export). */
class BinDir extends MemDir {
  bin = new Map<string, Uint8Array<ArrayBuffer>>();
  override async getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<MemDir> {
    let d = this.dirs.get(name);
    if (!d) {
      if (!o?.create) throw new DOMException('not found', 'NotFoundError');
      d = new BinDir(name);
      this.dirs.set(name, d);
    }
    return d;
  }
  override async *values() {
    yield* super.values();
    for (const [name, bytes] of this.bin)
      yield { kind: 'file' as const, name, getFile: async () => new File([bytes], name) };
  }
  async putBinary(path: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    const [head, ...rest] = path.split('/');
    if (rest.length === 0) {
      this.bin.set(head, bytes);
      return;
    }
    const d = (await this.getDirectoryHandle(head, { create: true })) as BinDir;
    await d.putBinary(rest.join('/'), bytes);
  }
}

async function animal(o?: Parameters<typeof animalFiles>[0]): Promise<BinDir> {
  const root = new BinDir('mouse1');
  for (const [path, bytes] of await animalFiles(o)) {
    if (path.endsWith('.json')) await root.put(path, new TextDecoder().decode(bytes));
    else await root.putBinary(path, bytes);
  }
  return root;
}

const runsDir = (root: MemDir) => root.dirs.get('calab-project')!.dirs.get('runs')!;
/** The folders of CaDecon's runs. */
const cadeconRuns = (root: MemDir) =>
  [...runsDir(root).dirs.keys()].filter((n) => n.endsWith('_cadecon'));
const runFile = (root: MemDir, id: string) =>
  readRunFile(runsDir(root).dirs.get(id)!.files.get('calab-run.json')!);

/** Open the fixture animal, load its stream and start a run on it, at `at`. */
async function startRun(root: BinDir, at: Date): Promise<string> {
  (window as unknown as { showDirectoryPicker: unknown }).showDirectoryPicker = async () => root;
  if (!opened()) await pickProjectFolder();
  await loadStream(REF);
  const before = cadeconRuns(root);
  setRunState('running');
  snapshotRunStart(importStore.parsedData(), at);
  notifyRunStarted();
  await vi.waitFor(() => expect(cadeconRuns(root).length).toBe(before.length + 1));
  return cadeconRuns(root).find((n) => !before.includes(n))!;
}

/** Final-pass results for every cell, as the solver leaves them. */
function solveAll(): void {
  const entries: Record<string, never> = {};
  CELL_IDS.forEach((_, c) => {
    (entries as Record<string, unknown>)[`${c}:-1`] = {
      cellIndex: c,
      subsetIdx: -1,
      sCounts: new Float32Array(FRAMES),
      alpha: 1,
      baseline: 0,
      threshold: 0,
      pve: 0.5,
    };
  });
  bulkUpdateTraceResults(entries);
}

beforeEach(() => {
  setPassQcOnly(true);
});
afterEach(() => {
  closeProject();
  resetIterationState();
  importStore.resetImport();
});

describe('a CaDecon run on project data', () => {
  it('records the kernel the final pass solved with, not the last iterate', async () => {
    const root = await animal();
    const id = await startRun(root, new Date('2026-12-03T12:00:00.000Z'));
    addConvergenceSnapshot({
      iteration: 1,
      tauRise: 0.0343,
      tauDecay: 0.5778,
      beta: 1,
      residual: 0.01,
      tauRiseFast: 0,
      tauDecayFast: 0,
      betaFast: 0,
      fs: 30,
      tPeak: null,
      fwhm: null,
      kernelRmse: null,
      riseUnresolved: false,
      kernelFitR2: null,
      medianPve: null,
      traceStability: null,
      degenerateSubsets: 0,
      totalSubsetFits: 0,
      subsets: [],
    });
    setCurrentTauRise(0.036);
    setCurrentTauDecay(0.562);
    solveAll();
    setRunState('complete');
    notifyRunEnded('complete');
    await vi.waitFor(() => {
      const r = runFile(root, id);
      expect(r.ok && r.value.run.status).toBe('finished');
    });
    const r = runFile(root, id);
    expect(r.ok && r.value.record.kernel).toMatchObject({ tau_rise: 0.036, tau_decay: 0.562 });
  });

  it('writes its run file as running when it starts, and completes the same folder at Save', async () => {
    const root = await animal({ qcPass: [1, 0, 1, 1] });
    const id = await startRun(root, new Date('2026-11-30T12:00:00.000Z'));
    const started = runFile(root, id);
    expect(started.ok && started.value.run).toMatchObject({ status: 'running', stopped: null });
    if (!started.ok) return;
    // The QC choice is in the file from the start; the result is pending, so nothing is current yet.
    expect(started.value.record.cells).toEqual({
      pass_qc_only: true,
      qc_judged: true,
      in_export: 4,
      loaded: 3,
    });
    expect(started.value.results[0]).toMatchObject({ status: 'pending', path: null, cells: 3 });
    expect(rows().find((r) => r.ref === REF)?.cadecon).toBeNull();

    solveAll();
    setRunState('complete');
    notifyRunEnded('complete');
    await vi.waitFor(() => {
      const r = runFile(root, id);
      expect(r.ok && r.value.run.status).toBe('finished');
    });
    expect(rows().find((r) => r.ref === REF)?.cadecon).toBeNull();

    // Only 3 of the 4 cells were loaded, so the loaded ids are the cells that pass.
    expect(opened()).not.toBeNull();
    await saveToProject();
    expect(cadeconRuns(root)).toEqual([id]);
    const saved = runFile(root, id);
    expect(saved.ok && saved.value.results[0]).toMatchObject({
      status: 'written',
      path: `${REF}/cadecon-activity.npz`,
    });
    expect(rows().find((r) => r.ref === REF)?.cadecon?.run).toBe(id);
    expect(runFileError()).toBeNull();
  });

  it('records a stop by the user, a failure and a reset in the run file', async () => {
    const root = await animal();
    const id = await startRun(root, new Date('2026-11-30T12:10:00.000Z'));
    markRunStopped();
    setRunState('complete');
    notifyRunEnded('complete');
    await vi.waitFor(() => {
      const r = runFile(root, id);
      expect(r.ok && r.value.run).toMatchObject({ status: 'stopped', stopped: STOPPED_BY_USER });
    });

    const failed = await startRun(root, new Date('2026-11-30T12:20:00.000Z'));
    expect(failed).not.toBe(id);
    setRunError('solver workers failed');
    setRunState('error');
    notifyRunEnded('error');
    await vi.waitFor(() => {
      const r = runFile(root, failed);
      expect(r.ok && r.value.run.stopped).toBe('Failed: solver workers failed');
    });

    const reset = await startRun(root, new Date('2026-11-30T12:30:00.000Z'));
    notifyRunEnded('reset');
    await vi.waitFor(() => {
      const r = runFile(root, reset);
      expect(r.ok && r.value.run).toMatchObject({ status: 'stopped', stopped: RESET_REASON });
    });
  });

  it('records loading every cell when asked', async () => {
    setPassQcOnly(false);
    const root = await animal({ qcPass: [1, 0, 1, 1] });
    const id = await startRun(root, new Date('2026-11-30T12:40:00.000Z'));
    const r = runFile(root, id);
    expect(r.ok && r.value.record.cells).toMatchObject({ pass_qc_only: false, loaded: 4 });
  });
});
