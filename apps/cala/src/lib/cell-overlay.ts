/**
 * Footprint geometry for drawing cells over the video: per-cell outline
 * (contour) pixels, a click-target label map, and the overlay image. Pure, so
 * it is unit-tested without a canvas.
 */
import type { LibraryView } from '../workers/slow-types.ts';

/** Outline level: the footprint's region is where it exceeds this share of its peak. */
export const CONTOUR_LEVEL = 0.35;
/** Click target: support pixels above this share of the cell's peak. */
const PICK_LEVEL = 0.15;

export interface CellShape {
  id: number;
  /** Pixel indices inside the outline, and its boundary pixels. */
  inside: Uint32Array;
  contour: Uint32Array;
  /** Bounding box of the support, inclusive-exclusive. */
  y0: number;
  x0: number;
  y1: number;
  x1: number;
  /** Peak of the unfiltered footprint. */
  peak: number;
  /** The full support (every pixel the footprint has), and each pixel's value over the peak (0..1). */
  support: Uint32Array;
  rel: Float32Array;
}

export interface CellGeometry {
  version: number;
  width: number;
  height: number;
  shapes: CellShape[];
  /** Slot of the cell owning each pixel (largest relative weight), -1 for none. */
  label: Int32Array;
}

export function buildGeometry(view: LibraryView, level = CONTOUR_LEVEL): CellGeometry {
  const { width, height } = view;
  const label = new Int32Array(width * height).fill(-1);
  const weight = new Float32Array(width * height);
  const shapes: CellShape[] = [];
  const n = view.ids.length;
  for (let s = 0; s < n; s++) {
    const a = view.starts[s];
    const b = view.starts[s + 1];
    let peak = 0;
    let y0 = height;
    let x0 = width;
    let y1 = 0;
    let x1 = 0;
    for (let k = a; k < b; k++) {
      peak = Math.max(peak, view.values[k]);
      const p = view.pixels[k];
      const y = Math.floor(p / width);
      const x = p - y * width;
      y0 = Math.min(y0, y);
      x0 = Math.min(x0, x);
      y1 = Math.max(y1, y + 1);
      x1 = Math.max(x1, x + 1);
    }
    const inSet = new Set<number>();
    const inside: number[] = [];
    const support = view.pixels.slice(a, b);
    const rel = new Float32Array(b - a);
    if (peak > 0) for (let k = a; k < b; k++) rel[k - a] = Math.max(0, view.values[k] / peak);
    if (peak > 0) {
      for (let k = a; k < b; k++) {
        const rel = view.values[k] / peak;
        const p = view.pixels[k];
        if (rel >= level) {
          inSet.add(p);
          inside.push(p);
        }
        if (rel >= PICK_LEVEL && rel > weight[p]) {
          weight[p] = rel;
          label[p] = s;
        }
      }
    }
    const contour: number[] = [];
    for (const p of inside) {
      const y = Math.floor(p / width);
      const x = p - y * width;
      const edge =
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1 ||
        !inSet.has(p - 1) ||
        !inSet.has(p + 1) ||
        !inSet.has(p - width) ||
        !inSet.has(p + width);
      if (edge) contour.push(p);
    }
    shapes.push({
      id: view.ids[s],
      inside: Uint32Array.from(inside),
      contour: Uint32Array.from(contour),
      y0: b > a ? y0 : 0,
      x0: b > a ? x0 : 0,
      y1: b > a ? y1 : 0,
      x1: b > a ? x1 : 0,
      peak,
      support,
      rel,
    });
  }
  return { version: view.version, width, height, shapes, label };
}

/** Id of the cell under pixel `(x, y)`, or `null`. */
export function pickCell(g: CellGeometry, x: number, y: number): number | null {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  if (xi < 0 || yi < 0 || xi >= g.width || yi >= g.height) return null;
  const s = g.label[yi * g.width + xi];
  return s >= 0 ? g.shapes[s].id : null;
}

export type Rgb = [number, number, number];

/**
 * What the overlay draws: nothing (the selected cell only), the outlines,
 * the footprints filled over their full extent (opacity = value over the
 * cell's peak, no threshold), or both.
 */
export type OverlayMode = 'off' | 'contours' | 'footprints' | 'both';

/**
 * A fill that varies per pixel (Live activity). Every footprint is filled over its full
 * support, a pixel at level `min(1, level(id) * rel)` with `rel` its value over the cell's
 * peak; levels under 1/255 are not drawn. It replaces `OverlayStyle.fill` and the footprint
 * fill of the `footprints` and `both` modes; outlines are drawn as the mode says.
 */
export interface PixelFill {
  /** The cell's level at its footprint's peak, >= 0 (unclamped). */
  level(id: number): number;
  /** Colour of a pixel at level `t` in [0, 1]. */
  color(t: number): Rgb;
  /** Opacity 0..1 of a pixel at level `t` in [0, 1]. */
  alpha(t: number): number;
}

/** Levels per `PixelFill` lookup table (colour and opacity are read from it, not per pixel). */
const PIXEL_FILL_STEPS = 256;

export interface OverlayStyle {
  /** Outline colour of a cell. */
  color(id: number): Rgb;
  /** Fill opacity 0..1 of a cell (0 = outline only), e.g. new cells. */
  fill(id: number): number;
  /** A per-pixel fill instead of `fill` and the footprint fill (Live activity). */
  pixelFill?: PixelFill;
  selected: number | null;
  /** Default `contours`. */
  mode?: OverlayMode;
  /**
   * A soft halo around each outline (the Neon scheme only; the theme never changes the overlay): pixels within
   * `GLOW_RADIUS` of an outline, outside its cell, in the outline colour at a falling opacity.
   * Overlay only, drawn under the outlines.
   */
  glow?: boolean;
}

/** Halo reach of `glow`, px, and its opacity at 1 and 2 px from the outline. */
export const GLOW_RADIUS = 2;
const GLOW_ALPHA = [0, 0.55, 0.26];

const SELECTED: Rgb = [255, 255, 255];
/** Opacity of a footprint fill at the cell's peak. */
export const FOOTPRINT_ALPHA = 0.6;

/** RGBA overlay (`width * height * 4`), transparent outside the cells. */
export function renderOverlay(g: CellGeometry, style: OverlayStyle, out?: Uint8ClampedArray) {
  const rgba =
    out && out.length === g.width * g.height * 4
      ? out
      : new Uint8ClampedArray(g.width * g.height * 4);
  rgba.fill(0);
  const put = (p: number, c: Rgb, a: number) => {
    const o = p * 4;
    rgba[o] = c[0];
    rgba[o + 1] = c[1];
    rgba[o + 2] = c[2];
    rgba[o + 3] = Math.round(255 * a);
  };
  const mode = style.mode ?? 'contours';
  const outlines = mode === 'contours' || mode === 'both';
  let sel: CellShape | null = null;
  const pf = style.pixelFill;
  if (pf && mode !== 'off') drawPixelFill(g, pf, style.selected, rgba);
  else if (mode === 'footprints' || mode === 'both') {
    // Full extent: where footprints overlap, the one brighter there (relative
    // to its own peak) shows.
    for (const shape of g.shapes) {
      if (shape.id === style.selected) continue;
      const c = style.color(shape.id);
      const { support, rel } = shape;
      for (let k = 0; k < support.length; k++) {
        const a = Math.round(255 * FOOTPRINT_ALPHA * Math.min(1, rel[k]));
        const o = support[k] * 4;
        if (a > rgba[o + 3]) {
          rgba[o] = c[0];
          rgba[o + 1] = c[1];
          rgba[o + 2] = c[2];
          rgba[o + 3] = a;
        }
      }
    }
  }
  if (outlines && style.glow) drawGlow(g, style, rgba);
  for (const shape of g.shapes) {
    if (shape.id === style.selected) {
      sel = shape;
      continue;
    }
    if (!outlines) continue;
    const c = style.color(shape.id);
    const f = pf ? 0 : style.fill(shape.id);
    if (f > 0) for (const p of shape.inside) put(p, c, f);
    for (const p of shape.contour) put(p, c, 0.95);
  }
  // The selected cell on top: a 2 px white outline (its contour plus the ring just outside it),
  // so the selection reads over any QC colour.
  if (sel) {
    for (const p of sel.inside) put(p, SELECTED, 0.3);
    const inside = new Set(sel.inside);
    const { width, height } = g;
    for (const p of sel.contour) {
      put(p, SELECTED, 1);
      const x = p % width;
      const y = (p - x) / width;
      if (x > 0 && !inside.has(p - 1)) put(p - 1, SELECTED, 1);
      if (x < width - 1 && !inside.has(p + 1)) put(p + 1, SELECTED, 1);
      if (y > 0 && !inside.has(p - width)) put(p - width, SELECTED, 1);
      if (y < height - 1 && !inside.has(p + width)) put(p + width, SELECTED, 1);
    }
  }
  return rgba;
}

/** `OverlayStyle.pixelFill` over every footprint's support; where two meet, the more opaque pixel shows. */
function drawPixelFill(
  g: CellGeometry,
  pf: PixelFill,
  selected: number | null,
  rgba: Uint8ClampedArray,
): void {
  const top = PIXEL_FILL_STEPS - 1;
  const lutRgb = new Uint8Array(PIXEL_FILL_STEPS * 3);
  const lutA = new Uint8Array(PIXEL_FILL_STEPS);
  for (let i = 0; i < PIXEL_FILL_STEPS; i++) {
    const c = pf.color(i / top);
    lutRgb.set(c, i * 3);
    lutA[i] = Math.round(255 * Math.min(1, Math.max(0, pf.alpha(i / top))));
  }
  for (const shape of g.shapes) {
    if (shape.id === selected) continue;
    const lv = pf.level(shape.id);
    if (!(lv * top >= 0.5)) continue;
    const { support, rel } = shape;
    for (let k = 0; k < support.length; k++) {
      const i = Math.min(top, Math.round(lv * rel[k] * top));
      const a = lutA[i];
      const o = support[k] * 4;
      if (i === 0 || a <= rgba[o + 3]) continue;
      rgba[o] = lutRgb[i * 3];
      rgba[o + 1] = lutRgb[i * 3 + 1];
      rgba[o + 2] = lutRgb[i * 3 + 2];
      rgba[o + 3] = a;
    }
  }
}

/** The halo of `OverlayStyle.glow`: keeps the strongest halo where two meet, never overwrites a fill. */
function drawGlow(g: CellGeometry, style: OverlayStyle, rgba: Uint8ClampedArray): void {
  const { width, height } = g;
  for (const shape of g.shapes) {
    if (shape.id === style.selected) continue;
    const c = style.color(shape.id);
    const inside = new Set(shape.inside);
    for (const p of shape.contour) {
      const x0 = p % width;
      const y0 = (p - x0) / width;
      for (let dy = -GLOW_RADIUS; dy <= GLOW_RADIUS; dy++) {
        const y = y0 + dy;
        if (y < 0 || y >= height) continue;
        for (let dx = -GLOW_RADIUS; dx <= GLOW_RADIUS; dx++) {
          const x = x0 + dx;
          if (x < 0 || x >= width) continue;
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          if (d === 0) continue;
          const q = y * width + x;
          if (inside.has(q)) continue;
          const a = Math.round(255 * GLOW_ALPHA[d]);
          const o = q * 4;
          if (a > rgba[o + 3]) {
            rgba[o] = c[0];
            rgba[o + 1] = c[1];
            rgba[o + 2] = c[2];
            rgba[o + 3] = a;
          }
        }
      }
    }
  }
}

/**
 * Draw the outline of a cell that left the library over the overlay: every other outline pixel
 * (a dotted line, so it cannot be read as a cell that is there), at opacity `alpha` (0..1).
 */
export function drawDeparted(
  rgba: Uint8ClampedArray,
  contour: Uint32Array,
  color: Rgb,
  alpha: number,
): void {
  const a = Math.round(255 * Math.min(1, Math.max(0, alpha)));
  for (let k = 0; k < contour.length; k += 2) {
    const o = contour[k] * 4;
    if (o + 3 >= rgba.length) continue;
    rgba[o] = color[0];
    rgba[o + 1] = color[1];
    rgba[o + 2] = color[2];
    rgba[o + 3] = a;
  }
}

/**
 * The outline of a keep region (`mask`, 1 = kept, `width * height`): the kept pixels with a
 * 4-neighbour outside keep, as flat indices `y * width + x`. A kept pixel on the frame's edge is
 * not on the outline (the frame's edge already bounds it).
 */
export function keepOutline(mask: Uint8Array, width: number, height: number): Uint32Array {
  const out: number[] = [];
  if (mask.length !== width * height) return new Uint32Array(0);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!mask[i]) continue;
      if (
        (x > 0 && !mask[i - 1]) ||
        (x + 1 < width && !mask[i + 1]) ||
        (y > 0 && !mask[i - width]) ||
        (y + 1 < height && !mask[i + width])
      )
        out.push(i);
    }
  return Uint32Array.from(out);
}

/** Draw every pixel of `outline` (flat indices) over the overlay in `color` at opacity `alpha` (0..1). */
export function drawOutline(
  rgba: Uint8ClampedArray,
  outline: Uint32Array,
  color: Rgb,
  alpha: number,
): void {
  const a = Math.round(255 * Math.min(1, Math.max(0, alpha)));
  for (const p of outline) {
    const o = p * 4;
    if (o + 3 >= rgba.length) continue;
    rgba[o] = color[0];
    rgba[o + 1] = color[1];
    rgba[o + 2] = color[2];
    rgba[o + 3] = a;
  }
}
