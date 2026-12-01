/**
 * What the auROC views show, as pure functions of the results: counts per comparison, the auROC
 * distribution and a cell's activity split by state. Display only: no statistic is computed here
 * (the summaries of a cell's activity are descriptive and do not enter any test).
 */
import { aurocCellCount, type AurocComparisonResult, type AurocResults } from './auroc-results.ts';
import { quantile } from './place-view-model.ts';

/** Counts of one comparison at significance level `alpha`. */
export interface ComparisonSummary {
  name: string;
  defined: boolean;
  cells: number;
  /** Cells higher in the first group, lower, and neither (corrected p below alpha). */
  higher: number;
  lower: number;
  neither: number;
}

/** The counts of `c`. */
export function summarizeComparison(c: AurocComparisonResult): ComparisonSummary {
  let higher = 0;
  let lower = 0;
  for (const v of c.selective) {
    if (v > 0) higher++;
    else if (v < 0) lower++;
  }
  const cells = c.auroc.length;
  return {
    name: c.name,
    defined: c.defined,
    cells,
    higher,
    lower,
    neither: cells - higher - lower,
  };
}

/** Counts of the finite auROC values in `bins` equal bins over [0, 1], split by the call. */
export function aurocHistogram(
  c: AurocComparisonResult,
  bins: number,
): { higher: number; lower: number; neither: number }[] {
  const out = Array.from({ length: bins }, () => ({ higher: 0, lower: 0, neither: 0 }));
  for (let i = 0; i < c.auroc.length; i++) {
    const v = c.auroc[i];
    if (!Number.isFinite(v)) continue;
    const b = out[Math.min(bins - 1, Math.max(0, Math.floor(v * bins)))];
    if (c.selective[i] > 0) b.higher++;
    else if (c.selective[i] < 0) b.lower++;
    else b.neither++;
  }
  return out;
}

/** A state's frames of a cell's activity: count, mean and quartiles. */
export interface StateSplit {
  name: string;
  n: number;
  mean: number;
  q25: number;
  median: number;
  q75: number;
}

/** A cell's activity (`row`, one value per neural frame) split by state, on the scored frames. */
export function splitByState(r: AurocResults, row: ArrayLike<number>): StateSplit[] {
  return r.stateNames.map((name, s) => {
    const v: number[] = [];
    for (let t = 0; t < r.nFrames; t++)
      if (r.scored[t] && r.member[s * r.nFrames + t] && Number.isFinite(row[t])) v.push(row[t]);
    const mean = v.length ? v.reduce((a, b) => a + b, 0) / v.length : Number.NaN;
    return {
      name,
      n: v.length,
      mean,
      q25: quantile(v, 0.25),
      median: quantile(v, 0.5),
      q75: quantile(v, 0.75),
    };
  });
}

/** Cells in order of decreasing distance of the auROC from 0.5 in comparison `c` (undefined cells last). */
export function cellsBySelectivity(r: AurocResults, c: number): number[] {
  const cmp = r.comparisons[c];
  const idx = Array.from({ length: aurocCellCount(r) }, (_, i) => i);
  const d = (i: number) => (Number.isFinite(cmp.auroc[i]) ? Math.abs(cmp.auroc[i] - 0.5) : -1);
  return idx.sort((a, b) => d(b) - d(a) || a - b);
}
