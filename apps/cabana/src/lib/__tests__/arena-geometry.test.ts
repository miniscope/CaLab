import { describe, expect, it } from 'vitest';
import { arenaToPx, outlineCorners, pxToArena, scaleFromPoints } from '../arena-geometry.ts';

const A = {
  cm_per_px: 0.1,
  origin_x_px: 40,
  origin_y_px: 440,
  flip_y: true,
  rotation_deg: 0,
  offset_x_cm: 0,
  offset_y_cm: 0,
  width_cm: 40,
  height_cm: 40,
};

describe('arena geometry', () => {
  it('maps the origin pixel to 0 and measures y upward when flipped', () => {
    expect(pxToArena(A, { x: 40, y: 440 })).toEqual({ x: 0, y: 0 });
    const p = pxToArena(A, { x: 140, y: 340 });
    expect(p.x).toBeCloseTo(10);
    expect(p.y).toBeCloseTo(10);
  });

  it('arenaToPx inverts pxToArena with rotation and offset', () => {
    const b = { ...A, rotation_deg: 33, offset_x_cm: 2, offset_y_cm: -1.5 };
    for (const p of [
      { x: 0, y: 0 },
      { x: 123.4, y: 56.7 },
      { x: 400, y: 440 },
    ]) {
      const q = arenaToPx(b, pxToArena(b, p));
      expect(q.x).toBeCloseTo(p.x, 9);
      expect(q.y).toBeCloseTo(p.y, 9);
    }
  });

  it('the outline of a 40 cm square at 0.1 cm/px is 400 px wide', () => {
    const c = outlineCorners(A, 40, 40);
    expect(c[1].x - c[0].x).toBeCloseTo(400);
    expect(c[0].y - c[3].y).toBeCloseTo(400);
  });

  it('scaleFromPoints is cm per pixel and refuses degenerate input', () => {
    expect(scaleFromPoints({ x: 0, y: 0 }, { x: 300, y: 400 }, 50)).toBeCloseTo(0.1);
    expect(scaleFromPoints({ x: 1, y: 1 }, { x: 1, y: 1 }, 50)).toBeNull();
    expect(scaleFromPoints({ x: 0, y: 0 }, { x: 1, y: 0 }, 0)).toBeNull();
    expect(scaleFromPoints({ x: 0, y: 0 }, { x: 1, y: 0 }, Number.NaN)).toBeNull();
  });
});
