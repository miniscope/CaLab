/**
 * The PETH results as the app holds and writes them: the worker's reply (`PethResults`), the
 * `cabana-peth.npz` of a session, the per-cell CSV and the curves CSV. Nothing here computes a
 * statistic: every value comes from `crates/cabana`.
 */
import { parseNpz } from '@calab/io';
import { arraysNpz, csvNum, type NpzArray } from './npz-write.ts';

/** What `crates/cabana` `peth::analyze` returns for one event set; curves are cells x bins. */
export interface PethResults {
  analysis: number;
  coreVersion: string;
  rngVersion: number;
  fsHz: number;
  nBins: number;
  /** Start of each curve bin relative to the event, s. */
  binTimesS: Float64Array;
  nEventsGiven: number;
  /** Events dropped: outside the recording, window past a session edge, overlapping the previous window. */
  nOutside: number;
  nEdge: number;
  nOverlap: number;
  /** Epochs or label runs shorter than the shortest epoch (no event). */
  nShort: number;
  /** Epochs or label runs that started less than `peth.min_gap_s` after the previous one ended (no event). */
  nClose: number;
  /** Neural frames of the analyzed events. */
  eventFrames: Uint32Array;
  enoughEvents: boolean;
  minShiftFrames: number;
  /** The smallest shift the run used, s, and why. */
  minShiftS: number;
  minShiftNote: string;
  nShuffles: number;
  planHash: string;
  /** Strict period of the events, s; NaN when they are not periodic. */
  periodS: number;
  /** Gap between the baseline window's end and the response window's start, s (0: adjacent). */
  baselineGapS: number;
  response: Float64Array;
  responseT: Float64Array;
  responseP: Float64Array;
  responsePAdj: Float64Array;
  responsive: Uint8Array;
  responseNullMean: Float64Array;
  responseNullSd: Float64Array;
  /**
   * `(R − B) / (R + B)` of the event-averaged response and baseline means, in [−1, 1]: the
   * relative response size to compare between groups (NaN on a trace and in older runs).
   */
  modulationIndex: Float64Array;
  /** Cells x events. */
  trialDiffs: Float64Array;
  curve: Float64Array;
  curveSem: Float64Array;
  nullMean: Float64Array;
  bandLo: Float64Array;
  bandHi: Float64Array;
  /** Per cell, in standard errors: the curve leaves `+-simThreshold * curveSem` somewhere after the event under the null with probability alpha. */
  simThreshold: Float64Array;
  /** Per cell, s; NaN: none. */
  latencyS: Float64Array;
  latencySign: Int8Array;
}

/** Cells in `r`. */
export const pethCellCount = (r: PethResults): number => r.response.length;

/** Events analyzed. */
export const pethEventCount = (r: PethResults): number => r.eventFrames.length;

/** One cell's curve, band or latency row out of a cells x bins array (a view). */
export const curveOf = (r: PethResults, all: Float64Array, cell: number): Float64Array =>
  all.subarray(cell * r.nBins, (cell + 1) * r.nBins);

/** One cell's per-event differences (a view). */
export function trialsOf(r: PethResults, cell: number): Float64Array {
  const e = pethEventCount(r);
  return r.trialDiffs.subarray(cell * e, (cell + 1) * e);
}

/** What a written run's record gives back to its results (see {@link readPethNpz}). */
export interface PethRecordFields {
  analysis_id: number;
  core_version: string;
  rng_version: number;
  fs_hz: number;
  n_events_given: number;
  n_outside: number;
  n_edge: number;
  n_overlap: number;
  n_short: number;
  /** Absent in records written before the gap rule existed. */
  n_close?: number;
  enough_events: boolean;
  min_shift_frames: number;
  /** Absent in records written before the shift rule existed. */
  min_shift_s?: number;
  min_shift_note?: string;
  n_shuffles: number;
  plan_hash: string;
  period_s: number | null;
  baseline_gap_s: number;
}

/** The arrays of `cabana-peth.npz`. */
export function pethArrays(r: PethResults, cellIds: Uint32Array): Record<string, NpzArray> {
  const n = pethCellCount(r);
  const e = pethEventCount(r);
  const f = (d: Float64Array) => ({ data: d, shape: [n] });
  const c = (d: Float64Array) => ({ data: d, shape: [n, r.nBins] });
  return {
    cell_ids: { data: cellIds, shape: [n] },
    response: f(r.response),
    response_t: f(r.responseT),
    response_p: f(r.responseP),
    response_p_adj: f(r.responsePAdj),
    responsive: { data: r.responsive, shape: [n] },
    response_null_mean: f(r.responseNullMean),
    response_null_sd: f(r.responseNullSd),
    modulation_index: f(r.modulationIndex),
    sim_threshold: f(r.simThreshold),
    latency_s: f(r.latencyS),
    latency_sign: { data: Int32Array.from(r.latencySign), shape: [n] },
    bin_times_s: { data: r.binTimesS, shape: [r.nBins] },
    event_frames: { data: r.eventFrames, shape: [e] },
    trial_diffs: { data: r.trialDiffs, shape: [n, e] },
    curve: c(r.curve),
    curve_sem: c(r.curveSem),
    null_mean: c(r.nullMean),
    band_lo: c(r.bandLo),
    band_hi: c(r.bandHi),
  };
}

/** `cabana-peth.npz` of one session's event set. */
export const pethNpz = (r: PethResults, cellIds: Uint32Array): Uint8Array =>
  arraysNpz(pethArrays(r, cellIds));

/**
 * One row per cell: id, response, studentized response, p-values of the tested statistic, the
 * call, the latency and the modulation index.
 */
export function pethCsv(r: PethResults, cellIds: Uint32Array): string {
  const lines = [
    'cell_id,response,response_t,p,p_adj,responsive,latency_s,latency_sign,modulation_index',
  ];
  for (let i = 0; i < pethCellCount(r); i++)
    lines.push(
      [
        cellIds[i],
        csvNum(r.response[i]),
        csvNum(r.responseT[i]),
        csvNum(r.responseP[i]),
        csvNum(r.responsePAdj[i]),
        r.responsive[i],
        csvNum(r.latencyS[i]),
        r.latencySign[i],
        csvNum(r.modulationIndex[i]),
      ].join(','),
    );
  return lines.join('\n') + '\n';
}

/** Every cell's curve with its SEM and null band: one row per cell and bin. */
export function pethCurvesCsv(r: PethResults, cellIds: Uint32Array): string {
  const lines = ['cell_id,time_s,curve,sem,null_mean,band_lo,band_hi'];
  for (let i = 0; i < pethCellCount(r); i++)
    for (let b = 0; b < r.nBins; b++) {
      const k = i * r.nBins + b;
      lines.push(
        [
          cellIds[i],
          r.binTimesS[b],
          csvNum(r.curve[k]),
          csvNum(r.curveSem[k]),
          csvNum(r.nullMean[k]),
          csvNum(r.bandLo[k]),
          csvNum(r.bandHi[k]),
        ].join(','),
      );
    }
  return lines.join('\n') + '\n';
}

/** The results of a written run: its `cabana-peth.npz` and the record of its run file. */
export function readPethNpz(
  buffer: ArrayBuffer,
  record: PethRecordFields,
): { results: PethResults; cellIds: Uint32Array } {
  const npz = parseNpz(buffer);
  const get = (name: string) => {
    const a = npz.arrays[name];
    if (!a) throw new Error(`The results file has no "${name}" array.`);
    return a.data as ArrayLike<number>;
  };
  const f64 = (n: string) => Float64Array.from(get(n));
  const binTimesS = f64('bin_times_s');
  return {
    cellIds: Uint32Array.from(get('cell_ids')),
    results: {
      analysis: record.analysis_id,
      coreVersion: record.core_version,
      rngVersion: record.rng_version,
      fsHz: record.fs_hz,
      nBins: binTimesS.length,
      binTimesS,
      nEventsGiven: record.n_events_given,
      nOutside: record.n_outside,
      nEdge: record.n_edge,
      nOverlap: record.n_overlap,
      nShort: record.n_short,
      nClose: record.n_close ?? 0,
      eventFrames: Uint32Array.from(get('event_frames')),
      enoughEvents: record.enough_events,
      minShiftFrames: record.min_shift_frames,
      minShiftS: record.min_shift_s ?? Number.NaN,
      minShiftNote: record.min_shift_note ?? '',
      nShuffles: record.n_shuffles,
      planHash: record.plan_hash,
      periodS: record.period_s ?? Number.NaN,
      baselineGapS: record.baseline_gap_s,
      response: f64('response'),
      responseT: f64('response_t'),
      responseP: f64('response_p'),
      responsePAdj: f64('response_p_adj'),
      responsive: Uint8Array.from(get('responsive')),
      responseNullMean: f64('response_null_mean'),
      responseNullSd: f64('response_null_sd'),
      // Runs written before the modulation index was reported have no such array.
      modulationIndex: npz.arrays.modulation_index
        ? f64('modulation_index')
        : new Float64Array(get('response').length).fill(Number.NaN),
      trialDiffs: f64('trial_diffs'),
      curve: f64('curve'),
      curveSem: f64('curve_sem'),
      nullMean: f64('null_mean'),
      bandLo: f64('band_lo'),
      bandHi: f64('band_hi'),
      simThreshold: f64('sim_threshold'),
      latencyS: f64('latency_s'),
      latencySign: Int8Array.from(get('latency_sign')),
    },
  };
}
