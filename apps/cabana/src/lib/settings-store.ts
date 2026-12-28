/**
 * The settings on screen: the layers (`param-layers.ts`) as signals, the project's defaults, and
 * config files (`calab-config` through `@calab/project`).
 */
import { createMemo, createSignal } from 'solid-js';
import {
  configText,
  isRefusal,
  projectDefaults,
  readConfig,
  type ConfigRefusal,
  type ProjectFile,
} from '@calab/project';
import { CABANA_SPEC } from './cabana-app.ts';
import { listChanges, revertChange } from './changes.ts';
import {
  emptyLayers,
  resetValue,
  resolveLayers,
  setSettings,
  setValue,
  sourceOf,
  type Layers,
} from './param-layers.ts';

const [layers, setLayers] = createSignal<Layers>(emptyLayers());
/** Why the project's defaults were not used, or null. */
const [defaultsNote, setDefaultsNote] = createSignal<string | null>(null);

/** The params in force. */
export const params = createMemo(() => resolveLayers(layers()));

/** The params the project gives on its own: no loaded config file, no edits made on the page. */
export const projectParams = createMemo(() =>
  resolveLayers({ project: layers().project, file: null, ui: {} }),
);

/** Every setting a loaded config file or the page sets over the project's (`changes.ts`). */
export const changes = createMemo(() => listChanges(layers()));

/** Undo one change: the project's value (or the schema's default) is in force again. */
export function revertSetting(pointer: string): void {
  setLayers((l) => revertChange(l, pointer));
}

/** Where the value at `pointer` comes from. */
export const sourceAt = (pointer: string): string => sourceOf(layers(), pointer);

export { defaultsNote };

/** Start from a project's defaults: the page's edits and any loaded file are dropped. */
export function useProjectDefaults(project: Pick<ProjectFile, 'defaults'> | null): void {
  setLayers(emptyLayers());
  setDefaultsNote(null);
  if (!project) return;
  const d = projectDefaults(project, CABANA_SPEC);
  if ('error' in d) setDefaultsNote(d.error);
  else setLayers({ ...emptyLayers(), project: d.params });
}

/**
 * Use a CaBaNA session's config (`name`, null when there is none) as the loaded file's layer; the
 * page's edits stay above it.
 */
export function useFolderConfig(name: string | null, layer: Record<string, unknown>): void {
  setLayers((l) => ({ ...l, file: name ? { name, layer } : null }));
}

/** Set one value by hand. */
export function setParam(pointer: string, value: unknown): void {
  setLayers((l) => setValue(l, pointer, value));
}

/** Put one value back at the schema's default. */
export function resetParam(pointer: string): void {
  setLayers((l) => resetValue(l, pointer));
}

/** Set several values at once (the arena view). */
export function setParams(values: Record<string, unknown>): void {
  setLayers((l) => Object.entries(values).reduce((acc, [p, v]) => setValue(acc, p, v), l));
}

/** Load a config file's text; a refusal says why it was not used. */
export function loadConfigText(text: string, name: string): ConfigRefusal | { note?: string } {
  const r = readConfig(text, name, CABANA_SPEC);
  if (isRefusal(r)) return r;
  setLayers((l) => ({ ...l, file: { name, layer: r.layer as Record<string, unknown> }, ui: {} }));
  return r.note ? { note: r.note } : {};
}

/** The text of a config file holding every setting that is not at its default. */
export function currentConfigText(note?: string): string {
  const { params: p, sources } = setSettings(layers());
  return configText(CABANA_SPEC, p, sources, note ? { note } : {});
}

/** The name of the loaded config file, or null. */
export const loadedConfigName = (): string | null => layers().file?.name ?? null;

/** Everything the layers set (project, config file, page edits) as one partial params object. */
export function layersSettings(): Record<string, unknown> {
  return setSettings(layers()).params;
}

/** The layers as they are now, to put back with {@link restoreSettings}. */
export const snapshotSettings = (): Layers => layers();

/** Put back layers taken by {@link snapshotSettings} (a pop-up closed without saving). */
export function restoreSettings(l: Layers): void {
  setLayers(l);
}
