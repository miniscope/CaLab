/**
 * The microscope presets: one config file each in `crates/cala/presets/` (README there), read
 * with the config reader so the schema checks them. Adding a microscope is adding a file.
 */
import { isRefusal, readConfigJson } from '../lib/config-file.ts';
import type { ParamsLayer } from '../lib/run-params.ts';
import { CALA_PARAMS_SCHEMA } from './schema.ts';

/** A microscope preset: a named settings layer. */
export interface ScopePreset {
  /** The file name without `.json`; the source tag is `preset:<id>`. */
  id: string;
  label: string;
  description: string;
  /** The sensor's name, for the description. */
  sensor?: string;
  /** Its params. */
  layer: ParamsLayer;
}

interface PresetBlock {
  id?: unknown;
  label?: unknown;
  description?: unknown;
  sensor?: unknown;
  order?: unknown;
}

/** One preset file as read; throws when it is not a valid preset. */
export function readPreset(json: unknown, file: string): ScopePreset & { order: number } {
  const id = file.replace(/^.*\//, '').replace(/\.json$/, '');
  const block = ((json as { preset?: PresetBlock } | null)?.preset ?? {}) as PresetBlock;
  if (block.id !== id) throw new Error(`${file}: preset.id must be "${id}"`);
  if (typeof block.label !== 'string' || block.label === '')
    throw new Error(`${file}: preset.label is missing`);
  const r = readConfigJson(json, `preset:${id}`);
  if (isRefusal(r))
    throw new Error(`${file}: ${r.message} ${r.errors.map((e) => e.pointer).join(', ')}`);
  if (r.unknown.length > 0)
    throw new Error(`${file}: not cala settings: ${r.unknown.map((u) => u.pointer).join(', ')}`);
  return {
    id,
    label: block.label,
    description: typeof block.description === 'string' ? block.description : '',
    ...(typeof block.sensor === 'string' ? { sensor: block.sensor } : {}),
    order: typeof block.order === 'number' ? block.order : Infinity,
    layer: r.layer,
  };
}

const files = import.meta.glob('../../../../crates/cala/presets/*.json', {
  eager: true,
  import: 'default',
});

/** Every preset, in their `preset.order` (then by label). */
export const SCOPE_PRESETS: readonly ScopePreset[] = Object.entries(files)
  .map(([file, json]) => readPreset(json, file))
  .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label))
  .map(({ order: _order, ...p }) => p);

/** The preset `id` (undefined: none has it). */
export function scopePreset(id: string): ScopePreset | undefined {
  return SCOPE_PRESETS.find((p) => p.id === id);
}

/**
 * The preset assumed when the params give no optics and the recording does not name its
 * microscope: Miniscope V4 (`x-assumed-preset` on the schema's optics, `ASSUMED_PRESET` in
 * `crates/cala/src/params/mod.rs`). The footprint is then sized at its µm per pixel at full frame
 * (binning 1), as `cell_diameter` in `crates/cala/src/params/resolve.rs` does.
 */
export function assumedPreset(): ScopePreset {
  const id = (CALA_PARAMS_SCHEMA.$defs.Optics as { 'x-assumed-preset'?: unknown })[
    'x-assumed-preset'
  ];
  const p = typeof id === 'string' ? scopePreset(id) : undefined;
  if (!p) throw new Error(`the params schema names no assumed microscope preset (${String(id)})`);
  return p;
}

/**
 * µm per frame pixel of the assumed preset at full frame, of pixels `k` × `k` sensor pixels wide:
 * its sensor pixel × `k` ÷ its magnification (`assumed_um_per_px_binned` in Rust).
 */
export function assumedUmPerPx(k = 1): number {
  const o = assumedPreset().layer.optics;
  if (o?.sensor_pixel_um == null || o.magnification == null)
    throw new Error('the assumed microscope preset gives no sensor pixel or magnification');
  return (o.sensor_pixel_um * k) / o.magnification;
}

/**
 * The assumed preset's point-spread σ, µm: what a run with no σ set takes, through its optics
 * (`DEFAULT_PSF_SIGMA_UM` in `crates/cala/src/params/mod.rs`, which a Rust test checks against the
 * preset file).
 */
export function assumedPsfSigmaUm(): number {
  const um = assumedPreset().layer.scales?.psf_sigma_um;
  if (um == null) throw new Error('the assumed microscope preset gives no point-spread σ');
  return um;
}
