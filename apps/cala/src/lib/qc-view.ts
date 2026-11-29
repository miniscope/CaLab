/**
 * What the Cell and QC tabs show of the QC snapshot: each cell's status, the
 * counts and filter of the QC summary, the cells listed when none is selected,
 * and the display spec of every metric (label, fixed range, threshold). Pure,
 * unit-tested. The thresholds are the pass/flag rules of `qc.ts`. The bar
 * ranges are the FOV's colour scales (`METRIC_SCALE`) so a bar and the overlay
 * colour read the same, except peak SNR: it spans decades across cells, so its
 * bar is logarithmic (`SNR_BAR`) and the pass threshold stays readable.
 */
import {
  FLAG_CORRELATED_PAIR,
  FLAG_LIKELY_DUPLICATE,
  FLAG_LOW_SNR,
  FLAG_UNMEASURED,
  followsMotion,
  MIN_SNR,
  MOTION_R2_FLAG,
  PAIR_R,
  type CellQcRow,
} from './qc.ts';
import { METRIC_SCALE } from './qc-colors.ts';

/** A cell's QC status: three disjoint buckets that together hold every cell. */
export type QcStatus = 'pass' | 'fail' | 'unmeasured';

/** Status of one cell; a cell without a QC row is not measured. */
export function qcStatus(row: CellQcRow | undefined): QcStatus {
  if (!row || row.flags & FLAG_UNMEASURED) return 'unmeasured';
  return row.pass ? 'pass' : 'fail';
}

/**
 * Where the QC verdicts come from. `provisional`: the live/Discover statistics of the session so far, while
 * Extract's QC has yet to land or after it failed (they read low and a few late-born cells fail that pass
 * later). `extract`: Extract's QC of the whole recording. `discover`: a run with no Extract (a Discover-only
 * recording, a live stream) that has ended; Discover's traces are all it will have, so its QC is final.
 * Persisted: an export writes it as `meta_json.qc_basis` and the run record as `qc_basis`.
 */
export type QcBasis = 'provisional' | 'extract' | 'discover';

export interface QcBasisInput {
  /** Extract's QC for the current session has replaced the live snapshot. */
  extractQcLanded: boolean;
  /** The run will have an Extract (a recording with the Extract stage on); false for Discover-only and live. */
  extractExpected: boolean;
  /** The Discover/live run has ended. */
  ended: boolean;
}

/** Basis of the QC snapshot the cell store holds (`cells.qc()`). */
export function qcBasis(s: QcBasisInput): QcBasis {
  if (s.extractQcLanded) return 'extract';
  if (!s.extractExpected && s.ended) return 'discover';
  return 'provisional';
}

/**
 * Extract's QC of one Extract result. `pending`: computing. `landed`: it replaced the live snapshot.
 * `failed`: it threw (`error`). `none`: it finished without a snapshot, so the live one stays.
 */
export interface ExtractQcRun {
  /** The Extract result (`Pass2Result`) this QC is of; compared by identity. */
  of: object;
  state: 'pending' | 'landed' | 'failed' | 'none';
  /** Why it failed (`failed` only). */
  error?: string;
}

/** True while Extract's QC of `current` (the session's Extract result) has landed. */
export function extractQcLanded(run: ExtractQcRun | null, current: object | null): boolean {
  return current !== null && run !== null && run.of === current && run.state === 'landed';
}

/** Why Extract's QC of `current` failed (null: it did not, or it is of another result). */
export function extractQcError(run: ExtractQcRun | null, current: object | null): string | null {
  return current !== null && run?.of === current && run.state === 'failed'
    ? (run.error ?? 'unknown error')
    : null;
}

/**
 * What the manual export does about QC for the result it would write. `wait`: Extract's QC of that
 * result is computing, so the export is held (it would write the provisional verdicts). `failed`: it
 * failed, so the export writes the provisional verdicts and says so. `ready`: anything else (a result
 * whose QC landed or that has no Extract QC, such as a live or Discover-only result).
 */
export type ExportQcGate = { kind: 'ready' } | { kind: 'wait' } | { kind: 'failed'; error: string };

/** The export's QC gate (see `ExportQcGate`) for `exported`, the result the export would write. */
export function exportQcGate(run: ExtractQcRun | null, exported: object | null): ExportQcGate {
  if (exported === null || run === null || run.of !== exported) return { kind: 'ready' };
  if (run.state === 'pending') return { kind: 'wait' };
  if (run.state === 'failed') return { kind: 'failed', error: run.error ?? 'unknown error' };
  return { kind: 'ready' };
}

export const PROVISIONAL_NOTE = 'Live estimate from the session so far; final after Extract.';
/** The provisional note after Extract's QC failed: the live estimates stay. */
export const QC_FAILED_NOTE = "Extract's QC failed; these are the live estimates of the session.";
/** The provisional note: `QC_FAILED_NOTE` after a failure (`error` non-null), else `PROVISIONAL_NOTE`. */
export function provisionalNote(error: string | null): string {
  return error === null ? PROVISIONAL_NOTE : QC_FAILED_NOTE;
}
export const PROVISIONAL_TITLE = 'provisional';
export const DISCOVER_NOTE = 'From Discover traces; this run has no Extract.';

/** Label of each status, as the summary and the status marks spell it. */
export const QC_STATUS_LABEL: Record<QcStatus, string> = {
  pass: 'pass',
  fail: 'fail',
  unmeasured: 'not measured',
};

/** Cells per status; `all` is their sum. */
export type QcCounts = Record<QcStatus, number> & { all: number };

/** Count `rows` by status. */
export function qcCounts(rows: readonly CellQcRow[]): QcCounts {
  const c: QcCounts = { all: 0, pass: 0, fail: 0, unmeasured: 0 };
  for (const r of rows) {
    c.all++;
    c[qcStatus(r)]++;
  }
  return c;
}

/** The QC table's filter: every cell, or one status. */
export type QcFilter = 'all' | QcStatus;

/** `rows` kept by `filter` (in their order). */
export function filterRows(rows: readonly CellQcRow[], filter: QcFilter): readonly CellQcRow[] {
  return filter === 'all' ? rows : rows.filter((r) => qcStatus(r) === filter);
}

/**
 * Why a measured cell is flagged, as short words joined by ", " (empty when
 * nothing is flagged): the failing rules first (low SNR, likely duplicate),
 * then the cautions that do not change pass/fail (the stronger member of a
 * correlated pair, a trace that follows motion).
 */
export function qcReason(row: CellQcRow): string {
  if (row.flags & FLAG_UNMEASURED) return '';
  const out: string[] = [];
  if (row.flags & FLAG_LOW_SNR) out.push('low SNR');
  if (row.flags & FLAG_LIKELY_DUPLICATE) out.push('duplicate?');
  else if (row.flags & FLAG_CORRELATED_PAIR) out.push('pair');
  if (followsMotion(row)) out.push('motion');
  return out.join(', ');
}

/**
 * Up to `n` measured cells with the highest peak SNR, largest first (ties by
 * id); cells without a finite SNR are left out.
 */
export function topBySnr(rows: readonly CellQcRow[], n: number): CellQcRow[] {
  return rows
    .filter((r) => qcStatus(r) !== 'unmeasured' && Number.isFinite(r.peakSnr))
    .sort((a, b) => b.peakSnr - a.peakSnr || a.id - b.id)
    .slice(0, Math.max(0, n));
}

/**
 * Which frames a row's peak SNR (and low-SNR flag) was measured on, for its
 * tooltip; empty for an unmeasured row.
 */
export function snrSpanText(row: CellQcRow | undefined): string {
  if (!row || row.flags & FLAG_UNMEASURED) return '';
  const s = row.snrSpan;
  const frames = (a: number, b: number) =>
    `frames ${a.toLocaleString('en-US')}–${(b - 1).toLocaleString('en-US')}`;
  if (s?.scope === 'live')
    return `Measured on the session so far, ${frames(s.start, s.end)} (Discover traces); it settles when Extract finishes.`;
  if (s?.scope === 'session') return `Measured on ${frames(s.start, s.end)} (Extract traces).`;
  return "Measured on the QC monitor's last 60 s of Discover traces.";
}

/** Peak SNR bar range: log scale, 1 to 100 noise units. */
export const SNR_BAR = { min: 1, max: 100, scale: 'log' } as const;

/** Metrics with a display spec. */
export type QcMetricKey =
  | 'peakSnr'
  | 'maxNeighbourR'
  | 'motionR2'
  | 'projR'
  | 'vif'
  | 'maxOverlap'
  | 'fpError'
  | 'eventRate';

/** How one metric is drawn: a bullet bar on a fixed range with an optional threshold tick, or a figure. */
export interface QcMetricSpec {
  key: QcMetricKey;
  /** Visible label. */
  label: string;
  /** Explanation (tooltip and "?" text). */
  help: string;
  /** Fixed bar range; absent for a metric with no absolute scale (drawn as a figure only). */
  range?: { min: number; max: number; scale?: 'linear' | 'log' };
  /** The rule's threshold, drawn as a tick; absent when no threshold separates good from bad. */
  threshold?: number;
  /** The threshold as the legend reads it ("pass ≥ 5"); present with `threshold`. */
  thresholdText?: string;
  /** Decimals of the figure. */
  digits: number;
  /** Unit after the figure. */
  unit?: string;
}

/** Every metric's display spec, in the order the Cell tab lists them. */
export const QC_METRICS: readonly QcMetricSpec[] = [
  {
    key: 'peakSnr',
    label: 'Peak SNR',
    help: `Peak SNR in noise units, on a log scale from ${SNR_BAR.min} to ${SNR_BAR.max}. Pass needs at least ${MIN_SNR} (the tick).`,
    range: SNR_BAR,
    threshold: MIN_SNR,
    thresholdText: `pass ≥ ${MIN_SNR}`,
    digits: 1,
  },
  {
    key: 'maxNeighbourR',
    label: 'Neighbour r',
    help: `Largest trace correlation with an overlapping neighbour. Above ${PAIR_R} (the tick) the two are a pair; the weaker one is flagged a likely duplicate.`,
    range: { min: 0, max: 1 },
    threshold: PAIR_R,
    thresholdText: `pair > ${PAIR_R}`,
    digits: 2,
  },
  {
    key: 'motionR2',
    label: 'Motion R²',
    help: `Cross-validated R² of the trace on the frame's rigid shift. Above ${MOTION_R2_FLAG} (the tick) the trace follows motion: a flag only, pass/fail is unchanged. Negative values sit at the left end.`,
    range: { min: 0, max: 1 },
    threshold: MOTION_R2_FLAG,
    thresholdText: `flag > ${MOTION_R2_FLAG}`,
    digits: 2,
  },
  {
    key: 'projR',
    label: 'Trace fidelity',
    help: 'Trace vs its own footprint projection (proj r); low = neighbours take its light. A validated score with no threshold.',
    range: { min: METRIC_SCALE.projR.lo, max: METRIC_SCALE.projR.hi },
    digits: 2,
  },
  {
    key: 'vif',
    label: 'Crosstalk (vif)',
    help: 'Variance inflation from overlapping footprints: 1 = none. Expected crosstalk, no threshold.',
    range: { min: METRIC_SCALE.vif.lo, max: METRIC_SCALE.vif.hi },
    digits: 2,
  },
  {
    key: 'maxOverlap',
    label: 'Max overlap',
    help: 'Largest normalised footprint overlap with a neighbour. No threshold.',
    range: { min: 0, max: 1 },
    digits: 2,
  },
  {
    key: 'fpError',
    label: 'Footprint error',
    help: 'Footprint mismatch, relative only: it has no absolute scale and no threshold, so it is a figure, not a bar.',
    digits: 2,
  },
  {
    key: 'eventRate',
    label: 'Events',
    help: 'Events per minute. Descriptive only.',
    digits: 1,
    unit: '/min',
  },
];

/** The spec of one metric. */
export function qcMetric(key: QcMetricKey): QcMetricSpec {
  const m = QC_METRICS.find((x) => x.key === key);
  if (!m) throw new Error(`no QC metric ${key}`);
  return m;
}

/** A metric's figure with its spec's decimals, or null when not measured (drawn as a grey dash). */
export function metricText(spec: QcMetricSpec, v: number | undefined): string | null {
  return v === undefined || !Number.isFinite(v) ? null : v.toFixed(spec.digits);
}

/** The tooltip of a metric's threshold tick: the rule's value, spelled out. */
export function thresholdTitle(spec: QcMetricSpec): string | undefined {
  return spec.thresholdText === undefined ? undefined : `Threshold, ${spec.thresholdText}`;
}

/** The median of one metric over the measured cells, and how many cells it is over. */
export interface QcMedian {
  value: number;
  n: number;
  /** Tooltip, e.g. "median of 40 cells: 18.3". */
  title: string;
}

/**
 * The median of `key` over the measured cells of `rows` (unmeasured and
 * non-finite values left out); null when no cell has one. Meant to be computed
 * once per QC snapshot, not per row.
 */
export function qcMedian(
  rows: readonly CellQcRow[],
  key: QcMetricKey,
  digits = qcMetric(key).digits,
): QcMedian | null {
  const v: number[] = [];
  for (const r of rows) {
    if (r.flags & FLAG_UNMEASURED) continue;
    const x = r[key as keyof CellQcRow] as number;
    if (Number.isFinite(x)) v.push(x);
  }
  if (v.length === 0) return null;
  v.sort((a, b) => a - b);
  const m = v.length >> 1;
  const value = v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  return {
    value,
    n: v.length,
    title: `median of ${v.length} cell${v.length === 1 ? '' : 's'}: ${value.toFixed(digits)}`,
  };
}
