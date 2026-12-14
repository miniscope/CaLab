/**
 * What the PETH views show, as pure functions of the results: the cell order of the population
 * heatmap, its colour range, and the raw activity of each event around a cell. Display only: no
 * statistic is computed here.
 */
import { orangePurpleRGB } from '@calab/ui/palette';
import { curveOf, pethCellCount, type PethResults } from './peth-results.ts';

/** How the heatmap orders its cells. */
export type PethSort = 'response' | 'latency' | 'cell';

/** Cells ordered for the heatmap; untested cells (NaN) last. Strongest excitation first by `response` (the studentized response, whichever statistic was tested). */
export function pethCellOrder(r: PethResults, sort: PethSort): number[] {
  const idx = Array.from({ length: pethCellCount(r) }, (_, i) => i);
  const key = (i: number): number =>
    sort === 'response' ? -r.responseT[i] : sort === 'latency' ? r.latencyS[i] : i;
  return idx.sort((a, b) => {
    const [ka, kb] = [key(a), key(b)];
    const [na, nb] = [Number.isNaN(ka), Number.isNaN(kb)];
    if (na !== nb) return na ? 1 : -1;
    return ka - kb || a - b;
  });
}

/** The largest absolute finite value of the curves: the symmetric range the heatmap starts at. */
export function curveLimit(r: PethResults): number {
  let m = 0;
  for (const v of r.curve) if (Number.isFinite(v) && Math.abs(v) > m) m = Math.abs(v);
  return m > 0 ? m : 1;
}

/** Purple (below baseline) to near-white to orange (above) over `[-lim, lim]`; grey for a non-finite value. */
export function divergingRgb(v: number, lim: number): [number, number, number] {
  if (!Number.isFinite(v)) return [128, 128, 128];
  return orangePurpleRGB(v / lim);
}

/** RGBA pixels of the heatmap: one row per cell of `order`, one column per bin. */
export function heatmapPixels(
  r: PethResults,
  order: readonly number[],
  lim: number,
): Uint8ClampedArray<ArrayBuffer> {
  const px = new Uint8ClampedArray(order.length * r.nBins * 4);
  order.forEach((cell, row) => {
    const c = curveOf(r, r.curve, cell);
    for (let b = 0; b < r.nBins; b++) {
      const [R, G, B] = divergingRgb(c[b], lim);
      const o = (row * r.nBins + b) * 4;
      px[o] = R;
      px[o + 1] = G;
      px[o + 2] = B;
      px[o + 3] = 255;
    }
  });
  return px;
}

/**
 * One row per analysed event: the cell's raw activity (`row`, one value per neural frame) averaged
 * over each curve bin around the event (`binFrames` frames per bin, bin `b` starting
 * `round(binTimesS[b] * fs)` frames from the event frame). NaN where the bin leaves the recording.
 */
export function eventTrials(
  r: PethResults,
  row: ArrayLike<number>,
  binFrames: number,
): Float64Array {
  const e = r.eventFrames.length;
  const out = new Float64Array(e * r.nBins).fill(Number.NaN);
  for (let k = 0; k < e; k++)
    for (let b = 0; b < r.nBins; b++) {
      const start = r.eventFrames[k] + Math.round(r.binTimesS[b] * r.fsHz);
      let sum = 0;
      let n = 0;
      for (let t = start; t < start + binFrames; t++)
        if (t >= 0 && t < row.length && Number.isFinite(row[t])) {
          sum += row[t];
          n++;
        }
      if (n > 0) out[k * r.nBins + b] = sum / n;
    }
  return out;
}

/** The event counts the overview shows. */
export interface EventCounts {
  given: number;
  kept: number;
  outside: number;
  edge: number;
  overlap: number;
  short: number;
  close: number;
}

/** The dropped-event counts of `r`. */
export function eventCounts(r: PethResults): EventCounts {
  return {
    given: r.nEventsGiven,
    kept: r.eventFrames.length,
    outside: r.nOutside,
    edge: r.nEdge,
    overlap: r.nOverlap,
    short: r.nShort,
    close: r.nClose,
  };
}
