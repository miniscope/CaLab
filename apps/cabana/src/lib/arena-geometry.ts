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
