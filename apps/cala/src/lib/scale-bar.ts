/**
 * The scale bar over the field of view: a bar of a round length that spans about 10-20 % of the
 * visible image width. Pure; the panel draws it as an overlay and never touches the image pixels.
 */
import { assumedPreset } from '../params/presets.ts';

/** Share of the visible image width the bar aims for (it lands within a 1-2-5 step of it). */
export const SCALE_BAR_TARGET_FRACTION = 0.15;

/** The bar to draw. */
export interface ScaleBar {
  /** Round length of the bar, in `unit`. */
  length: number;
  /** `um`: µm at the sample; `px`: recording pixels (the µm per pixel is not known). */
  unit: 'um' | 'px';
  /** Bar width as a share of the visible image width, in (0, 1]. */
  fraction: number;
  /** The text under the bar: the length with its unit, and a note when µm is not known. */
  label: string;
}

const MIN_FRACTION = 0.1;
const MAX_FRACTION = 0.2;
const EPS = 1e-9;

/**
 * The round length (1, 2, 5 × 10^k) for a view `unitsAcross` wide: among those spanning 10-20 % of
 * it, the one nearest the target share in log terms; when the 1-2-5 steps leave none in that
 * window, the nearest to the target overall.
 */
export function roundLength(unitsAcross: number): number {
  if (!(unitsAcross > 0) || !Number.isFinite(unitsAcross)) return 1;
  const want = unitsAcross * SCALE_BAR_TARGET_FRACTION;
  const decade = Math.floor(Math.log10(want));
  const all: number[] = [];
  for (let d = decade - 1; d <= decade + 1; d++) for (const m of [1, 2, 5]) all.push(m * 10 ** d);
  const inWindow = all.filter((v) => {
    const f = v / unitsAcross;
    return f >= MIN_FRACTION - EPS && f <= MAX_FRACTION + EPS;
  });
  const pool = inWindow.length > 0 ? inWindow : all;
  return pool.reduce((best, v) =>
    Math.abs(Math.log(v / want)) < Math.abs(Math.log(best / want)) ? v : best,
  );
}

/**
 * µm per recording pixel at the sample and whether it is the assumed microscope's (the optics
 * not given and the recording naming none: `assumed:<id>` in `cell_diameter.source`).
 */
export interface BarScale {
  umPerPx: number;
  assumed: boolean;
}

/**
 * The scale of a resolved `cell_diameter` (`{ px, source, um_per_px }`: the engine's, or a saved
 * run's `meta_json.run.params.cell_diameter`); null when it gives no µm per pixel.
 */
export function scaleOfCellDiameter(cd: unknown): BarScale | null {
  if (typeof cd !== 'object' || cd === null) return null;
  const { um_per_px: um, source } = cd as { um_per_px?: unknown; source?: unknown };
  if (typeof um !== 'number' || !(um > 0) || !Number.isFinite(um)) return null;
  return { umPerPx: um, assumed: typeof source === 'string' && source.startsWith('assumed:') };
}

/** The assumed microscope's short name for labels: "V4" of "Miniscope V4". */
export function assumedShort(): string {
  return assumedPreset().label.replace(/^Miniscope\s+/, '');
}

function lengthText(length: number, unit: 'um' | 'px'): string {
  if (unit === 'px') return `${length} px`;
  return length >= 1000 ? `${length / 1000} mm` : `${length} µm`;
}

/**
 * The scale bar for a view that shows `visiblePx` recording pixels across.
 * `scale` is the recording's µm per pixel; null (not known) gives a bar in pixels, labelled so,
 * rather than a guess presented as µm. A scale of the assumed microscope says so in the label
 * ("100 µm (assumed V4)"). Null when nothing can be drawn (no visible width).
 */
export function scaleBar(visiblePx: number, scale: BarScale | null): ScaleBar | null {
  if (!(visiblePx > 0) || !Number.isFinite(visiblePx)) return null;
  const umPerPx = scale?.umPerPx ?? NaN;
  const known = Number.isFinite(umPerPx) && umPerPx > 0;
  const unit = known ? 'um' : 'px';
  const across = known ? visiblePx * umPerPx : visiblePx;
  const length = roundLength(across);
  const fraction = Math.min(1, length / across);
  const label = known
    ? `${lengthText(length, 'um')}${scale?.assumed ? ` (assumed ${assumedShort()})` : ''}`
    : `${lengthText(length, 'px')} · µm per pixel not set`;
  return { length, unit, fraction, label };
}
