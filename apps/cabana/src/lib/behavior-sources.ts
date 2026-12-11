/**
 * The behavior sources of the auROC and PETH workspaces: which epoch sets, label columns and
 * marker sets a session offers, what the user's choice (a {@link StatesSpec} or an
 * {@link EventSpec}) turns into for the worker, and the specs as the run record keeps them.
 * Times are already on the neural clock (`prepareBehavior` placed them through `clockFor`).
 * `calab.cabana`'s `analyze_auroc_session` and `analyze_peth_session` read the same specs.
 */
import type { PreparedBehavior } from './prepare-behavior.ts';

/** The states of an auROC run: the labels of one epoch set, or the values of one label column. */
export type StatesSpec =
  | { source: 'epochs'; set: string; values: string[] }
  | { source: 'labels'; column: string; values: string[] };

/** Where a PETH run's events come from. */
export type EventSource =
  'markers' | 'epoch_onsets' | 'epoch_offsets' | 'label_onsets' | 'label_offsets';

/** The events of a PETH run: a set and one of its labels or values (null: all). */
export interface EventSpec {
  source: EventSource;
  set: string;
  value: string | null;
}

/** One value a set offers, with how many bouts, rows or events carry it. */
export interface SourceValue {
  value: string;
  count: number;
}

/** A named set (an epoch set, label column or marker set) and the values it offers. */
export interface SourceSet {
  id: string;
  values: SourceValue[];
}

function tally(values: Iterable<string>): SourceValue[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, count }));
}

/** The epoch sets, their bout labels in order of first appearance. */
export const epochSets = (p: PreparedBehavior): SourceSet[] =>
  p.epochs.map((e) => ({ id: e.name, values: tally(e.bouts.map((b) => b.label)) }));

/** The marker sets and their labels. */
export const markerSets = (p: PreparedBehavior): SourceSet[] =>
  p.markers.map((m) => ({ id: m.name, values: tally(m.events.map((v) => v.label)) }));

const labelText = (v: number | string | null): string | null => (v === null ? null : String(v));

/** The label columns that name states (binary and categorical; a signal column is not a state). */
export const labelColumns = (p: PreparedBehavior): SourceSet[] =>
  (p.frameLabels?.columns ?? [])
    .filter((c) => c.kind !== 'signal')
    .map((c) => ({
      id: c.name,
      values: tally(c.values.map(labelText).filter((v): v is string => v !== null)),
    }));

/** What the worker builds states from. */
export type StatesInput =
  | {
      kind: 'bouts';
      nStates: number;
      boutState: Uint32Array;
      boutStart: Float64Array;
      boutStop: Float64Array;
    }
  | { kind: 'labels'; nStates: number; sampleT: Float64Array; labels: Int32Array };

/** The rows of a label column with a time, as `[time, text value or null]`. */
function labelRows(p: PreparedBehavior, column: string): { t: number; v: string | null }[] {
  const l = p.frameLabels;
  const c = l?.columns.find((x) => x.name === column);
  if (!l || !c) throw new Error(`The behavior has no label column "${column}".`);
  const rows: { t: number; v: string | null }[] = [];
  l.timesS.forEach((t, i) => {
    if (Number.isFinite(t)) rows.push({ t, v: labelText(c.values[i]) });
  });
  return rows;
}

/** The states of `spec` for the worker; throws a sentence when the behavior lacks the source. */
export function statesInput(spec: StatesSpec, p: PreparedBehavior): StatesInput {
  if (spec.values.length < 2) throw new Error('Choose at least two behaviors.');
  if (spec.source === 'epochs') {
    const set = p.epochs.find((e) => e.name === spec.set);
    if (!set) throw new Error(`The behavior has no epoch set "${spec.set}".`);
    const bouts = set.bouts
      .map((b) => ({ state: spec.values.indexOf(b.label), b }))
      .filter((x) => x.state >= 0);
    return {
      kind: 'bouts',
      nStates: spec.values.length,
      boutState: Uint32Array.from(bouts.map((x) => x.state)),
      boutStart: Float64Array.from(bouts.map((x) => x.b.start_s)),
      boutStop: Float64Array.from(bouts.map((x) => x.b.stop_s)),
    };
  }
  const rows = labelRows(p, spec.column);
  return {
    kind: 'labels',
    nStates: spec.values.length,
    sampleT: Float64Array.from(rows.map((r) => r.t)),
    labels: Int32Array.from(rows.map((r) => (r.v === null ? -1 : spec.values.indexOf(r.v)))),
  };
}

/** What the worker builds event times from. */
export type EventsInput =
  | { kind: 'times'; times: Float64Array }
  | { kind: 'epochs'; starts: Float64Array; stops: Float64Array; edge: 0 | 1 }
  | { kind: 'labels'; sampleT: Float64Array; labels: Int32Array; edge: 0 | 1 };

/** The events of `spec` for the worker; throws a sentence when the behavior lacks the source. */
export function eventsInput(spec: EventSpec, p: PreparedBehavior): EventsInput {
  const edge = spec.source.endsWith('offsets') ? 1 : 0;
  if (spec.source === 'markers') {
    const set = p.markers.find((m) => m.name === spec.set);
    if (!set) throw new Error(`The behavior has no marker set "${spec.set}".`);
    const events = set.events.filter((e) => spec.value === null || e.label === spec.value);
    return { kind: 'times', times: Float64Array.from(events.map((e) => e.time_s)) };
  }
  if (spec.source.startsWith('epoch')) {
    const set = p.epochs.find((e) => e.name === spec.set);
    if (!set) throw new Error(`The behavior has no epoch set "${spec.set}".`);
    const bouts = set.bouts.filter((b) => spec.value === null || b.label === spec.value);
    return {
      kind: 'epochs',
      starts: Float64Array.from(bouts.map((b) => b.start_s)),
      stops: Float64Array.from(bouts.map((b) => b.stop_s)),
      edge,
    };
  }
  if (spec.value === null)
    throw new Error('Choose the label value whose runs give the time markers.');
  const rows = labelRows(p, spec.set);
  return {
    kind: 'labels',
    sampleT: Float64Array.from(rows.map((r) => r.t)),
    labels: Int32Array.from(rows.map((r) => (r.v === null ? -1 : r.v === spec.value ? 0 : 1))),
    edge,
  };
}
