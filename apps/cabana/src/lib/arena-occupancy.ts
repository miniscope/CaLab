/** Time in each arena bin, for the arena box's "Time in bin" view (view only: no analysis uses it). */

/** Frames spent in each of `nBins` grid bins; `bin` is -1 outside the arena (not counted). */
export function framesPerBin(bin: ArrayLike<number>, nBins: number): Uint32Array {
  const counts = new Uint32Array(nBins);
  for (let i = 0; i < bin.length; i++) if (bin[i] >= 0 && bin[i] < nBins) counts[bin[i]]++;
  return counts;
}

/** The cm rectangle of grid bin `b` (`iy * binsX + ix`) over `extent` = [x0, x1, y0, y1]. */
export function binRect(
  b: number,
  binsX: number,
  binsY: number,
  extent: readonly [number, number, number, number],
): { x0: number; y0: number; w: number; h: number } {
  const w = (extent[1] - extent[0]) / binsX;
  const h = (extent[3] - extent[2]) / binsY;
  return { x0: extent[0] + (b % binsX) * w, y0: extent[2] + Math.floor(b / binsX) * h, w, h };
}
