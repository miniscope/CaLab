/**
 * What the place-cell views show, as pure functions of the results: summaries, the order of the
 * gallery, colour ranges and the frames drawn on a cell's path. Display only: no statistic is
 * computed here.
 */
import { binCount, cellCount, mapOf, type PlaceResults } from './place-results.ts';

/** How the gallery orders its cells. */
export type SortKey = 'cell' | 'information' | 'stability' | 'p';

/** Counts the population overview shows. */
export interface PlaceSummary {
  cells: number;
  placeCells: number;
  withFields: number;
  /** Cells whose corrected information p-value is below `alpha`. */
  informationSignificant: number;
  /** Cells whose corrected stability p-value is below `alpha`. */
  stabilitySignificant: number;
  /** Cells whose corrected field-test p-value is below `alpha`. */
  fieldSignificant: number;
  /** Cells with a non-finite statistic (never called). */
  notTested: number;
}

/** The counts of `r` at significance level `alpha`. */
export function summarize(r: PlaceResults, alpha: number): PlaceSummary {
  let placeCells = 0;
  let withFields = 0;
  let infoSig = 0;
  let stabSig = 0;
  let fieldSig = 0;
  let notTested = 0;
  for (let c = 0; c < cellCount(r); c++) {
    if (r.isPlace[c]) placeCells++;
    if (r.nFields[c] > 0) withFields++;
    if (r.informationPAdj[c] < alpha) infoSig++;
    if (r.stabilityPAdj[c] < alpha) stabSig++;
    if (r.fieldPAdj[c] < alpha) fieldSig++;
    if (!Number.isFinite(r.information[c])) notTested++;
  }
  return {
    cells: cellCount(r),
    placeCells,
    withFields,
    informationSignificant: infoSig,
    stabilitySignificant: stabSig,
    fieldSignificant: fieldSig,
    notTested,
  };
}

/** The cell indices to list: `placeOnly` keeps the place cells; untested cells (NaN) sort last. */
export function cellOrder(r: PlaceResults, key: SortKey, placeOnly: boolean): number[] {
  const cells: number[] = [];
  for (let c = 0; c < cellCount(r); c++) if (!placeOnly || r.isPlace[c]) cells.push(c);
  const value = (c: number): number =>
    key === 'information'
      ? -r.information[c]
      : key === 'stability'
        ? -r.stability[c]
        : key === 'p'
          ? r.informationPAdj[c]
          : c;
  return cells.sort((a, b) => {
    const [va, vb] = [value(a), value(b)];
    const [na, nb] = [Number.isNaN(va), Number.isNaN(vb)];
    if (na !== nb) return na ? 1 : -1;
    return va - vb || a - b;
  });
}

/** The highest finite value of a map (0 when it has none). */
export function peakRate(map: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < map.length; i++) if (Number.isFinite(map[i]) && map[i] > m) m = map[i];
  return m;
}

/** How a map's colours are scaled. */
export type ColorScale = { mode: 'own' } | { mode: 'fixed'; max: number };

/** The colour range `[0, hi]` of a map under `scale`; `hi` is above 0 so the range is never empty. */
export function colorRange(map: ArrayLike<number>, scale: ColorScale): [number, number] {
  const hi = scale.mode === 'own' ? peakRate(map) : scale.max;
  return [0, hi > 0 ? hi : 1];
}

/** The highest peak rate over the place cells (all cells when there is none), as a first fixed range. */
export function populationPeak(r: PlaceResults): number {
  let m = 0;
  let any = false;
  for (let c = 0; c < cellCount(r); c++) if (r.isPlace[c]) any = true;
  for (let c = 0; c < cellCount(r); c++)
    if (!any || r.isPlace[c]) m = Math.max(m, peakRate(mapOf(r, r.rateMaps, c)));
  return m;
}

/** RGBA pixels of a map (`nx` by `ny`, y up) coloured by `lut` over `[lo, hi]`; invalid bins grey. */
export function mapPixels(
  map: ArrayLike<number>,
  nx: number,
  ny: number,
  lo: number,
  hi: number,
  lut: Uint8Array,
  invalid: [number, number, number] = [128, 128, 128],
): Uint8ClampedArray<ArrayBuffer> {
  const px = new Uint8ClampedArray(nx * ny * 4);
  for (let iy = 0; iy < ny; iy++)
    for (let ix = 0; ix < nx; ix++) {
      const v = map[iy * nx + ix];
      const o = ((ny - 1 - iy) * nx + ix) * 4;
      if (!Number.isFinite(v)) {
        px[o] = invalid[0];
        px[o + 1] = invalid[1];
        px[o + 2] = invalid[2];
        px[o + 3] = 255;
        continue;
      }
      const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
      const k = Math.round(t * 255) * 3;
      px[o] = lut[k];
      px[o + 1] = lut[k + 1];
      px[o + 2] = lut[k + 2];
      px[o + 3] = 255;
    }
  return px;
}

/** The `q`-quantile (0..1) of the finite values of `x` by sorting a copy (NaN when none). */
export function quantile(x: ArrayLike<number>, q: number): number {
  const v = Array.from(x)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (v.length === 0) return Number.NaN;
  return v[Math.min(v.length - 1, Math.max(0, Math.round(q * (v.length - 1))))];
}

/**
 * The frames to mark on a cell's path: activity at least `fraction` of the cell's 99th percentile
 * (and above 0), with their activity as a fraction of that percentile (capped at 1).
 */
export function activeFrames(
  activity: ArrayLike<number>,
  fraction: number,
): { frame: number; level: number }[] {
  const top = quantile(activity, 0.99);
  if (!(top > 0)) return [];
  const out: { frame: number; level: number }[] = [];
  for (let t = 0; t < activity.length; t++) {
    const a = activity[t];
    if (Number.isFinite(a) && a > 0 && a >= fraction * top)
      out.push({ frame: t, level: Math.min(1, a / top) });
  }
  return out;
}

/** The two statistics of the scatter plot per cell; untested cells are left out. */
export function scatterPoints(
  r: PlaceResults,
): { cell: number; information: number; stability: number; place: boolean }[] {
  const out = [];
  for (let c = 0; c < cellCount(r); c++)
    if (Number.isFinite(r.information[c]) && Number.isFinite(r.stability[c]))
      out.push({
        cell: c,
        information: r.information[c],
        stability: r.stability[c],
        place: r.isPlace[c] === 1,
      });
  return out;
}

/** Bins per map, re-exported for the views. */
export { binCount };
