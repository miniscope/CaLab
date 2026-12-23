/**
 * The auROC workspace's state: the states the user chose, what a run needs from the open session,
 * the run in the worker (progress, cancel), its results and record, and runs read back from the
 * project. Nothing here computes a statistic: the analysis is `crates/cabana`, called through the
 * worker.
 */
import { createMemo, createSignal } from 'solid-js';
import { errMsg } from '@calab/core';
import { cabanaClient } from './cabana-client.ts';
import { CABANA_AUROC } from './cabana-app.ts';
import {
  createRunSlot,
  runParams,
  type RunOptions,
  type RunInputs,
  type RunViewBase,
} from './run-slot.ts';
import { params, setParam } from './settings-store.ts';
import { load, prepared, session, sourceFiles } from './project-store.ts';
import { activitySourceOf, inputLinks, sessionSeconds, withShiftFields } from './run-file.ts';
import {
  epochSets,
  labelColumns,
  statesInput,
  type SourceSet,
  type StatesSpec,
} from './behavior-sources.ts';
import {
  aurocCellCount,
  comparisonRecords,
  readAurocNpz,
  type AurocComparisonRecord,
  type AurocRecordFields,
  type AurocResults,
  type BoutShuffle,
  type SpeedMatch,
} from './auroc-results.ts';
import { CALCIUM_BANDS_NOTE, aurocWarnings, shortSessionWarning } from './run-warnings.ts';

/** The record of an auROC run. */
export interface AurocRecord extends AurocRecordFields {
  analysis: 'auroc';
  seed: number;
  min_shift_s: number;
  min_shift_note: string;
  /** The speed-matched null's summary; null under the circular shift. */
  speed_match: SpeedMatch | null;
  bout_shuffle: BoutShuffle | null;
  plan_hash: string;
  n_shuffles: number;
  activity_source: string;
  cells: number;
  frames: number;
  states: StatesSpec;
  comparisons: AurocComparisonRecord[];
  /** Cells selective in at least one comparison. */
  selective_cells: number;
  warnings: string[];
}

/** One finished (or read back) auROC run of the selected session. */
export interface AurocRunView extends RunViewBase<AurocResults, AurocRecord> {
  inputs: RunInputs;
}

const slot = createRunSlot<AurocRunView>(CABANA_AUROC);
export const aurocState = slot.state;
export const aurocRun = slot.run;
export const { selectedCell: aurocCell, setSelectedCell: setAurocCell } = slot;
export const cancelAurocRun = slot.cancel;
export const clearAurocRun = slot.clear;
export const markAurocSaved = slot.markSaved;
export const aurocSavedRuns = slot.saved;
/** Read a written run's run file (record and params) without its results. */
export const readAurocRunInfo = slot.readRunInfo;

/** A source of states the session offers: an epoch set or a label column. */
export interface StateOption {
  key: string;
  source: StatesSpec['source'];
  set: SourceSet;
}

/** Every source of states of the prepared behavior. */
export const stateOptions = createMemo<StateOption[]>(() => {
  const p = prepared();
  if (!p) return [];
  return [
    ...epochSets(p).map((set) => ({ key: `epochs:${set.id}`, source: 'epochs' as const, set })),
    ...labelColumns(p).map((set) => ({ key: `labels:${set.id}`, source: 'labels' as const, set })),
  ];
});

const [sourceKey, setSourceKey] = createSignal<string | null>(null);
const [picked, setPicked] = createSignal<ReadonlyMap<string, string[]>>(new Map());

/** The chosen source: the user's pick, else the first one offered. */
export const stateOption = createMemo<StateOption | null>(
  () => stateOptions().find((o) => o.key === sourceKey()) ?? stateOptions()[0] ?? null,
);

/** The chosen state values of the chosen source (all of them until the user picks). */
export const chosenValues = createMemo<string[]>(() => {
  const o = stateOption();
  if (!o) return [];
  const all = o.set.values.map((v) => v.value);
  const mine = picked().get(o.key);
  return mine ? all.filter((v) => mine.includes(v)) : all;
});

/** The state choice as it is now, to put back with {@link restoreStateChoice}. */
export const snapshotStateChoice = () => ({ key: sourceKey(), picked: picked() });

/** Put back a state choice taken by {@link snapshotStateChoice}. */
export function restoreStateChoice(s: ReturnType<typeof snapshotStateChoice>): void {
  setSourceKey(s.key);
  setPicked(s.picked);
}

/** Choose the source of states. */
export function chooseStateSource(key: string): void {
  setSourceKey(key);
}

/** Include or leave out one state value. */
export function toggleStateValue(value: string, on: boolean): void {
  const o = stateOption();
  if (!o) return;
  const now = chosenValues();
  const next = on ? [...now, value] : now.filter((v) => v !== value);
  setPicked((m) => new Map(m).set(o.key, next));
}

/** The pairs of states compared with each other, as the settings hold them. */
export const pairs = (): [string, string][] => params().auroc.pairs as [string, string][];

/** Compare `a` with `b`. */
export function addPair(a: string, b: string): void {
  if (a === b || pairs().some(([x, y]) => x === a && y === b)) return;
  setParam('/auroc/pairs', [...pairs(), [a, b]]);
}

/** Stop comparing pair `i`. */
export function removePair(i: number): void {
  setParam(
    '/auroc/pairs',
    pairs().filter((_, k) => k !== i),
  );
}

/** The states the next run uses. */
export const statesSpec = createMemo<StatesSpec | null>(() => {
  const o = stateOption();
  if (!o) return null;
  return o.source === 'epochs'
    ? { source: 'epochs', set: o.set.id, values: chosenValues() }
    : { source: 'labels', column: o.set.id, values: chosenValues() };
});

/** The session's length, s. */
export const durationS = createMemo(() => {
  const l = load();
  return l.state === 'ready' && l.activity ? sessionSeconds(l.activity.frames, l.activity.fs) : 0;
});

/** Why a run cannot start now, or null when it can. */
export const aurocBlock = createMemo<string | null>(() => {
  if (slot.state().state === 'running') return 'A run is going.';
  const l = load();
  if (l.state !== 'ready') return 'The session is still being read.';
  if (!l.activity) return l.activityError ?? 'The session has no neural data.';
  if (!l.behavior) return l.behaviorError ?? 'The session has no behavior: import it first.';
  if (!prepared()) return 'The behavior is being prepared on the neural frames.';
  if (!stateOption())
    return 'The behavior has no epoch set or label column to take behaviors from.';
  if (chosenValues().length < 2) return 'Choose at least two behaviors.';
  return null;
});

/** Notes that apply to the settings and session now, before any run. */
export const aurocLiveWarnings = createMemo<string[]>(() => {
  const out: string[] = [];
  const l = load();
  const limit = params().inference.short_session_s;
  if (l.state === 'ready' && l.activity && durationS() < limit)
    out.push(shortSessionWarning(durationS(), limit));
  const a = params().auroc;
  if (
    a.speed_strata &&
    a.time_bin_s === 0 &&
    l.state === 'ready' &&
    l.activity?.kind !== 'CaDecon deconvolved events'
  )
    out.push(CALCIUM_BANDS_NOTE);
  return out;
});

/** Run the auROC analysis of the selected session with the params in force. */
export async function startAurocRun(opts: RunOptions = {}): Promise<void> {
  if (aurocBlock() !== null) return;
  const l = load();
  const p = prepared();
  const s = session();
  const spec = statesSpec();
  if (l.state !== 'ready' || !l.activity || !p || !s || !spec) return;
  const a = l.activity;
  const prm = runParams(params(), opts);
  const started = new Date().toISOString();
  slot.setSelectedCell(null);
  try {
    const states = statesInput(spec, p);
    slot.setState({ state: 'running', done: 0, total: prm.null.n_shuffles });
    const results = await cabanaClient().auroc(
      {
        activity: Float64Array.from(a.values),
        nCells: a.cellIds.length,
        fsHz: a.fs,
        frameT: a.frameTimes.slice(),
        states,
        stateNames: spec.values,
        speed: p.pre ? p.pre.speedCmS.slice() : null,
        params: JSON.stringify(prm),
      },
      (pr) => slot.setState({ state: 'running', done: pr.done, total: pr.total }),
    );
    const inputs: RunInputs = {
      session: s.session,
      stream: s.stream,
      activitySource: activitySourceOf(a),
      cells: a.cellIds.length,
      frames: a.frames,
      fsHz: a.fs,
      links: inputLinks(s),
      files: [...(sourceFiles().get(s.session) ?? [])],
    };
    let selective = 0;
    for (let i = 0; i < aurocCellCount(results); i++)
      if (results.comparisons.some((c) => c.selective[i] !== 0)) selective++;
    slot.setRun({
      results,
      cellIds: a.cellIds,
      record: {
        analysis: 'auroc',
        seed: prm.null.seed,
        rng_version: results.rngVersion,
        core_version: results.coreVersion,
        analysis_id: results.analysis,
        plan_hash: results.comparisons[0]?.planHash ?? '0',
        n_shuffles: prm.null.n_shuffles,
        min_shift_samples: results.minShiftSamples,
        min_shift_s: results.minShiftS,
        min_shift_note: results.minShiftNote,
        speed_match: results.speedMatch,
        bout_shuffle: results.boutShuffle,
        frames_per_bin: results.framesPerBin,
        n_samples: results.nSamples,
        n_mixed_dropped: results.nMixedDropped,
        activity_source: inputs.activitySource,
        cells: inputs.cells,
        frames: inputs.frames,
        states: spec,
        comparisons: comparisonRecords(results),
        selective_cells: selective,
        warnings: aurocWarnings(
          results,
          durationS(),
          prm.inference.short_session_s,
          inputs.activitySource,
        ),
      },
      params: prm as unknown as Record<string, unknown>,
      inputs,
      started,
      savedAs: null,
      session: s.session,
      quickLook: opts.quickLook === true,
    });
    slot.setState({ state: 'idle' });
  } catch (e) {
    // A cancelled run's worker was stopped: its rejection is not a failure.
    if (slot.state().state !== 'cancelled') slot.setState({ state: 'failed', error: errMsg(e) });
  }
}

/** Switch to speed bands and run again (the one-click answer to a speed confound). */
export function runWithSpeedBands(): void {
  setParam('/auroc/speed_strata', true);
  void startAurocRun();
}

/** Read a written auROC run back from the project. */
export async function openSavedAurocRun(runId: string): Promise<void> {
  const s = session();
  if (!s) return;
  try {
    const read = await slot.readSaved(runId);
    if (!read) return;
    const record = withShiftFields(
      read.run.record as unknown as AurocRecord,
      read.run.config.resolved,
    );
    const { results, cellIds } = readAurocNpz(read.results, record);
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
        fsHz: 0,
        links: read.run.links,
        files: [],
      },
      started: read.run.run.created,
      savedAs: runId,
      session: s.session,
    });
    slot.setSelectedCell(null);
    slot.setState({ state: 'idle' });
  } catch (e) {
    slot.setState({ state: 'failed', error: errMsg(e) });
  }
}
