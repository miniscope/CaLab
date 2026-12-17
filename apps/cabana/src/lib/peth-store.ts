/**
 * The PETH workspace's state: the event source the user chose, what a run needs from the open
 * session, the run in the worker (progress, cancel), its results and record, and runs read back
 * from the project. Nothing here computes a statistic: the analysis is `crates/cabana`, called
 * through the worker.
 */
import { createMemo, createSignal } from 'solid-js';
import { errMsg } from '@calab/core';
import { cabanaClient } from './cabana-client.ts';
import { CABANA_PETH } from './cabana-app.ts';
import {
  createRunSlot,
  runParams,
  type RunOptions,
  type RunInputs,
  type RunViewBase,
} from './run-slot.ts';
import { params } from './settings-store.ts';
import { load, prepared, session, sourceFiles } from './project-store.ts';
import { activitySourceOf, inputLinks, sessionSeconds, withShiftFields } from './run-file.ts';
import {
  epochSets,
  eventsInput,
  labelColumns,
  markerSets,
  type EventSource,
  type EventSpec,
  type SourceSet,
} from './behavior-sources.ts';
import { readPethNpz, type PethRecordFields, type PethResults } from './peth-results.ts';
import type { PethEventCount } from '../workers/cabana-types.ts';
import type { CabanaParams } from '../params/cabana-params.d.ts';
import { baselineGapWarning, pethWarnings, shortSessionWarning } from './run-warnings.ts';
import { median } from './place-run.ts';

/** The record of a PETH run. */
export interface PethRecord extends PethRecordFields {
  analysis: 'peth';
  seed: number;
  min_shift_s: number;
  min_shift_note: string;
  activity_source: string;
  cells: number;
  frames: number;
  events: EventSpec;
  /** Events kept after the drops. */
  n_events: number;
  responsive_cells: number;
  /** Median modulation index over cells (null when none is defined; absent in older records). */
  median_modulation_index?: number | null;
  warnings: string[];
}

/** One finished (or read back) PETH run of the selected session. */
export interface PethRunView extends RunViewBase<PethResults, PethRecord> {
  inputs: RunInputs;
}

const slot = createRunSlot<PethRunView>(CABANA_PETH);
export const pethState = slot.state;
export const pethRun = slot.run;
export const { selectedCell: pethCell, setSelectedCell: setPethCell } = slot;
export const cancelPethRun = slot.cancel;
export const clearPethRun = slot.clear;
export const markPethSaved = slot.markSaved;
export const pethSavedRuns = slot.saved;
/** Read a written run's run file (record and params) without its results. */
export const readPethRunInfo = slot.readRunInfo;

/** The event sources and how the UI names them. */
export const EVENT_SOURCES: { value: EventSource; label: string }[] = [
  { value: 'markers', label: 'Markers' },
  { value: 'epoch_onsets', label: 'Epoch onsets' },
  { value: 'epoch_offsets', label: 'Epoch offsets' },
  { value: 'label_onsets', label: 'Label onsets' },
  { value: 'label_offsets', label: 'Label offsets' },
];

const [source, setSource] = createSignal<EventSource>('markers');
const [setId, setSetId] = createSignal<string | null>(null);
const [value, setValue] = createSignal<string | null>(null);
export { source as eventSource };

/** The sets the chosen source offers. */
export const eventSets = createMemo<SourceSet[]>(() => {
  const p = prepared();
  if (!p) return [];
  const s = source();
  return s === 'markers' ? markerSets(p) : s.startsWith('epoch') ? epochSets(p) : labelColumns(p);
});

/** The chosen set: the user's pick, else the first one offered. */
export const eventSet = createMemo<SourceSet | null>(
  () => eventSets().find((s) => s.id === setId()) ?? eventSets()[0] ?? null,
);

/** The chosen value: a label of the set, or null for all (labels need one). */
export const eventValue = createMemo<string | null>(() => {
  const set = eventSet();
  const v = value();
  if (set && v !== null && set.values.some((x) => x.value === v)) return v;
  return source().startsWith('label') ? (set?.values[0]?.value ?? null) : null;
});

/** The event choice as it is now, to put back with {@link restoreEventChoice}. */
export const snapshotEventChoice = () => ({ source: source(), set: setId(), value: value() });

/** Put back an event choice taken by {@link snapshotEventChoice}. */
export function restoreEventChoice(s: ReturnType<typeof snapshotEventChoice>): void {
  setSource(s.source);
  setSetId(s.set);
  setValue(s.value);
}

/** Choose the source of events. */
export function chooseEventSource(s: EventSource): void {
  setSource(s);
  setSetId(null);
  setValue(null);
}

/** Choose the set of events. */
export function chooseEventSet(id: string): void {
  setSetId(id);
  setValue(null);
}

/** Choose the label or value (null: all). */
export function chooseEventValue(v: string | null): void {
  setValue(v);
}

/** The events the next run uses. */
export const eventSpec = createMemo<EventSpec | null>(() => {
  const set = eventSet();
  return set ? { source: source(), set: set.id, value: eventValue() } : null;
});

/** The session's length, s. */
export const durationS = createMemo(() => {
  const l = load();
  return l.state === 'ready' && l.activity ? sessionSeconds(l.activity.frames, l.activity.fs) : 0;
});

/** Why a run cannot start now, or null when it can. */
export const pethBlock = createMemo<string | null>(() => {
  if (slot.state().state === 'running') return 'A run is going.';
  const l = load();
  if (l.state !== 'ready') return 'The session is still being read.';
  if (!l.activity) return l.activityError ?? 'The session has no neural data.';
  if (!l.behavior) return l.behaviorError ?? 'The session has no behavior: import it first.';
  if (!prepared()) return 'The behavior is being prepared on the neural frames.';
  if (!eventSpec()) return 'The behavior has no set of this kind to take time markers from.';
  if (eventValue() === null && source().startsWith('label')) return 'Choose a label value.';
  return null;
});

/** Warnings that apply to the settings and session now, before any run. */
export const pethLiveWarnings = createMemo<string[]>(() => {
  const out: string[] = [];
  const pe = params().peth;
  const gap = pe.response_start_s - pe.baseline_end_s;
  if (gap > 0) out.push(baselineGapWarning(gap));
  const l = load();
  const limit = params().inference.short_session_s;
  if (l.state === 'ready' && l.activity && durationS() < limit)
    out.push(shortSessionWarning(durationS(), limit));
  return out;
});

/** Run the PETH analysis of the selected session and event set with the params in force. */
export async function startPethRun(opts: RunOptions = {}): Promise<void> {
  if (pethBlock() !== null) return;
  const l = load();
  const p = prepared();
  const s = session();
  const spec = eventSpec();
  if (l.state !== 'ready' || !l.activity || !p || !s || !spec) return;
  const a = l.activity;
  const prm = runParams(params(), opts);
  const started = new Date().toISOString();
  slot.setSelectedCell(null);
  try {
    const events = eventsInput(spec, p);
    slot.setState({ state: 'running', done: 0, total: prm.null.n_shuffles });
    const results = await cabanaClient().peth(
      {
        activity: Float64Array.from(a.values),
        nCells: a.cellIds.length,
        neuralT: a.frameTimes.slice(),
        events,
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
    slot.setRun({
      results,
      cellIds: a.cellIds,
      record: {
        analysis: 'peth',
        seed: prm.null.seed,
        rng_version: results.rngVersion,
        core_version: results.coreVersion,
        analysis_id: results.analysis,
        plan_hash: results.planHash,
        n_shuffles: prm.null.n_shuffles,
        fs_hz: results.fsHz,
        min_shift_frames: results.minShiftFrames,
        min_shift_s: results.minShiftS,
        min_shift_note: results.minShiftNote,
        activity_source: inputs.activitySource,
        cells: inputs.cells,
        frames: inputs.frames,
        events: spec,
        n_events_given: results.nEventsGiven,
        n_outside: results.nOutside,
        n_edge: results.nEdge,
        n_overlap: results.nOverlap,
        n_short: results.nShort,
        n_close: results.nClose,
        n_events: results.eventFrames.length,
        enough_events: results.enoughEvents,
        period_s: Number.isFinite(results.periodS) ? results.periodS : null,
        baseline_gap_s: results.baselineGapS,
        responsive_cells: results.responsive.reduce((n, v) => n + v, 0),
        median_modulation_index: median(results.modulationIndex),
        warnings: pethWarnings(
          results,
          durationS(),
          prm.inference.short_session_s,
          inputs.activitySource,
          prm.peth.baseline_end_s,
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
    if (slot.state().state !== 'cancelled') slot.setState({ state: 'failed', error: errMsg(e) });
  }
}

/** Read a written PETH run back from the project. */
export async function openSavedPethRun(runId: string): Promise<void> {
  const s = session();
  if (!s) return;
  try {
    const read = await slot.readSaved(runId);
    if (!read) return;
    const record = withShiftFields(
      read.run.record as unknown as PethRecord,
      read.run.config.resolved,
    );
    const { results, cellIds } = readPethNpz(read.results, record);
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
        fsHz: record.fs_hz,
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

/** One row of the events table: a value of the chosen set (null: all of its events). */
export interface EventRow {
  value: string | null;
  spec: EventSpec;
}

/** The rows of the events table: each value of the chosen set, then "all" where it is allowed. */
export const eventRows = createMemo<EventRow[]>(() => {
  const set = eventSet();
  if (!set) return [];
  const src = source();
  const rows: EventRow[] = set.values.map((v) => ({
    value: v.value,
    spec: { source: src, set: set.id, value: v.value },
  }));
  if (!src.startsWith('label'))
    rows.push({ value: null, spec: { source: src, set: set.id, value: null } });
  return rows;
});

/** The bouts of the chosen epoch set on the neural clock, s (empty for markers and labels). */
export const eventBouts = createMemo<{ label: string; start_s: number; stop_s: number }[]>(() => {
  const p = prepared();
  const set = eventSet();
  if (!p || !set || !source().startsWith('epoch')) return [];
  return p.epochs.find((e) => e.name === set.id)?.bouts ?? [];
});

/** The neural frame times of the open session, s, or null while it is not read. */
export const sessionFrameTimes = createMemo<Float64Array | null>(() => {
  const l = load();
  return l.state === 'ready' && l.activity ? l.activity.frameTimes : null;
});

/**
 * What a run would keep of each row's events with `prm` in force, counted by the engine before
 * any run (same order as `rows`). Rejects when the session is not ready or the worker is stopped.
 */
export async function countEvents(
  rows: readonly EventRow[],
  prm: CabanaParams,
): Promise<PethEventCount[]> {
  const p = prepared();
  const t = sessionFrameTimes();
  if (!p || !t) throw new Error('The session is still being read.');
  return cabanaClient().pethEvents({
    neuralT: t.slice(),
    events: rows.map((r) => eventsInput(r.spec, p)),
    params: JSON.stringify(prm),
  });
}
