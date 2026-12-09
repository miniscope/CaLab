/**
 * The setup page's thumbnail of a session's first frame, built in the frame worker's probe.
 * Display only: it never enters the run record, the exports or analytics.
 */

import type { RecordedPixels } from './frame-source.ts';

/**
 * A session's first frame, box-averaged down for the setup page. Raw samples scaled to 8 bits on
 * the full range of the bit depth (no contrast fit).
 */
export interface ProbeThumb {
  /** Width and height of the thumbnail, px. */
  width: number;
  height: number;
  /** Recording pixels per thumbnail pixel (an integer ≥ 1, the same on both axes). */
  factor: number;
  /** `width * height` grey levels, row-major, top row first. */
  gray: Uint8Array;
}

/** The thumbnail's longest side at most, px. */
export const PROBE_THUMB_MAX_SIDE = 320;

/**
 * Box-average one frame (`width * height` samples, as `FrameSource.readFrame` returns it) down to
 * a `ProbeThumb`. `factor` is the smallest integer with `max(width, height) / factor ≤
 * PROBE_THUMB_MAX_SIDE`; the thumbnail is `floor(dim / factor)` on each axis, so the right and
 * bottom remainders (fewer than `factor` pixels) are dropped. Each thumbnail pixel is the mean of
 * its `factor × factor` block, scaled by `255 / (2^bitDepth - 1)` and rounded: 8-bit samples keep
 * their value, 16-bit samples (`Uint16Array`) map 0..65535 onto 0..255. Rows stay in stored order,
 * as the run page shows them (a bottom-up DIB is not flipped, `FrameSourceInfo.bottomUp`).
 * Throws on non-positive dimensions or a buffer shorter than one frame.
 */
export function probeThumb(
  pixels: RecordedPixels,
  width: number,
  height: number,
  bitDepth: number,
): ProbeThumb {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`Frame size ${width}x${height} is not positive.`);
  }
  if (pixels.length < width * height) {
    throw new RangeError(`${pixels.length} samples is less than one ${width}x${height} frame.`);
  }
  const factor = Math.ceil(Math.max(width, height) / PROBE_THUMB_MAX_SIDE);
  const tw = Math.floor(width / factor);
  const th = Math.floor(height / factor);
  const scale = 255 / ((2 ** bitDepth - 1) * factor * factor);
  const gray = new Uint8Array(tw * th);
  for (let ty = 0; ty < th; ty++) {
    for (let tx = 0; tx < tw; tx++) {
      let sum = 0;
      for (let y = ty * factor; y < (ty + 1) * factor; y++) {
        const row = y * width + tx * factor;
        for (let x = 0; x < factor; x++) sum += pixels[row + x];
      }
      gray[ty * tw + tx] = Math.min(255, Math.round(sum * scale));
    }
  }
  return { width: tw, height: th, factor, gray };
}
