/**
 * What the session views (the Sessions tab, the session strip, the kernel panel by session and the
 * trace inspector's session strip) show of a run over several sessions. Display only: every value
 * is read from results the run already made, and nothing here feeds a solve or a saved file.
 */
import { viridisCss } from '@calab/ui/palette';
import { median } from './math-utils.ts';
import { alphaRatioMedians } from './project-run.ts';
import { robustSpread, type SubsetKernelMedian } from './session-check.ts';
import type { SessionSpan } from './session-store.ts';
import type { TraceResultEntry } from './iteration-store.ts';

/**
 * Activity axis, events per cell per minute (log): 1/min to 1000/min (about 0.02 to 17 per
 * second), wide enough for sparse and busy recordings without rescaling to the data.
 */
export const ACTIVITY_RANGE = { min: 1, max: 1000, scale: 'log' } as const;

/** Tau decay axis, as a fraction of the pooled tau decay. */
export const TAU_RELATIVE_RANGE = { min: 0.5, max: 1.5 } as const;

/** Alpha-ratio axis (a session's alpha over the cell's own median alpha), log. */
export const ALPHA_RATIO_RANGE = { min: 0.5, max: 2, scale: 'log' } as const;

/**
 * The colour of session `k` of `n`: one ordinal ramp (viridis between 0.2 and 0.8, so both ends
 * read on light and dark backgrounds), the same in every session view.
 */
export function sessionColor(k: number, n: number): string {
  return viridisCss(n > 1 ? 0.2 + (0.6 * k) / (n - 1) : 0.5);
}

/** The final-pass result of each cell (`subsetIdx` -1) among `results`, by cell index. */
export function finalResults(
  results: ReadonlyMap<number, TraceResultEntry>,
): Map<number, TraceResultEntry> {
  const out = new Map<number, TraceResultEntry>();
  for (const [c, r] of results) if (r.subsetIdx === -1) out.set(c, r);
  return out;
}

/** Whether cell result `r` was solved in session `k` of `spans` (it spans every frame). */
function solvedIn(r: TraceResultEntry, spans: readonly SessionSpan[], k: number): boolean {
  const total = spans.reduce((a, s) => a + s.frames, 0);
  if (r.sCounts.length !== total) return false;
  return r.sessions ? r.sessions[k] != null : true;
}

/**
 * Per session, the events of the cells solved there per cell per minute of the session (null: no
 * cell solved there, or the session's rate is unknown).
 */
export function sessionActivity(
  finals: ReadonlyMap<number, TraceResultEntry>,
  spans: readonly SessionSpan[],
): (number | null)[] {
  return spans.map((span, k) => {
    if (!(span.fs > 0) || span.frames === 0) return null;
    let events = 0;
    let cells = 0;
    for (const r of finals.values()) {
      if (!solvedIn(r, spans, k)) continue;
      const end = span.start + span.frames;
      for (let t = span.start; t < end; t++) events += r.sCounts[t];
      cells++;
    }
    if (cells === 0) return null;
    return events / cells / (span.frames / span.fs / 60);
  });
}

/**
 * Per session, the median over cells of the cell's alpha there over the median of its own alphas
 * (`alphaRatioMedians` over the final results; null: no cell solved there).
 */
export function sessionAlphaRatios(
  finals: ReadonlyMap<number, TraceResultEntry>,
  nCells: number,
  nSessions: number,
): (number | null)[] {
  const rows = Array.from({ length: nSessions }, () => ({
    alpha: new Float32Array(nCells).fill(NaN),
  }));
  for (const [c, r] of finals) {
    if (!r.sessions || c >= nCells) continue;
    r.sessions.forEach((fit, k) => {
      if (fit && k < nSessions) rows[k].alpha[c] = fit.alpha;
    });
  }
  return alphaRatioMedians(rows);
}

/**
 * One cell's alpha in each session over the median of its alphas in the sessions it was solved in
 * (null where it was not solved, or every entry null without per-session fits).
 */
export function cellAlphaRatios(r: TraceResultEntry): (number | null)[] {
  if (!r.sessions) return [];
  const own = r.sessions.flatMap((f) =>
    f && Number.isFinite(f.alpha) && f.alpha > 0 ? [f.alpha] : [],
  );
  if (own.length === 0) return r.sessions.map(() => null);
  const m = median(own);
  return r.sessions.map((f) => (f && Number.isFinite(f.alpha) && f.alpha > 0 ? f.alpha / m : null));
}

/** Rows of session `span` that pass cala's QC there (all `cells` when the table has no QC mask). */
export function qcPassCount(span: SessionSpan, cells: number): number {
  if (!span.kernelRows) return cells;
  let n = 0;
  for (let c = 0; c < cells && c < span.kernelRows.length; c++) if (span.kernelRows[c] === 1) n++;
  return n;
}

/** One session's tau decay over its own subsets (seconds). */
export interface SessionTauSpread {
  /** Subsets of the session with a trustworthy fit in the check window. */
  subsets: number;
  /** Median of its subsets' tau decay; null without subsets. */
  median: number | null;
  /** 1.4826 x MAD of its subsets' tau decay; null with fewer than 2 subsets. */
  spread: number | null;
}

/** Per session, the median and robust spread of its subsets' tau decay. */
export function sessionTauSpreads(
  perSubset: readonly SubsetKernelMedian[],
  nSessions: number,
): SessionTauSpread[] {
  return Array.from({ length: nSessions }, (_, s) => {
    const v = perSubset.filter((p) => p.session === s).map((p) => p.tau_decay);
    return {
      subsets: v.length,
      median: v.length > 0 ? median(v) : null,
      spread: robustSpread(v),
    };
  });
}

/**
 * The pointwise median of peak-normalized free kernels `curves` (each scaled so its maximum is 1),
 * over the longest of them; samples a curve lacks are left out. Empty for no curves.
 */
export function medianKernel(curves: readonly ArrayLike<number>[]): number[] {
  const len = Math.max(0, ...curves.map((c) => c.length));
  const norm = curves.map((c) => {
    let peak = 0;
    for (let i = 0; i < c.length; i++) if (c[i] > peak) peak = c[i];
    return peak > 0 ? Array.from(c, (v) => v / peak) : null;
  });
  const out: number[] = [];
  for (let i = 0; i < len; i++) {
    const v = norm.flatMap((c) => (c && i < c.length ? [c[i]] : []));
    out.push(v.length > 0 ? median(v) : NaN);
  }
  return out;
}

/** The short name of session stream `ref` (`<session>/<stream>`): its session part. */
export function sessionLabel(ref: string): string {
  const slash = ref.lastIndexOf('/');
  return slash > 0 ? ref.slice(0, slash) : ref;
}

/**
 * Where each session sits on a start-time axis, in [0, 1]: by its true start when every start is
 * known and they are not all equal (so days or weeks apart show as such), else evenly by order.
 */
export function sessionAxisPositions(starts: readonly (Date | null)[]): {
  pos: number[];
  byTime: boolean;
} {
  const n = starts.length;
  const even = starts.map((_, k) => (n > 1 ? k / (n - 1) : 0.5));
  if (n < 2 || starts.some((d) => d === null)) return { pos: even, byTime: false };
  const t = starts.map((d) => d!.getTime());
  const lo = Math.min(...t);
  const hi = Math.max(...t);
  if (!(hi > lo)) return { pos: even, byTime: false };
  return { pos: t.map((v) => (v - lo) / (hi - lo)), byTime: true };
}

/** Tick text for session starts: the time of day when all fall on one day, else day and time. */
export function sessionStartLabels(starts: readonly (Date | null)[]): (string | null)[] {
  const known = starts.filter((d): d is Date => d !== null);
  const oneDay = known.every((d) => d.toDateString() === known[0]?.toDateString());
  const hm = (d: Date) =>
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return starts.map((d) =>
    d === null
      ? null
      : oneDay
        ? hm(d)
        : `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${hm(d)}`,
  );
}

/** A session start as a Date, or null when unknown or unreadable. */
export function sessionStartDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}
