/**
 * The rows of the behavior and position plot: the three traces, one lane per epoch set, one lane
 * per frame label column and the time markers. The menu, the legend and the plot all list the
 * rows from here, so they cannot disagree.
 */
import { OKABE_ITO } from '@calab/ui/palette';
import type { NeuralEpochSet, NeuralFrameLabels, PreparedBehavior } from './prepare-behavior.ts';
import { isShown, rowKey, type RowKind } from './viz-display.ts';

export interface BehaviorRow {
  key: string;
  kind: RowKind;
  name: string;
  /** The swatch color: the trace's line, a marker's line, or the first label of a lane. */
  color: string;
}

/** Colors of the traces, shared by the plot and the legend. */
export const TRACE_COLOR = {
  x: OKABE_ITO.blue,
  y: OKABE_ITO.vermillion,
  speed: OKABE_ITO.bluishGreen,
} as const;
export const MARKER_COLOR = OKABE_ITO.reddishPurple;

export const TRACES = [
  { name: 'x', title: 'x (cm)' },
  { name: 'y', title: 'y (cm)' },
  { name: 'speed', title: 'speed (cm/s)' },
] as const;

/** The color of label number `i` (in order of first appearance) in a lane. */
export const boutColor = (i: number): string => Object.values(OKABE_ITO)[1 + (i % 7)];

/** Whether a binary frame label value means "on". */
const isOn = (v: number | string | null): boolean => v === 1 || v === '1' || v === 'true';

/**
 * One frame label column as lane bouts: a binary column gives a bout per run of "on" rows, a
 * categorical column one per run of the same value. Each bout ends where the next row starts
 * (the last one after one median row step). Rows with no time or no value break a run.
 */
export function frameLabelBouts(l: NeuralFrameLabels, column: string): NeuralEpochSet['bouts'] {
  const c = l.columns.find((x) => x.name === column);
  if (!c || c.kind === 'signal') return [];
  const steps: number[] = [];
  for (let i = 1; i < l.timesS.length; i++) {
    const d = l.timesS[i] - l.timesS[i - 1];
    if (d > 0) steps.push(d);
  }
  steps.sort((a, b) => a - b);
  const dt = steps.length ? steps[Math.floor(steps.length / 2)] : 0;
  const text = (i: number): string | null => {
    const v = c.values[i];
    if (!Number.isFinite(l.timesS[i]) || v === null) return null;
    if (c.kind === 'binary') return isOn(v) ? c.name : null;
    return String(v);
  };
  const out: NeuralEpochSet['bouts'] = [];
  let run: { label: string; start_s: number } | null = null;
  const end = (i: number) => {
    if (!run) return;
    const next = i < l.timesS.length && Number.isFinite(l.timesS[i]) ? l.timesS[i] : null;
    const last = l.timesS[i - 1];
    out.push({ label: run.label, start_s: run.start_s, stop_s: next ?? last + dt });
    run = null;
  };
  for (let i = 0; i < l.timesS.length; i++) {
    const t = text(i);
    if (run && t !== run.label) end(i);
    if (t !== null && !run) run = { label: t, start_s: l.timesS[i] };
  }
  end(l.timesS.length);
  return out;
}

/** The frame label columns of a behavior as lanes (epoch-like), binary and categorical only. */
export function frameLabelLanes(p: PreparedBehavior | null): NeuralEpochSet[] {
  const l = p?.frameLabels;
  if (!l) return [];
  return l.columns
    .filter((c) => c.kind !== 'signal')
    .map((c) => ({
      name: c.name,
      exclusive: c.kind === 'categorical',
      bouts: frameLabelBouts(l, c.name),
    }));
}

/** Every row of the plot, in drawing order: traces, epoch sets, frame labels, marker sets. */
export function plotRows(p: PreparedBehavior | null): BehaviorRow[] {
  if (!p) return [];
  const traces: BehaviorRow[] = p.pre
    ? TRACES.map((t) => ({
        key: rowKey('trace', t.name),
        kind: 'trace',
        name: t.name,
        color: TRACE_COLOR[t.name],
      }))
    : [];
  const lane = (kind: 'epoch' | 'label', s: NeuralEpochSet): BehaviorRow => ({
    key: rowKey(kind, s.name),
    kind,
    name: s.name,
    color: boutColor(0),
  });
  return [
    ...traces,
    ...p.epochs.map((s) => lane('epoch', s)),
    ...frameLabelLanes(p).map((s) => lane('label', s)),
    ...p.markers.map((m) => ({
      key: rowKey('marker', m.name),
      kind: 'marker' as const,
      name: m.name,
      color: MARKER_COLOR,
    })),
  ];
}

/** What the legend lists: each row with a swatch and whether the plot draws it now. */
export const legendItems = (
  rows: readonly BehaviorRow[],
): (BehaviorRow & { title: string; checked: boolean })[] =>
  rows.map((r) => ({
    ...r,
    title: r.kind === 'trace' ? (TRACES.find((t) => t.name === r.name)?.title ?? r.name) : r.name,
    checked: isShown(r.key),
  }));
