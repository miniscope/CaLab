/**
 * The auROC results as the app holds and writes them: the worker's reply (`AurocResults`), the
 * `cabana-auroc.npz` of a session (one row per comparison in every per-cell array) and the per-cell
 * CSV. Nothing here computes a statistic: every value comes from `crates/cabana`.
 */
import { parseNpz } from '@calab/io';
import { arraysNpz, csvNum, type NpzArray } from './npz-write.ts';

/** What the bout shuffle did (`null` under the shift nulls). */
export interface BoutShuffle {
  /** Bouts moved, and bouts left in place because fewer than half their samples were scored. */
  n_moved: number;
  n_fixed: number;
  /** The gap kept between moved bouts, in samples. */
  gap_samples: number;
  /** Surrogates in which a bout had to overlap another (scored frames too full of bouts). */
  n_overlapped: number;
}

/** What the speed-matched null kept (`null` under the circular shift). */
export interface SpeedMatch {
  acceptance_rate: number;
  n_candidates: number;
  n_distinct: number;
  /** Null when no behavior was matched. */
  balance_max: number | null;
  balance_mean: number | null;
  /** Behaviors whose speed the kept shifts match, and those not matched: too little scored time, or no shift matched them. */
  matched: string[];
  unmatched: string[];
  /** The fewest distinct shifts allowed; below it nothing is tested (absent in older records). */
  min_distinct?: number;
  too_few_shifts?: boolean;
}

/** One comparison's results, per cell in the row order of the activity. */
export interface AurocComparisonResult {
  /** `"<state> vs rest"` or `"<a> vs <b>"`. */
  name: string;
  nPos: number;
  nNeg: number;
  nPairs: number;
  /** Samples of the two groups left out on the comparison's behavior: bins partly in it and samples near its starts and ends (the guard). */
  nLeftOut: number;
  /** False when a group is too short: every value is `NaN`. */
  defined: boolean;
  nShuffles: number;
  /** Hash of the comparison's null plan, as a decimal string. */
  planHash: string;
  /** KS distance between the two groups' speeds, null when no speed was given. */
  speedKs: number | null;
  speedConfoundWarn: boolean;
  /** True when the speed-matched null could not match a group's speed: not tested. */
  speedUnmatched: boolean;
  auroc: Float64Array;
  p: Float64Array;
  pAdj: Float64Array;
  /** 1 higher in the state, -1 lower, 0 neither. */
  selective: Int8Array;
  /** Share of the compared pairs with equal values, information only (`NaN` in older runs). */
  tiedPairs: Float64Array;
  /** Mean and sample SD of the cell's null auROCs (`NaN` in older runs). */
  nullMean: Float64Array;
  nullSd: Float64Array;
  /**
   * `(|auROC − null mean| − sqrt(2/π)·null SD) / (1 − tied pairs)`: the selectivity size to
   * compare between groups whose event rates or bout counts differ (`NaN` in older runs).
   */
  correctedMagnitude: Float64Array;
}

/** What `crates/cabana` `auroc::analyze` returns for a session. */
export interface AurocResults {
  analysis: number;
  coreVersion: string;
  rngVersion: number;
  /** Frames per sample: 1, or the frames of a time bin. */
  framesPerBin: number;
  nSamples: number;
  /** Scored bins partly in a behavior; each is left out of that behavior's comparisons only. */
  nMixedDropped: number;
  /** Smallest shift of the null plans, in samples. */
  minShiftSamples: number;
  /** The smallest shift the run used, s, and why. */
  minShiftS: number;
  minShiftNote: string;
  /** The speed-matched null's summary; null under the circular shift. */
  speedMatch: SpeedMatch | null;
  /** The bout shuffle's summary; null under the shift nulls. */
  boutShuffle: BoutShuffle | null;
  comparisons: AurocComparisonResult[];
  /** State names, in state order. */
  stateNames: string[];
  /** Neural frames. */
  nFrames: number;
  /** `member[s * nFrames + t]` is 1 when state `s` holds at frame `t`. */
  member: Uint8Array;
  /** 1 where the frame is scored. */
  scored: Uint8Array;
}

/** Cells in `r`. */
export const aurocCellCount = (r: AurocResults): number => r.comparisons[0]?.auroc.length ?? 0;

/** The per-comparison facts a run record keeps (everything but the per-cell arrays). */
export interface AurocComparisonRecord {
  name: string;
  plan_hash: string;
  n_pos: number;
  n_neg: number;
  n_pairs: number;
  /** Absent in records written before per-behavior masks existed. */
  n_left_out?: number;
  defined: boolean;
  n_shuffles: number;
  speed_ks: number | null;
  speed_confound_warn: boolean;
  /** Absent in records written before the speed-matched null existed. */
  speed_unmatched?: boolean;
  /** Mean corrected magnitude over cells (null when none is defined; absent in older records). */
  mean_corrected_magnitude?: number | null;
}

/** What a written run's record gives back to its results (see {@link readAurocNpz}). */
export interface AurocRecordFields {
  analysis_id: number;
  core_version: string;
  rng_version: number;
  frames_per_bin: number;
  n_samples: number;
  n_mixed_dropped: number;
  min_shift_samples: number;
  /** Absent in records written before the shift rule existed. */
  min_shift_s?: number;
  min_shift_note?: string;
  /** Absent in records written before the speed-matched null existed. */
  speed_match?: SpeedMatch | null;
  /** Absent in records written before the bout shuffle existed. */
  bout_shuffle?: BoutShuffle | null;
  comparisons: AurocComparisonRecord[];
  states: { values: string[] };
}

/** The record entries of `r`'s comparisons. */
export function comparisonRecords(r: AurocResults): AurocComparisonRecord[] {
  return r.comparisons.map((c) => ({
    name: c.name,
    plan_hash: c.planHash,
    n_pos: c.nPos,
    n_neg: c.nNeg,
    n_pairs: c.nPairs,
    n_left_out: c.nLeftOut,
    defined: c.defined,
    n_shuffles: c.nShuffles,
    speed_ks: c.speedKs,
    speed_confound_warn: c.speedConfoundWarn,
    speed_unmatched: c.speedUnmatched,
    mean_corrected_magnitude: meanOf(c.correctedMagnitude),
  }));
}

/** The mean of the finite values of `v`; null without any. */
export function meanOf(v: ArrayLike<number>): number | null {
  let s = 0;
  let n = 0;
  for (let i = 0; i < v.length; i++)
    if (Number.isFinite(v[i])) {
      s += v[i];
      n++;
    }
  return n ? s / n : null;
}

/** The arrays of `cabana-auroc.npz`: comparison-major (`comparisons x cells`) per-cell arrays. */
export function aurocArrays(r: AurocResults, cellIds: Uint32Array): Record<string, NpzArray> {
  const nc = r.comparisons.length;
  const n = aurocCellCount(r);
  const stack = <T extends Float64Array | Int8Array>(pick: (c: AurocComparisonResult) => T) => {
    const out = new Float64Array(nc * n);
    r.comparisons.forEach((c, j) => out.set(pick(c), j * n));
    return out;
  };
  const sel = new Int32Array(nc * n);
  r.comparisons.forEach((c, j) => sel.set(c.selective, j * n));
  return {
    cell_ids: { data: cellIds, shape: [n] },
    auroc: { data: stack((c) => c.auroc), shape: [nc, n] },
    p: { data: stack((c) => c.p), shape: [nc, n] },
    p_adj: { data: stack((c) => c.pAdj), shape: [nc, n] },
    selective: { data: sel, shape: [nc, n] },
    tied_pairs: { data: stack((c) => c.tiedPairs), shape: [nc, n] },
    null_mean: { data: stack((c) => c.nullMean), shape: [nc, n] },
    null_sd: { data: stack((c) => c.nullSd), shape: [nc, n] },
    corrected_magnitude: { data: stack((c) => c.correctedMagnitude), shape: [nc, n] },
    state_member: {
      data: r.member,
      shape: [r.stateNames.length, r.nFrames],
    },
    scored: { data: r.scored, shape: [r.nFrames] },
    speed_ks: {
      data: Float64Array.from(r.comparisons.map((c) => c.speedKs ?? Number.NaN)),
      shape: [nc],
    },
  };
}

/** `cabana-auroc.npz` of one session. */
export const aurocNpz = (r: AurocResults, cellIds: Uint32Array): Uint8Array =>
  arraysNpz(aurocArrays(r, cellIds));

/**
 * One row per cell and comparison: id, comparison, auROC, p-values, the call, the tied pairs, the
 * null mean and SD, and the corrected magnitude.
 */
export function aurocCsv(r: AurocResults, cellIds: Uint32Array): string {
  const lines = [
    'cell_id,comparison,auroc,p,p_adj,selective,tied_pairs,null_mean,null_sd,corrected_magnitude',
  ];
  for (const c of r.comparisons)
    for (let i = 0; i < c.auroc.length; i++)
      lines.push(
        [
          cellIds[i],
          JSON.stringify(c.name),
          csvNum(c.auroc[i]),
          csvNum(c.p[i]),
          csvNum(c.pAdj[i]),
          c.selective[i],
          csvNum(c.tiedPairs[i]),
          csvNum(c.nullMean[i]),
          csvNum(c.nullSd[i]),
          csvNum(c.correctedMagnitude[i]),
        ].join(','),
      );
  return lines.join('\n') + '\n';
}

/** The results of a written run: its `cabana-auroc.npz` and the record of its run file. */
export function readAurocNpz(
  buffer: ArrayBuffer,
  record: AurocRecordFields,
): { results: AurocResults; cellIds: Uint32Array } {
  const npz = parseNpz(buffer);
  const get = (name: string) => {
    const a = npz.arrays[name];
    if (!a) throw new Error(`The results file has no "${name}" array.`);
    return a.data as ArrayLike<number>;
  };
  const cellIds = Uint32Array.from(get('cell_ids'));
  const n = cellIds.length;
  const [auroc, p, pAdj, selective] = ['auroc', 'p', 'p_adj', 'selective'].map(get);
  // Runs written before tied pairs, or the null moments, were reported lack those arrays.
  const optional = (name: string) => npz.arrays[name]?.data as ArrayLike<number> | undefined;
  const row = (a: ArrayLike<number> | undefined, j: number) =>
    a
      ? Float64Array.from(Array.from(a).slice(j * n, (j + 1) * n))
      : new Float64Array(n).fill(Number.NaN);
  const [tied, nullMean, nullSd, magnitude] = [
    'tied_pairs',
    'null_mean',
    'null_sd',
    'corrected_magnitude',
  ].map(optional);
  return {
    cellIds,
    results: {
      analysis: record.analysis_id,
      coreVersion: record.core_version,
      rngVersion: record.rng_version,
      framesPerBin: record.frames_per_bin,
      nSamples: record.n_samples,
      nMixedDropped: record.n_mixed_dropped,
      minShiftSamples: record.min_shift_samples,
      minShiftS: record.min_shift_s ?? Number.NaN,
      minShiftNote: record.min_shift_note ?? '',
      speedMatch: record.speed_match ?? null,
      boutShuffle: record.bout_shuffle ?? null,
      stateNames: record.states.values,
      nFrames: Array.from(get('scored')).length,
      member: Uint8Array.from(get('state_member')),
      scored: Uint8Array.from(get('scored')),
      comparisons: record.comparisons.map((c, j) => ({
        name: c.name,
        nPos: c.n_pos,
        nNeg: c.n_neg,
        nPairs: c.n_pairs,
        nLeftOut: c.n_left_out ?? 0,
        defined: c.defined,
        nShuffles: c.n_shuffles,
        planHash: c.plan_hash,
        speedKs: c.speed_ks,
        speedConfoundWarn: c.speed_confound_warn,
        speedUnmatched: c.speed_unmatched ?? false,
        auroc: Float64Array.from(Array.from(auroc).slice(j * n, (j + 1) * n)),
        p: Float64Array.from(Array.from(p).slice(j * n, (j + 1) * n)),
        pAdj: Float64Array.from(Array.from(pAdj).slice(j * n, (j + 1) * n)),
        selective: Int8Array.from(Array.from(selective).slice(j * n, (j + 1) * n)),
        tiedPairs: row(tied, j),
        nullMean: row(nullMean, j),
        nullSd: row(nullSd, j),
        correctedMagnitude: row(magnitude, j),
      })),
    },
  };
}
