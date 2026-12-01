/**
 * The place-cell workspace's state: what a run needs from the open session, the run in the
 * worker (progress, cancel), its results and record, and runs read back from the project.
 * Nothing here computes a statistic: the analysis is `crates/cabana`, called through the worker.
 */
import { createMemo, createSignal } from 'solid-js';
import { errMsg } from '@calab/core';
import {
  RUN_FILE,
  projectFile,
  readRunFile,
  resultsFor,
  runFolder,
  type RunFile,
  type RunLink,
} from '@calab/project';
import { cabanaClient, resetCabanaClient } from './cabana-client.ts';
import { CABANA_APP } from './app-ids.ts';
import { params } from './settings-store.ts';
import { load, opened, prepared, session } from './project-store.ts';
import { readResultsNpz, type PlaceRecordFields, type PlaceResults } from './place-results.ts';
import { placeRecord, type PlaceRecord, type PlaceRunInputs } from './place-run.ts';

/** One finished (or read back) place run of the selected session. */
export interface PlaceRunView {
  results: PlaceResults;
  /** Library cell ids, the row order of every per-cell array. */
  cellIds: Uint32Array;
  record: PlaceRecord;
  /** The full params of the run. */
  params: Record<string, unknown>;
  inputs: PlaceRunInputs;
  /** When it ran, ISO time. */
  started: string;
  /** The run id once written into the project, else null. */
  savedAs: string | null;
  /** The session the run belongs to. */
  session: string;
}

/** Where a run stands. */
export type PlaceState =
  | { state: 'idle' }
  | { state: 'running'; done: number; total: number }
  | { state: 'failed'; error: string }
  | { state: 'cancelled' };

const [placeState, setPlaceState] = createSignal<PlaceState>({ state: 'idle' });
const [placeRun, setPlaceRun] = createSignal<PlaceRunView | null>(null);
const [selectedCell, setSelectedCell] = createSignal<number | null>(null);
export { placeState, placeRun, selectedCell, setSelectedCell };

/** Why a run cannot start now, or null when it can. */
export const runBlock = createMemo<string | null>(() => {
  if (placeState().state === 'running') return 'A run is going.';
  const l = load();
  if (l.state !== 'ready') return 'The session is still being read.';
  if (!l.activity) return l.activityError ?? 'The session has no neural activity.';
  if (!l.behavior) return l.behaviorError ?? 'The session has no behaviour: import it first.';
  const p = prepared();
  if (!p) return 'The behaviour is being prepared on the neural frames.';
  if (!p.series) return 'The behaviour has no position.';
  if (!p.pre) return p.preError ?? 'The position could not be prepared.';
  return null;
});

/** The links a run records: the results the session's activity, footprints and behaviour came from. */
function inputLinks(): RunLink[] {
  const s = session();
  if (!s) return [];
  const out: RunLink[] = [];
  const a = s.activity.result;
  if (a && s.activity.source === 'cadecon')
    out.push({ role: 'activity', run: a.run, stream: a.stream, artifact: a.artifact });
  if (s.activity.calaRun)
    out.push({ role: 'traces', run: s.activity.calaRun, stream: s.activity.stream });
  const b = s.behavior.result;
  if (b)
    out.push({
      role: 'behavior',
      run: b.run,
      stream: null,
      artifact: b.artifact,
      sessions: [s.session],
    });
  return out;
}

/** Run the place-cell analysis of the selected session with the params in force. */
export async function startPlaceRun(): Promise<void> {
  if (runBlock() !== null) return;
  const l = load();
  const pre = prepared()?.pre;
  const s = session();
  if (l.state !== 'ready' || !l.activity || !pre || !s) return;
  const a = l.activity;
  const prm = params();
  const started = new Date().toISOString();
  setSelectedCell(null);
  setPlaceState({ state: 'running', done: 0, total: prm.null.n_shuffles });
  try {
    const results = await cabanaClient().place(
      {
        activity: Float64Array.from(a.values),
        nCells: a.cellIds.length,
        fsHz: a.fs,
        xCm: pre.xCm.slice(),
        yCm: pre.yCm.slice(),
        moving: pre.moving.slice(),
        arena: pre.info.extent_cm,
        params: JSON.stringify(prm),
      },
      (p) => setPlaceState({ state: 'running', done: p.done, total: p.total }),
    );
    let moving = 0;
    for (const v of pre.moving) moving += v;
    const inputs: PlaceRunInputs = {
      session: s.session,
      stream: s.stream,
      activitySource:
        a.kind === 'CaDecon activity'
          ? 'cadecon'
          : a.kind === 'cala traces'
            ? 'cala:traces'
            : 'attached',
      cells: a.cellIds.length,
      frames: a.frames,
      framesMoving: moving,
      fsHz: a.fs,
      links: inputLinks(),
    };
    setPlaceRun({
      results,
      cellIds: a.cellIds,
      record: placeRecord(results, {
        seed: prm.null.seed,
        inputs,
        warnings: runWarnings(results),
      }),
      params: prm as unknown as Record<string, unknown>,
      inputs,
      started,
      savedAs: null,
      session: s.session,
    });
    setPlaceState({ state: 'idle' });
  } catch (e) {
    // A cancelled run's worker was stopped: its rejection is not a failure.
    if (placeState().state !== 'cancelled') setPlaceState({ state: 'failed', error: errMsg(e) });
  }
}

/** What a reader of the results should know about the input. */
export function runWarnings(r: PlaceResults): string[] {
  const out: string[] = [];
  if (r.negativeSamplesClipped > 0)
    out.push(
      `${r.negativeSamplesClipped} negative activity samples were read as 0 (noise below a trace's baseline).`,
    );
  if (r.cellsNonfinite > 0)
    out.push(
      `${r.cellsNonfinite} cells have a non-finite sample and are never called place cells.`,
    );
  return out;
}

/** Stop the running analysis: its worker is stopped at once and a fresh one starts on next use. */
export function cancelPlaceRun(): void {
  if (placeState().state !== 'running') return;
  setPlaceState({ state: 'cancelled' });
  resetCabanaClient();
}

/** Forget the shown run (when the session changes). */
export function clearPlaceRun(): void {
  setPlaceRun(null);
  setSelectedCell(null);
  setPlaceState({ state: 'idle' });
}

/** Mark the shown run as written into the project as `runId`. */
export function markSaved(runId: string): void {
  setPlaceRun((r) => (r ? { ...r, savedAs: runId } : r));
}

/** The session's written place runs, newest first. */
export const savedRuns = createMemo(() => {
  const p = opened();
  const s = session();
  if (!p || !s) return [];
  return resultsFor(p.index, CABANA_APP, {
    scope: 'session',
    stream: null,
    sessions: [s.session],
  });
});

/** Read a written run back from the project: its run file's record and its results file. */
export async function openSavedRun(runId: string): Promise<void> {
  const p = opened();
  const s = session();
  if (!p || !s) return;
  const res = savedRuns().find((r) => r.run === runId);
  if (!res) return;
  try {
    const read = readRunFile(
      await (await projectFile(p.folder, `${runFolder(runId)}/${RUN_FILE}`)).text(),
    );
    if (!read.ok) throw new Error(`${runId}: ${read.error}`);
    const run: RunFile = read.value;
    const record = run.record as unknown as PlaceRecord & PlaceRecordFields;
    const { results, cellIds } = readResultsNpz(
      await (await projectFile(p.folder, res.path)).arrayBuffer(),
      record,
    );
    setPlaceRun({
      results,
      cellIds,
      record,
      params: run.config.resolved,
      inputs: {
        session: s.session,
        stream: s.stream,
        activitySource: record.activity_source,
        cells: record.cells,
        frames: record.frames,
        framesMoving: record.frames_moving,
        fsHz: 0,
        links: run.links,
      },
      started: run.run.created,
      savedAs: runId,
      session: s.session,
    });
    setSelectedCell(null);
    setPlaceState({ state: 'idle' });
  } catch (e) {
    setPlaceState({ state: 'failed', error: errMsg(e) });
  }
}
