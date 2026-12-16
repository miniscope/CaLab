/**
 * The behavior checks as check rows and flagged bouts: one group per annotation file, then frame
 * labels and time markers. Verdicts come from the core (`runBehaviorQc`); only the wording is here.
 */
import type { CheckRow } from '../components/qc/QcFrame.tsx';
import type { AnnotationQc, BehaviorQcResult, LabelEntry } from '../workers/cabana-types.ts';
import type { NeuralEpochSet } from './prepare-behavior.ts';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The row id of an annotation file's check: `<file index>:<check>`. */
export const epochRowId = (file: number, check: string) => `${file}:${check}`;

function epochRows(name: string, i: number, q: AnnotationQc | { error: string }): CheckRow[] {
  const group = `Epochs: ${name}`;
  if ('error' in q)
    return [
      { id: epochRowId(i, 'errors'), label: 'Epochs read', result: 'fail', value: q.error, group },
    ];
  const l = q.limits;
  return [
    {
      id: epochRowId(i, 'errors'),
      label: 'Epochs with an error',
      result: q.total.verdict,
      value: `${q.total.count} of ${q.n_epochs} (${q.flagged_pct.toFixed(1)}%) · allow ${l.max_error_pct}%`,
      group,
    },
    {
      id: epochRowId(i, 'times'),
      label: 'Stop after start',
      result: q.times.verdict,
      value: `${plural(q.times.count, 'epoch')} with a missing or reversed time`,
      group,
    },
    {
      id: epochRowId(i, 'range'),
      label: 'Inside the session',
      result: q.range.verdict,
      value: `${plural(q.range.count, 'epoch')} outside`,
      group,
    },
    {
      id: epochRowId(i, 'close'),
      label: `Bouts closer than ${l.merge_gap_s} s`,
      result: q.close.verdict,
      value: `${plural(q.close.count, 'pair')} of one label`,
      group,
    },
    {
      id: epochRowId(i, 'short'),
      label: `Bouts shorter than ${l.min_bout_s} s`,
      result: q.short.verdict,
      value: plural(q.short.count, 'bout'),
      group,
    },
    {
      id: epochRowId(i, 'few'),
      label: 'Epochs per label',
      result: q.few_verdict,
      value: q.few_labels.length ? `few: ${q.few_labels.join(', ')}` : 'enough of each',
      group,
    },
  ];
}

/** Why a label is blocked, in a sentence; null when it is not. */
export function blockedReason(e: LabelEntry): string | null {
  if (!e.blocked) return null;
  const why = [
    ...e.duplicate_in.map((d) => `also in ${d.file}`),
    ...e.disagreements.map(
      (d) => `its frame-label columns disagree on ${plural(d.conflicts, 'frame')}`,
    ),
  ];
  return `"${e.name}" (${e.file}) is blocked: ${why.join('; ')}.`;
}

/** The check rows of the behavior checks. */
export function behaviorRows(r: BehaviorQcResult): CheckRow[] {
  const rows = r.epochs.flatMap((e, i) => epochRows(e.name, i, e.qc));
  if ('error' in r.agreements)
    rows.push({
      id: 'agree',
      label: 'Columns agree',
      result: null,
      value: r.agreements.error,
      group: 'Frame labels',
    });
  else if (r.agreements.length) {
    const bad = r.agreements.filter((a) => a.conflicts > 0);
    rows.push({
      id: 'agree',
      label: 'Columns agree',
      result: bad.length ? 'block' : 'pass',
      value: bad.length
        ? `${plural(bad.length, 'label')} disagree`
        : 'binary and category columns agree',
      group: 'Frame labels',
    });
  }
  const labels = 'error' in r.labels ? null : r.labels;
  const dup = labels?.filter((e) => e.duplicate_in.length > 0) ?? [];
  rows.push({
    id: 'names',
    label: 'Label names unique',
    result: labels ? (dup.length ? 'block' : 'pass') : null,
    value: labels
      ? dup.length
        ? `${plural(new Set(dup.map((e) => e.name)).size, 'label')} in two files`
        : 'each label in one file'
      : (r.labels as { error: string }).error,
    group: 'Labels',
  });
  r.markers.forEach((m, i) =>
    rows.push({
      id: `markers:${i}`,
      label: `Inside the recording: ${m.name}`,
      result: m.outside.length ? 'warn' : 'pass',
      value: m.outside.length
        ? `${plural(m.outside.length, 'marker')} outside, not drawn`
        : 'all inside',
      group: 'Time markers',
    }),
  );
  return rows;
}

/** A flagged bout of an annotation file, in the file's order. */
export interface FlaggedBout {
  index: number;
  label: string;
  start_s: number;
  stop_s: number;
  why: string;
}

/** The bouts the selected check flags (all flagged bouts for the file's error count). */
export function flaggedBouts(set: NeuralEpochSet, q: AnnotationQc, check: string): FlaggedBout[] {
  const out: FlaggedBout[] = [];
  q.epochs.forEach((e, i) => {
    const why: string[] = [];
    const times = e.flags.includes('stop_not_after_start');
    const range = e.flags.includes('outside_session');
    if (times && (check === 'times' || check === 'errors')) why.push('stop not after start');
    if (range && (check === 'range' || check === 'errors')) why.push('outside the session');
    if (e.short && check === 'short')
      why.push(`${(set.bouts[i].stop_s - set.bouts[i].start_s).toFixed(2)} s long`);
    if (e.gap_to_next_s !== null && check === 'close')
      why.push(
        e.gap_to_next_s < 0
          ? 'overlaps the next bout'
          : `${e.gap_to_next_s.toFixed(2)} s before the next bout`,
      );
    if (why.length) out.push({ index: i, ...set.bouts[i], why: why.join(', ') });
  });
  return out;
}
