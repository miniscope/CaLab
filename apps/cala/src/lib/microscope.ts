/**
 * The microscope the setup page names and how sure it is, from the sheet's params and the
 * footprint plan (`DiameterPlan`). One definition for the Data card's Microscope tile and the
 * Microscope and cell size card.
 */
import { schemaFields } from '@calab/core';
import { PARAMS_SCHEMA } from './config-file.ts';
import { assumedScopeLabel, type DiameterPlan, type ParamLayers } from './param-layers.ts';
import { assumedPreset } from '../params/presets.ts';

/** The optics fields (`optics.*`), in the order the card shows them. */
export const OPTICS_POINTERS = [
  '/optics/sensor_pixel_um',
  '/optics/magnification',
  '/optics/binning',
  '/optics/sensor_width_px',
] as const;

/**
 * The microscope that sizes the run's pixels and where it comes from (a source tag, as the
 * params' sources write it): a picked preset (`preset:<id>`), the one the recording names
 * (`detected:<id>`), the assumed one (`assumed:<id>`), or optics set some other way (`ui`,
 * named "Custom optics"). Null: no µm per pixel (a footprint set in pixels without optics).
 */
export function scopeOf(
  params: ParamLayers,
  plan: DiameterPlan,
): { name: string; source: string } | null {
  const pr = params.preset();
  if (pr) return { name: pr.label, source: `preset:${pr.id}` };
  const d = params.detectedInForce();
  if (d) return { name: d.preset.label, source: `detected:${d.preset.id}` };
  if (plan.source === 'assumed')
    return { name: assumedScopeLabel(), source: `assumed:${assumedPreset().id}` };
  return plan.umPerPx !== null ? { name: 'Custom optics', source: 'ui' } : null;
}

/**
 * An optics field is set over the picked preset or the detected microscope (an edit, a file, a
 * project layer): the microscope differs from the one it is named after.
 */
export function opticsEdited(params: ParamLayers): boolean {
  if (!params.preset() && !params.detectedInForce()) return false;
  return OPTICS_POINTERS.some((ptr) => {
    const src = params.source(ptr);
    return src !== 'default' && !src.startsWith('preset:') && !src.startsWith('detected:');
  });
}

/** The state the microscope chip and picker show as a badge. */
export interface ScopeBadge {
  /** Short visible label. */
  label: string;
  /** `warning`: a value the user should check (amber); `neutral`: informative. */
  tone: 'warning' | 'neutral';
  /** The full explanation, for the tooltip. */
  title: string;
}

/**
 * The badge of the microscope: the assumed microscope (amber), a frame that does not match its
 * sensor (amber: binned, cropped, or either), a detected microscope (neutral) or a preset with
 * an optics field set over it (neutral). Null: a picked preset that fits, or custom optics.
 */
export function scopeBadge(params: ParamLayers, plan: DiameterPlan): ScopeBadge | null {
  if (plan.source === 'assumed') {
    const short = assumedScopeLabel().replace(/^Miniscope /, '');
    return plan.sensorMismatch
      ? { label: 'check frame', tone: 'warning', title: plan.sensorMismatch }
      : {
          label: `assumed ${short}`,
          tone: 'warning',
          title: `The recording names no microscope: a ${assumedScopeLabel()} is assumed. Pick the microscope if this is wrong.`,
        };
  }
  if (plan.frameFit && plan.binningNote) {
    const label =
      plan.frameFit === 'binned'
        ? 'binned frame'
        : plan.frameFit === 'cropped'
          ? 'cropped frame'
          : 'binned or cropped?';
    return { label, tone: 'warning', title: `Sensor ${plan.binningNote}.` };
  }
  const d = params.preset() ? null : params.detectedInForce();
  if (d)
    return {
      label: 'detected',
      tone: 'neutral',
      title: `Named by the recording (${d.evidence}).`,
    };
  if (opticsEdited(params))
    return {
      label: 'edited',
      tone: 'neutral',
      title: 'An optics value is set over the microscope: see Custom optics.',
    };
  return null;
}

/** The link of the footprint chain that puts the footprint out of range (`DiameterPlan.issues`). */
export type ChainCause = 'scope' | 'cell' | 'binning' | 'px';

const FIELDS = new Map(schemaFields(PARAMS_SCHEMA).map((f) => [f.pointer, f]));
const num = (ptr: string, fallback: number): number => {
  const v = FIELDS.get(ptr)?.default;
  return typeof v === 'number' ? v : fallback;
};
const DEFAULT_CELL_UM =
  num('/scales/cell_body_diameter_um', 10) * num('/scales/footprint_spread', 1.6);
const PX_FIELD = FIELDS.get('/scales/cell_diameter_px');
/** The footprint diameter's declared range, px (the schema's). */
export const FOOTPRINT_PX_RANGE = {
  min: PX_FIELD?.minimum ?? 4,
  max: PX_FIELD?.maximum ?? 64,
};

/**
 * The chain link to mark when the footprint is out of range (null: it is not). The issue's
 * pointer names spatial binning or a footprint set in pixels; for one sized from the cell body,
 * the cell is the cause when a cell of the default size fits at this µm per pixel, the microscope
 * otherwise.
 */
export function chainCause(plan: DiameterPlan): ChainCause | null {
  const issue = plan.issues[0];
  if (!issue) return null;
  if (issue.pointer === '/input/spatial_binning') return 'binning';
  if (issue.pointer === '/scales/cell_diameter_px') return 'px';
  if (plan.umPerPx === null) return 'cell';
  const px = DEFAULT_CELL_UM / plan.umPerPx;
  return px >= FOOTPRINT_PX_RANGE.min && px <= FOOTPRINT_PX_RANGE.max ? 'cell' : 'scope';
}

/** µm per pixel of the recording as saved (before cala's spatial binning); null when unknown. */
export function nativeUmPerPx(plan: DiameterPlan): number | null {
  return plan.umPerPx === null ? null : plan.umPerPx / plan.spatialBinning;
}
