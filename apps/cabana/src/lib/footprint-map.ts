/**
 * The footprint map of the Data visualization page: every cala footprint on one image, on one
 * fixed intensity range for all cells (the largest weight of the export), so a dim footprint
 * looks dim. Each cell's QC label is cala's own (`CalaExport.qc.pass`), shown read-only.
 */
import type { CalaExport } from '@calab/io';

/** cala's QC verdict of one cell, as the export states it. */
export type FootprintQc = 'pass' | 'fail' | 'not measured';

/** What the box draws. Pixel `p` of cell `i` is `pixels[starts[i] + k]` (flat `row * width + col`). */
export interface FootprintMap {
  width: number;
  height: number;
  ids: Uint32Array;
  starts: Uint32Array;
  pixels: Uint32Array;
  values: Float32Array;
  /** The largest footprint weight of the export: the top of the one display range. */
  maxWeight: number;
  /** (x, y) center of each cell, px. */
  centres: { x: number; y: number }[];
  qc: FootprintQc[];
}

/** cala's pass column (1, 0, -1) as a label. */
export const qcLabel = (pass: number): FootprintQc =>
  pass === 1 ? 'pass' : pass === 0 ? 'fail' : 'not measured';

/** The map of a cala export. */
export function footprintMap(
  x: Pick<CalaExport, 'width' | 'height' | 'ids' | 'centroidsYx' | 'footprints' | 'qc'>,
): FootprintMap {
  let maxWeight = 0;
  for (const v of x.footprints.values) if (v > maxWeight) maxWeight = v;
  const n = x.ids.length;
  const centres = Array.from({ length: n }, (_, i) => ({
    x: x.centroidsYx[2 * i + 1],
    y: x.centroidsYx[2 * i],
  }));
  return {
    width: x.width,
    height: x.height,
    ids: x.ids,
    starts: x.footprints.starts,
    pixels: x.footprints.pixels,
    values: x.footprints.values,
    maxWeight,
    centres,
    qc: Array.from(x.qc.pass, qcLabel),
  };
}

/** The cell whose center is nearest (x, y) px, within `maxPx`; -1 when none is. */
export function nearestCell(m: FootprintMap, x: number, y: number, maxPx: number): number {
  let best = -1;
  let bestD = maxPx * maxPx;
  m.centres.forEach((c, i) => {
    const d = (c.x - x) ** 2 + (c.y - y) ** 2;
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/** Counts of each QC label. */
export function qcCounts(m: FootprintMap): Record<FootprintQc, number> {
  const out: Record<FootprintQc, number> = { pass: 0, fail: 0, 'not measured': 0 };
  for (const q of m.qc) out[q]++;
  return out;
}
