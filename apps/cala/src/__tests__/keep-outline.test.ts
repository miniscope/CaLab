// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { drawOutline, keepOutline } from '../lib/cell-overlay.ts';

describe('keepOutline', () => {
  it('marks the kept pixels next to a removed one, not those on the frame edge', () => {
    // 5 x 4 frame; keep drops the top row and the left column.
    const w = 5;
    const h = 4;
    const mask = new Uint8Array(w * h);
    for (let y = 1; y < h; y++) for (let x = 1; x < w; x++) mask[y * w + x] = 1;
    const line = Array.from(keepOutline(mask, w, h));
    // Row 1 (below the removed row) and column 1 (beside the removed column).
    expect(line).toEqual([6, 7, 8, 9, 11, 16]);
    const rgba = new Uint8ClampedArray(w * h * 4);
    drawOutline(rgba, Uint32Array.from(line), [1, 2, 3], 1);
    expect(Array.from(rgba.subarray(6 * 4, 6 * 4 + 4))).toEqual([1, 2, 3, 255]);
    expect(rgba[12 * 4 + 3]).toBe(0);
  });

  it('is empty for a full keep or a mask of another size', () => {
    expect(keepOutline(new Uint8Array(6).fill(1), 3, 2).length).toBe(0);
    expect(keepOutline(new Uint8Array(5), 3, 2).length).toBe(0);
  });
});
