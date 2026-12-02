/**
 * The arena frame as the arena view draws it: the maps between image pixels and arena centimetres,
 * the same transform `crates/cabana/src/preprocess` applies to pixel positions (subtract the
 * origin, flip `y` if asked, multiply by the scale, rotate counterclockwise, add the offset).
 */
import type { Arena } from '../params/cabana-params.d.ts';

/** A point, in image pixels or arena centimetres. */
export interface Point {
  x: number;
  y: number;
}

/** The arena parameters the maps need; the scale is required. */
export type ArenaFrame = Omit<Arena, 'cm_per_px'> & { cm_per_px: number };

/** An image pixel in arena centimetres. */
export function pxToArena(a: ArenaFrame, p: Point): Point {
  let x = p.x - a.origin_x_px;
  let y = p.y - a.origin_y_px;
  if (a.flip_y) y = -y;
  x *= a.cm_per_px;
  y *= a.cm_per_px;
  const r = (a.rotation_deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { x: x * c - y * s + a.offset_x_cm, y: x * s + y * c + a.offset_y_cm };
}

/** An arena point (cm) in image pixels: the inverse of {@link pxToArena}. */
export function arenaToPx(a: ArenaFrame, p: Point): Point {
  const x = p.x - a.offset_x_cm;
  const y = p.y - a.offset_y_cm;
  const r = (-a.rotation_deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const ux = (x * c - y * s) / a.cm_per_px;
  let uy = (x * s + y * c) / a.cm_per_px;
  if (a.flip_y) uy = -uy;
  return { x: ux + a.origin_x_px, y: uy + a.origin_y_px };
}

/** The corners of the `width_cm` x `height_cm` outline (from the arena origin), in image pixels. */
export function outlineCorners(a: ArenaFrame, widthCm: number, heightCm: number): Point[] {
  return [
    { x: 0, y: 0 },
    { x: widthCm, y: 0 },
    { x: widthCm, y: heightCm },
    { x: 0, y: heightCm },
  ].map((p) => arenaToPx(a, p));
}

/**
 * The scale from two clicked image points a known distance apart, cm per pixel; null when the
 * points coincide or the distance is not positive.
 */
export function scaleFromPoints(a: Point, b: Point, distanceCm: number): number | null {
  const px = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(px > 0) || !(distanceCm > 0) || !Number.isFinite(distanceCm)) return null;
  return distanceCm / px;
}

/**
 * The box to draw a path in, cm: the finite positions' extent, grown to hold the arena
 * `[0, widthCm] x [0, heightCm]` when its size is set. Never empty (at least 1 cm wide and high).
 */
export function pathBounds(
  xCm: ArrayLike<number>,
  yCm: ArrayLike<number>,
  widthCm: number | null,
  heightCm: number | null,
): { x0: number; x1: number; y0: number; y1: number } {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < xCm.length; i++) {
    const x = xCm[i];
    const y = yCm[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  if (widthCm && heightCm) {
    x0 = Math.min(x0, 0);
    y0 = Math.min(y0, 0);
    x1 = Math.max(x1, widthCm);
    y1 = Math.max(y1, heightCm);
  }
  if (!Number.isFinite(x0)) return { x0: 0, x1: 1, y0: 0, y1: 1 };
  return { x0, x1: Math.max(x1, x0 + 1), y0, y1: Math.max(y1, y0 + 1) };
}

/** Share of the positioned frames that are inside the arena (`tracked`), in [0, 1]; null with none. */
export function insideFraction(tracked: ArrayLike<number>, nPositioned: number): number | null {
  if (nPositioned <= 0) return null;
  let n = 0;
  for (let i = 0; i < tracked.length; i++) if (tracked[i]) n++;
  return n / nPositioned;
}
