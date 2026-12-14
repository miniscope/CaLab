/**
 * The state of one analysis workspace's run: where the run stands (idle, running with progress,
 * failed, cancelled), the shown run, the selected cell, and the runs the project holds for the
 * session. One slot per analysis; the analyses' stores add what they compute.
 */
import type { SourceFile } from './cabana-folder-data.ts';
import { createMemo, createSignal } from 'solid-js';
import {
  RUN_FILE,
  projectFile,
  readRunFile,
  resultsFor,
  runFolder,
  type RunFile,
  type RunLink,
} from '@calab/project';
import { resetCabanaClient } from './cabana-client.ts';
import { CABANA_APP } from './app-ids.ts';
import { opened, session } from './project-store.ts';
import type { CabanaParams } from '../params/cabana-params.d.ts';

/** What every run's view holds, whatever the analysis. */
export interface RunViewBase<R, Rec> {
  results: R;
  /** Library cell ids, the row order of every per-cell array. */
  cellIds: Uint32Array;
  record: Rec;
  /** The full params of the run. */
  params: Record<string, unknown>;
  /** When it ran, ISO time. */
  started: string;
  /** The run id once written into the project, else null. */
  savedAs: string | null;
  /** The session the run belongs to. */
  session: string;
  /** A quick look: run with `null.quick_look_shuffles`, shown but never saved. */
  quickLook?: boolean;
}

/** How a run is started. */
export interface RunOptions {
  /** Run with `null.quick_look_shuffles` shuffles; the run is shown but cannot be saved. */
  quickLook?: boolean;
}

/** The params a run uses: those in force, with the quick-look shuffle count when asked. */
export function runParams(p: CabanaParams, o: RunOptions = {}): CabanaParams {
  return o.quickLook ? { ...p, null: { ...p.null, n_shuffles: p.null.quick_look_shuffles } } : p;
}

/** What a run read, as its record keeps it (the same for every analysis). */
export interface RunInputs {
  session: string;
  stream: string | null;
  /** `cadecon` or `cala:<trace kind>` or `attached`. */
  activitySource: string;
  cells: number;
  frames: number;
  fsHz: number;
  /** The results the run was made from, by link role. */
  links: RunLink[];
  /**
   * The files of a CaBaNA folder the run's data was read from (session config included), with
   * their hashes when they were read; empty for a cala project.
   */
  files: SourceFile[];
}

/** Where a run stands. */
export type RunState =
  | { state: 'idle' }
  | { state: 'running'; done: number; total: number }
  | { state: 'failed'; error: string }
  | { state: 'cancelled' };

/** The signals and actions of one workspace's run. */
export interface RunSlot<V extends { savedAs: string | null }> {
  state: () => RunState;
  setState: (s: RunState) => void;
  run: () => V | null;
  setRun: (v: V | null) => void;
  selectedCell: () => number | null;
  setSelectedCell: (c: number | null) => void;
  /** Stop the running analysis: its worker is stopped at once and a fresh one starts on next use. */
  cancel(): void;
  /** Forget the shown run (when the session changes). */
  clear(): void;
  /** Mark the shown run as written into the project as `runId`. */
  markSaved(runId: string): void;
  /** The session's written runs of this analysis, newest first. */
  saved: () => { run: string; path: string }[];
  /** Read a written run back: its run file and its results file's bytes. */
  readSaved(runId: string): Promise<{ run: RunFile; results: ArrayBuffer } | null>;
  /** Read a written run's run file only (its record and params), without its results. */
  readRunInfo(runId: string): Promise<RunFile>;
}

/** Read the run file of written run `runId` of the open project. */
async function readRunInfo(runId: string): Promise<RunFile> {
  const p = opened();
  if (!p) throw new Error('No project is open.');
  const read = readRunFile(
    await (await projectFile(p.folder, `${runFolder(runId)}/${RUN_FILE}`)).text(),
  );
  if (!read.ok) throw new Error(`${runId}: ${read.error}`);
  return read.value;
}

/** A slot whose saved runs are the `artifact` results of the selected session. */
export function createRunSlot<V extends { savedAs: string | null }>(artifact: string): RunSlot<V> {
  const [state, setState] = createSignal<RunState>({ state: 'idle' });
  const [run, setRunSignal] = createSignal<V | null>(null);
  const setRun = (v: V | null) => setRunSignal(() => v);
  const [selectedCell, setSelectedCell] = createSignal<number | null>(null);
  const saved = createMemo(() => {
    const p = opened();
    const s = session();
    if (!p || !s) return [];
    return resultsFor(p.index, CABANA_APP, {
      scope: 'session',
      stream: null,
      sessions: [s.session],
    })
      .filter((r) => r.artifact === artifact && r.path !== null)
      .map((r) => ({ run: r.run, path: r.path as string }));
  });
  return {
    state,
    setState,
    run,
    setRun,
    selectedCell,
    setSelectedCell,
    cancel() {
      if (state().state !== 'running') return;
      setState({ state: 'cancelled' });
      resetCabanaClient();
    },
    clear() {
      setRun(null);
      setSelectedCell(null);
      setState({ state: 'idle' });
    },
    markSaved(runId) {
      const v = run();
      if (v) setRun({ ...v, savedAs: runId });
    },
    saved,
    async readSaved(runId) {
      const p = opened();
      const res = saved().find((r) => r.run === runId);
      if (!p || !res) return null;
      return {
        run: await readRunInfo(runId),
        results: await (await projectFile(p.folder, res.path)).arrayBuffer(),
      };
    },
    readRunInfo,
  };
}
