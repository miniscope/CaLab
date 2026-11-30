// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createRoot } from 'solid-js';
import { buildGeometry, drawDeparted } from '../lib/cell-overlay.ts';
import { createCellStore } from '../lib/cell-store.ts';
import type { LibraryView } from '../workers/slow-types.ts';

/** Cell 10: a 3x3 block at x 0..2; cell 20: one pixel at (4, 2). `keep` picks the cells present. */
function library(version: number, keep: number[]): LibraryView {
  const cells = [
    { id: 10, pixels: [6, 7, 8, 12, 13, 14, 18, 19, 20], values: [1, 1, 1, 1, 2, 1, 1, 1, 1] },
    { id: 20, pixels: [16], values: [2] },
  ].filter((c) => keep.includes(c.id));
  const starts = [0];
  for (const c of cells) starts.push(starts.at(-1)! + c.pixels.length);
  return {
    version,
    frame: 0,
    width: 6,
    height: 5,
    ids: Uint32Array.from(cells.map((c) => c.id)),
    centers: new Float32Array(2 * cells.length),
    radii: new Float32Array(cells.length).fill(1),
    starts: Uint32Array.from(starts),
    pixels: Uint32Array.from(cells.flatMap((c) => c.pixels)),
    values: Float32Array.from(cells.flatMap((c) => c.values)),
  };
}

const publish = (cells: ReturnType<typeof createCellStore>, view: LibraryView): void =>
  cells.onSlowMessage({ type: 'library', session: 1, library: view, bytes: new Uint8Array(0) });

describe('cells that left the library', () => {
  it('keeps the last outline of a removed cell, and forgets it on reset', () => {
    createRoot((dispose) => {
      const cells = createCellStore();
      cells.reset(1);
      publish(cells, library(1, [10, 20]));
      expect(cells.departed()).toHaveLength(0);
      const outline = Array.from(buildGeometry(library(1, [10, 20])).shapes[0].contour);
      publish(cells, library(2, [20]));
      const gone = cells.departed();
      expect(gone.map((d) => d.id)).toEqual([10]);
      expect(Array.from(gone[0].contour)).toEqual(outline);
      // A cell that stays is never listed, and a later library keeps the entry while it is recent.
      publish(cells, library(3, [20]));
      expect(cells.departed().map((d) => d.id)).toEqual([10]);
      cells.reset(2);
      expect(cells.departed()).toHaveLength(0);
      dispose();
    });
  });

  it('draws every other outline pixel at the given opacity', () => {
    const rgba = new Uint8ClampedArray(6 * 5 * 4);
    drawDeparted(rgba, Uint32Array.of(1, 2, 3, 4, 999), [9, 8, 7], 0.5);
    const px = (p: number) => Array.from(rgba.slice(p * 4, p * 4 + 4));
    expect(px(1)).toEqual([9, 8, 7, 128]);
    expect(px(2)).toEqual([0, 0, 0, 0]);
    expect(px(3)).toEqual([9, 8, 7, 128]);
    expect(px(4)).toEqual([0, 0, 0, 0]);
  });
});
