/**
 * The place-cell workspace's state: what a run needs from the open session, the run in the
 * worker (progress, cancel), its results and record, and runs read back from the project.
 * Nothing here computes a statistic: the analysis is `crates/cabana`, called through the worker.
 */
import { createMemo } from 'solid-js';
import { errMsg } from '@calab/core';
import { notifyIfWaiting } from './tutorial-actions.ts';
import { ACTION_RUN_FINISHED } from '../tutorials/place-cells.ts';
import { cabanaClient } from './cabana-client.ts';
import { CABANA_RESULTS } from './cabana-app.ts';
import {
  createRunSlot,
  runParams,
  type RunOptions,
  type RunState,
  type RunViewBase,
} from './run-slot.ts';
import { params } from './settings-store.ts';
import { load, prepared, session, sourceFiles, type SessionLoad } from './project-store.ts';
import type { PreparedBehavior } from './prepare-behavior.ts';
import { readResultsNpz, type PlaceRecordFields, type PlaceResults } from './place-results.ts';
import { activitySourceOf, inputLinks, withShiftFields } from './run-file.ts';
import { placeRecord, type PlaceRecord, type PlaceRunInputs } from './place-run.ts';

/** One finished (or read back) place run of the selected session. */
export interface PlaceRunView extends RunViewBase<PlaceResults, PlaceRecord> {
  inputs: PlaceRunInputs;
}

/** Where a run stands. */
export type PlaceState = RunState;

const slot = createRunSlot<PlaceRunView>(CABANA_RESULTS);
const { state: placeState, run: placeRun, selectedCell, setSelectedCell } = slot;
const setPlaceState = slot.setState;
export { placeState, placeRun, selectedCell, setSelectedCell };

/** Why a place run cannot start on the session read as `l` and prepared as `p`, or null. */
export function placeInputsBlock(l: SessionLoad, p: PreparedBehavior | null): string | null {
  if (l.state !== 'ready') return 'The session is still being read.';
  if (!l.activity) return l.activityError ?? 'The session has no neural data.';
  if (l.activity.signal !== 'events')
    return 'Place cells need deconvolved events, and this session has fluorescence traces: run CaDecon on its stream first.';
  const neg = l.activity.negative;
  if (neg.samples > 0)
    return `The events have ${neg.samples} negative samples in ${neg.cells} cells; deconvolved events are never negative, so check the file.`;
  if (!l.behavior) return l.behaviorError ?? 'The session has no behavior: import it first.';
  if (!p) return 'The behavior is being prepared on the neural frames.';
  if (!p.series) return 'The behavior has no position.';
  if (!p.pre) return p.preError ?? 'The position could not be prepared.';
  return null;
}

/** Why a run cannot start now, or null when it can. */
export const runBlock = createMemo<string | null>(() =>
  placeState().state === 'running' ? 'A run is going.' : placeInputsBlock(load(), prepared()),
);

/** Run the place-cell analysis of the selected session with the params in force. */
export async function startPlaceRun(opts: RunOptions = {}): Promise<void> {
  if (runBlock() !== null) return;
  const l = load();
  const pre = prepared()?.pre;
  const s = session();
  if (l.state !== 'ready' || !l.activity || !pre || !s) return;
  const a = l.activity;
  const prm = runParams(params(), opts);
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
      activitySource: activitySourceOf(a),
      cells: a.cellIds.length,
      frames: a.frames,
      framesMoving: moving,
      fsHz: a.fs,
      links: inputLinks(s),
      files: [...(sourceFiles().get(s.session) ?? [])],
    };
    slot.setRun({
      results,
      cellIds: a.cellIds,
      record: placeRecord(results, {
        seed: prm.null.seed,
        inputs,
        warnings: runWarnings(results, prm.place.rule),
      }),
      params: prm as unknown as Record<string, unknown>,
      inputs,
      started,
      savedAs: null,
      session: s.session,
      quickLook: opts.quickLook === true,
    });
    setPlaceState({ state: 'idle' });
    notifyIfWaiting(ACTION_RUN_FINISHED);
  } catch (e) {
    // A cancelled run's worker was stopped: its rejection is not a failure.
    if (placeState().state !== 'cancelled') setPlaceState({ state: 'failed', error: errMsg(e) });
  }
}

/** The warning on the "Information only" place call (miscalibrated for rest-modulated cells). */
export const INFORMATION_ONLY_WARNING =
  'The call uses spatial information only: for cells whose rate follows rest or speed it calls false place cells far more often than the corrected p-value says (see tools/cabana-eval/results/2026-12-01-place-cells.md). Use "Information and stability" unless every cell is known to be stationary.';

/** The warning on unsmoothed rate maps (smoothing width 0). */
export const UNSMOOTHED_WARNING =
  'The rate maps are not smoothed (smoothing width 0 cm): on a 2-D arena, unsmoothed maps miss many place cells in sessions of normal length. A width of a few cm finds more.';

/** What a reader of the results should know about the input. */
export function runWarnings(r: PlaceResults, rule?: string): string[] {
  const out: string[] = [];
  if (rule === 'information') out.push(INFORMATION_ONLY_WARNING);
  if (r.sigmaCm === 0) out.push(UNSMOOTHED_WARNING);
  if (r.cellsNonfinite > 0)
    out.push(
      `${r.cellsNonfinite} cells have a non-finite sample and are never called place cells.`,
    );
  return out;
}

/** Stop the running analysis. */
export const cancelPlaceRun = slot.cancel;
/** Forget the shown run (when the session changes). */
export const clearPlaceRun = slot.clear;
/** Mark the shown run as written into the project as `runId`. */
export const markSaved = slot.markSaved;
/** The session's written place runs, newest first. */
export const savedRuns = slot.saved;
/** Read a written run's run file (record and params) without its results. */
export const readPlaceRunInfo = slot.readRunInfo;

/** Read a written run back from the project: its run file's record and its results file. */
export async function openSavedRun(runId: string): Promise<void> {
  const s = session();
  if (!s) return;
  try {
    const read = await slot.readSaved(runId);
    if (!read) return;
    const record = withShiftFields(
      read.run.record as unknown as PlaceRecord & PlaceRecordFields,
      read.run.config.resolved,
    );
    const { results, cellIds } = readResultsNpz(read.results, record);
    slot.setRun({
      results,
      cellIds,
      record,
      params: read.run.config.resolved,
      inputs: {
        session: s.session,
        stream: s.stream,
        activitySource: record.activity_source,
        cells: record.cells,
        frames: record.frames,
        framesMoving: record.frames_moving,
        fsHz: 0,
        links: read.run.links,
        files: [],
      },
      started: read.run.run.created,
      savedAs: runId,
      session: s.session,
    });
    setSelectedCell(null);
    setPlaceState({ state: 'idle' });
  } catch (e) {
    setPlaceState({ state: 'failed', error: errMsg(e) });
  }
}
