/**
 * CaBaNA's settings layers, lowest first: the schema defaults, the project's defaults
 * (`defaults.cabana`), a loaded config file, and the page's edits. Each layer is a partial params
 * object; the value in force at a pointer is the highest layer that sets it, and its source tag
 * (`project`, `file:<name>`, `ui`) says which.
 */
import { deleteAt, getAt, layerEntries, mergeLayer, setAt, type ParamSchema } from '@calab/core';
import { CABANA_PARAMS_SCHEMA, schemaDefaults } from '../params/schema.ts';
import type { CabanaParams } from '../params/cabana-params.d.ts';

type Layer = Record<string, unknown>;

/** The layers of one page. `file` is null until a config is loaded. */
export interface Layers {
  project: Layer;
  file: { name: string; layer: Layer } | null;
  ui: Layer;
}

/** No layer sets anything. */
export const emptyLayers = (): Layers => ({ project: {}, file: null, ui: {} });

/** The params in force: the defaults with every layer merged over them. */
export function resolveLayers(layers: Layers): CabanaParams {
  let p = schemaDefaults() as unknown as Layer;
  p = mergeLayer(p, layers.project);
  if (layers.file) p = mergeLayer(p, layers.file.layer);
  p = mergeLayer(p, layers.ui);
  return p as unknown as CabanaParams;
}

const sets = (schema: ParamSchema, layer: Layer, pointer: string): boolean =>
  layerEntries(schema, layer).has(pointer);

/** The source tag of the value at `pointer`: `ui`, `file:<name>`, `project` or `default`. */
export function sourceOf(
  layers: Layers,
  pointer: string,
  schema: ParamSchema = CABANA_PARAMS_SCHEMA,
): string {
  if (sets(schema, layers.ui, pointer)) return 'ui';
  if (layers.file && sets(schema, layers.file.layer, pointer)) return `file:${layers.file.name}`;
  if (sets(schema, layers.project, pointer)) return 'project';
  return 'default';
}

/** The layers with the page's edit `value` at `pointer`. */
export function setValue(layers: Layers, pointer: string, value: unknown): Layers {
  return { ...layers, ui: setAt(layers.ui, pointer, value) };
}

/** The layers with `pointer` back at the schema's default: no layer sets it. */
export function resetValue(layers: Layers, pointer: string): Layers {
  return {
    project: deleteAt(layers.project, pointer),
    file: layers.file ? { ...layers.file, layer: deleteAt(layers.file.layer, pointer) } : null,
    ui: deleteAt(layers.ui, pointer),
  };
}

/**
 * Everything the layers set, as one partial params object and its sources: what a config file
 * holds. Values equal to the default are kept when a layer set them.
 */
export function setSettings(
  layers: Layers,
  schema: ParamSchema = CABANA_PARAMS_SCHEMA,
): { params: Layer; sources: Record<string, string> } {
  const pointers = new Set<string>();
  for (const l of [layers.project, layers.file?.layer ?? {}, layers.ui])
    for (const p of layerEntries(schema, l).keys()) pointers.add(p);
  const resolved = resolveLayers(layers);
  let params: Layer = {};
  const sources: Record<string, string> = {};
  for (const p of [...pointers].sort()) {
    params = setAt(params, p, getAt(resolved, p));
    sources[p] = sourceOf(layers, p, schema);
  }
  return { params, sources };
}
