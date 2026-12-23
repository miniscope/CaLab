/**
 * The place-cell results as the app holds and writes them: the worker's reply
 * (`PlaceResults`), the `cabana-results.npz` of a session (the same keys `calab.cabana`
 * writes headless, plus the rate maps), the per-cell CSV and the run record.
 *
 * Nothing here computes a statistic: every value comes from `crates/cabana`.
 */
import { parseNpz, writeNpy, zipFiles } from '@calab/io';

/** One place field of one cell. */
export interface PlaceFieldRow {
  cell: number;
  areaCm2: number;
  peakRate: number;
  centerXCm: number;
  centerYCm: number;
}

/** What `crates/cabana` `place::analyze` returns, per cell in the row order of the activity. */
export interface PlaceResults {
  /** The analysis id that keyed the null plan. */
  analysis: number;
  /** The core's version and the random stream layout version the run used. */
  coreVersion: string;
  rngVersion: number;
  sigmaCm: number;
  /** One line on how the smoothing width was set. */
  smoothNote: string;
  binCm: number;
  /** Bins of the grid along x and y; a map is `gridNy` rows of `gridNx`. */
  gridNx: number;
  gridNy: number;
  minShiftFrames: number;
  /** The smallest shift the run used, s, and why. */
  minShiftS: number;
  minShiftNote: string;
  nShuffles: number;
  /** Hash of the null plan, as the decimal string the run record keeps. */
  planHash: string;
  /** Cells with a non-finite sample (statistics `NaN`). */
  cellsNonfinite: number;
  information: Float64Array;
  informationP: Float64Array;
  informationPAdj: Float64Array;
  stability: Float64Array;
  stabilityP: Float64Array;
  stabilityPAdj: Float64Array;
  /** Field test: mean rate inside the place fields over the mean rate outside (NaN without a field). */
  fieldRatio: Float64Array;
  fieldP: Float64Array;
  fieldPAdj: Float64Array;
  /**
   * Each statistic minus the mean of its null: the values to compare between groups, since
   * information rises with the number of events alone (NaN in runs written before them).
   */
  informationBiasCorrected: Float64Array;
  stabilityBiasCorrected: Float64Array;
  fieldBiasCorrected: Float64Array;
  /** Frames that count (moving, in a bin of the grid); NaN in older runs. */
  nFramesUsed: number;
  /** Per cell, the counted frames with neural signal above 0 (NaN in older runs). */
  nEventsUsed: Float64Array;
  isPlace: Uint8Array;
  nFields: Uint32Array;
  fields: PlaceFieldRow[];
  /** Seconds in each bin (`gridNx * gridNy`). */
  occupancyS: Float64Array;
  /** Rate maps, cells x bins, activity per second; NaN at invalid bins. */
  rateMaps: Float64Array;
  rateMapsA: Float64Array;
  rateMapsB: Float64Array;
}

/** Number of cells in `r`. */
export function cellCount(r: PlaceResults): number {
  return r.isPlace.length;
}

/** Bins per map. */
export function binCount(r: PlaceResults): number {
  return r.gridNx * r.gridNy;
}

/** The map of `cell` out of one of the cells x bins arrays (a view, not a copy). */
export function mapOf(r: PlaceResults, all: Float64Array, cell: number): Float64Array {
  const nb = binCount(r);
  return all.subarray(cell * nb, (cell + 1) * nb);
}

/** The fields of `cell`. */
export function fieldsOf(r: PlaceResults, cell: number): PlaceFieldRow[] {
  return r.fields.filter((f) => f.cell === cell);
}

/** Fields flattened as the WASM getter returns them (`[cell, area, peak, cx, cy]` per field). */
export function parseFields(flat: ArrayLike<number>): PlaceFieldRow[] {
  const out: PlaceFieldRow[] = [];
  for (let i = 0; i + 4 < flat.length; i += 5)
    out.push({
      cell: flat[i],
      areaCm2: flat[i + 1],
      peakRate: flat[i + 2],
      centerXCm: flat[i + 3],
      centerYCm: flat[i + 4],
    });
  return out;
}

/** The arrays of `cabana-results.npz` (names are the `calab.cabana` ones; the maps are extra). */
export function resultsArrays(
  r: PlaceResults,
  cellIds: Uint32Array,
): Record<string, { data: Float64Array | Uint32Array | Uint8Array | Int32Array; shape: number[] }> {
  const n = cellCount(r);
  const f = (d: Float64Array) => ({ data: d, shape: [n] });
  return {
    cell_ids: { data: cellIds, shape: [n] },
    information: f(r.information),
    information_p: f(r.informationP),
    information_p_adj: f(r.informationPAdj),
    stability: f(r.stability),
    stability_p: f(r.stabilityP),
    stability_p_adj: f(r.stabilityPAdj),
    field_ratio: f(r.fieldRatio),
    field_p: f(r.fieldP),
    field_p_adj: f(r.fieldPAdj),
    information_bias_corrected: f(r.informationBiasCorrected),
    stability_bias_corrected: f(r.stabilityBiasCorrected),
    field_bias_corrected: f(r.fieldBiasCorrected),
    n_events_used: f(r.nEventsUsed),
    is_place: { data: r.isPlace, shape: [n] },
    n_fields: { data: r.nFields, shape: [n] },
    rate_maps: { data: r.rateMaps, shape: [n, r.gridNy, r.gridNx] },
    rate_maps_a: { data: r.rateMapsA, shape: [n, r.gridNy, r.gridNx] },
    rate_maps_b: { data: r.rateMapsB, shape: [n, r.gridNy, r.gridNx] },
    fields: {
      data: Float64Array.from(
        r.fields.flatMap((f) => [f.cell, f.areaCm2, f.peakRate, f.centerXCm, f.centerYCm]),
      ),
      shape: [r.fields.length, 5],
    },
    occupancy_s: { data: r.occupancyS, shape: [r.gridNy, r.gridNx] },
    grid: { data: Int32Array.of(r.gridNx, r.gridNy), shape: [2] },
    bin_cm: { data: Float64Array.of(r.binCm), shape: [1] },
  };
}

/** `cabana-results.npz` of one session: an uncompressed zip of `.npy` arrays, as `np.savez` writes. */
export function resultsNpz(r: PlaceResults, cellIds: Uint32Array): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const [name, { data, shape }] of Object.entries(resultsArrays(r, cellIds)))
    files[`${name}.npy`] = new Uint8Array(writeNpy(data, shape));
  return new Uint8Array(zipFiles(files, { level: 0 }));
}

const num = (v: number): string => (Number.isFinite(v) ? String(v) : '');

/**
 * One row per cell: id, statistics, p-values, the bias-corrected values (statistic minus its
 * null mean), the events used, the call and the number of fields.
 */
export function resultsCsv(r: PlaceResults, cellIds: Uint32Array): string {
  const head = [
    'cell_id',
    'information_bits',
    'information_p',
    'information_p_adj',
    'stability',
    'stability_p',
    'stability_p_adj',
    'field_ratio',
    'field_p',
    'field_p_adj',
    'information_bias_corrected',
    'stability_bias_corrected',
    'field_bias_corrected',
    'n_events_used',
    'n_fields',
    'is_place',
  ];
  const lines = [head.join(',')];
  for (let c = 0; c < cellCount(r); c++)
    lines.push(
      [
        cellIds[c],
        num(r.information[c]),
        num(r.informationP[c]),
        num(r.informationPAdj[c]),
        num(r.stability[c]),
        num(r.stabilityP[c]),
        num(r.stabilityPAdj[c]),
        num(r.fieldRatio[c]),
        num(r.fieldP[c]),
        num(r.fieldPAdj[c]),
        num(r.informationBiasCorrected[c]),
        num(r.stabilityBiasCorrected[c]),
        num(r.fieldBiasCorrected[c]),
        num(r.nEventsUsed[c]),
        r.nFields[c],
        r.isPlace[c] ? 1 : 0,
      ].join(','),
    );
  return lines.join('\n') + '\n';
}

/** The fields table of the run: one row per place field. */
export function fieldsCsv(r: PlaceResults, cellIds: Uint32Array): string {
  const lines = ['cell_id,area_cm2,peak_rate,center_x_cm,center_y_cm'];
  for (const f of r.fields)
    lines.push(
      [cellIds[f.cell], f.areaCm2, f.peakRate, f.centerXCm, f.centerYCm].map(String).join(','),
    );
  return lines.join('\n') + '\n';
}

/** What a run's record keeps of the results that the arrays do not. */
export interface PlaceRecordFields {
  analysis_id: number;
  core_version: string;
  rng_version: number;
  plan_hash: string;
  n_shuffles: number;
  min_shift_frames: number;
  /** Absent in records written before the shift rule existed. */
  min_shift_s?: number;
  min_shift_note?: string;
  sigma_cm: number;
  /** Absent in records written before the smoothing rule existed. */
  smooth_note?: string;
  cells_nonfinite: number;
  /** Absent in records written before the events and frames used were reported. */
  n_frames_used?: number;
}

/**
 * The results of a written run: its `cabana-results.npz` and the record of its run file. Throws
 * with a sentence when an array is missing (a file written by another version).
 */
export function readResultsNpz(
  buffer: ArrayBuffer,
  record: PlaceRecordFields,
): { results: PlaceResults; cellIds: Uint32Array } {
  const npz = parseNpz(buffer);
  const get = (name: string) => {
    const a = npz.arrays[name];
    if (!a) throw new Error(`The results file has no "${name}" array.`);
    return a;
  };
  const f64 = (n: string) => Float64Array.from(get(n).data as ArrayLike<number>);
  // Files written before the field test (or the bias-corrected values) lack those arrays.
  const f64OrNaN = (n: string, len: number) =>
    npz.arrays[n] ? f64(n) : new Float64Array(len).fill(Number.NaN);
  const nCells = get('information').data.length;
  const grid = get('grid').data as ArrayLike<number>;
  const bin = get('bin_cm').data as ArrayLike<number>;
  return {
    cellIds: Uint32Array.from(get('cell_ids').data as ArrayLike<number>),
    results: {
      analysis: record.analysis_id,
      coreVersion: record.core_version,
      rngVersion: record.rng_version,
      sigmaCm: record.sigma_cm,
      smoothNote: record.smooth_note ?? '',
      binCm: bin[0],
      gridNx: grid[0],
      gridNy: grid[1],
      minShiftFrames: record.min_shift_frames,
      minShiftS: record.min_shift_s ?? Number.NaN,
      minShiftNote: record.min_shift_note ?? '',
      nShuffles: record.n_shuffles,
      planHash: record.plan_hash,
      cellsNonfinite: record.cells_nonfinite,
      information: f64('information'),
      informationP: f64('information_p'),
      informationPAdj: f64('information_p_adj'),
      stability: f64('stability'),
      stabilityP: f64('stability_p'),
      stabilityPAdj: f64('stability_p_adj'),
      fieldRatio: f64OrNaN('field_ratio', nCells),
      fieldP: f64OrNaN('field_p', nCells),
      fieldPAdj: f64OrNaN('field_p_adj', nCells),
      informationBiasCorrected: f64OrNaN('information_bias_corrected', nCells),
      stabilityBiasCorrected: f64OrNaN('stability_bias_corrected', nCells),
      fieldBiasCorrected: f64OrNaN('field_bias_corrected', nCells),
      nFramesUsed: record.n_frames_used ?? Number.NaN,
      nEventsUsed: f64OrNaN('n_events_used', nCells),
      isPlace: Uint8Array.from(get('is_place').data as ArrayLike<number>),
      nFields: Uint32Array.from(get('n_fields').data as ArrayLike<number>),
      fields: parseFields(get('fields').data as ArrayLike<number>),
      occupancyS: f64('occupancy_s'),
      rateMaps: f64('rate_maps'),
      rateMapsA: f64('rate_maps_a'),
      rateMapsB: f64('rate_maps_b'),
    },
  };
}
