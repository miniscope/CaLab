/**
 * The Changes list: every setting whose value in force differs from what the project would give
 * on its own, that is, every value a loaded config file or the page sets over the project's
 * defaults and the schema's. Pure functions over `Layers`.
 */
import { deleteAt, getAt, layerEntries, type ParamSchema } from '@calab/core';
import { CABANA_PARAMS_SCHEMA } from '../params/schema.ts';
import { resolveLayers, sourceOf, type Layers } from './param-layers.ts';

/** One entry of the Changes list. */
export interface Change {
  pointer: string;
  /** The value in force. */
  value: unknown;
  /** The value the project gives without this change (its default, or the schema's). */
  base: unknown;
  /** Where the value comes from: `ui` (set on this page) or `file:<name>`. */
  source: string;
}

/**
 * The settings the page or a loaded config file set, sorted by pointer. An entry whose value equals
 * its base is still listed: a layer sets it, and a config file written now would hold it.
 */
export function listChanges(layers: Layers, schema: ParamSchema = CABANA_PARAMS_SCHEMA): Change[] {
  const pointers = new Set<string>();
  for (const l of [layers.file?.layer ?? {}, layers.ui])
    for (const p of layerEntries(schema, l).keys()) pointers.add(p);
  const now = resolveLayers(layers);
  const base = resolveLayers({ project: layers.project, file: null, ui: {} });
  return [...pointers].sort().map((pointer) => ({
    pointer,
    value: getAt(now, pointer),
    base: getAt(base, pointer),
    source: sourceOf(layers, pointer, schema),
  }));
}

/**
 * The layers with the change at `pointer` reverted: the page's edit and the config file's value
 * are dropped, so the project's value (or the schema's default) is in force again. The project
 * layer is never touched.
 */
export function revertChange(layers: Layers, pointer: string): Layers {
  return {
    project: layers.project,
    file: layers.file ? { ...layers.file, layer: deleteAt(layers.file.layer, pointer) } : null,
    ui: deleteAt(layers.ui, pointer),
  };
}
