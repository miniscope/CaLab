/**
 * The microscope presets: one config file each in `crates/cala/presets/` (README there), read
 * with the config reader so the schema checks them. Adding a microscope is adding a file.
 */
import { isRefusal, readConfigJson } from '../lib/config-file.ts';
import type { ParamsLayer } from '../lib/run-params.ts';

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
