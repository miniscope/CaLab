/**
 * cala's config files (USER_GUIDE.md "Config files", example in
 * `apps/cala/docs/example-config.json`): the shared `calab-config` reader and writer of
 * `@calab/project` with cala's spec, plus reading a config out of a cala export.
 */
import {
  configText as sharedConfigText,
  derivedSettings as sharedDerivedSettings,
  readConfig as sharedReadConfig,
  readConfigJson as sharedReadConfigJson,
  runConfigText as sharedRunConfigText,
  type ConfigRefusal,
  type LoadedConfig as SharedLoadedConfig,
} from '@calab/project';
import type { ParamSchema } from '@calab/core';
import { CALA_SPEC } from './cala-app.ts';
import type { ParamsLayer } from './run-params.ts';
import { exportRunFile } from './result-file.ts';
import { errMsg } from './errors.ts';

export { isRefusal, type ConfigRefusal } from '@calab/project';

/** The params schema as the shared helpers type it. */
export const PARAMS_SCHEMA: ParamSchema = CALA_SPEC.params.schema;

/**
 * A source tag of a requested value (`docs/projects.md`, "Settings layers"): the project's defaults, the plan step, the
 * stream's overrides, a microscope preset (`preset:<id>`), a loaded file, set in the sheet, the
 * seed's source run (`seed`: its cell diameter), or the microscope the recording names (`detected:<id>`, the lowest layer).
 */
export type RequestSource =
  | 'project'
  | 'step'
  | 'stream'
  | 'ui'
  | 'seed'
  | `file:${string}`
  | `preset:${string}`
  | `detected:${string}`;

/** A cala config file as read. */
export type LoadedConfig = SharedLoadedConfig<ParamsLayer>;

/** The settings a cala run file's data-set values can be pinned as (pointer → value). */
export function derivedSettings(run: Record<string, unknown>): Record<string, unknown> {
  return sharedDerivedSettings(run, CALA_SPEC);
}

/** Read a cala config file's text. */
export function readConfig(
  text: string,
  name: string,
  opts: { pinDerived?: boolean } = {},
): LoadedConfig | ConfigRefusal {
  return sharedReadConfig<ParamsLayer>(text, name, CALA_SPEC, opts);
}

/** Read a parsed cala config: a `calab-config`, a cala run file or a bare params object. */
export function readConfigJson(
  json: unknown,
  name: string,
  opts: { pinDerived?: boolean } = {},
): LoadedConfig | ConfigRefusal {
  return sharedReadConfigJson<ParamsLayer>(json, name, CALA_SPEC, opts);
}

/**
 * Read a config from a dropped file: JSON (a config, a run file or params), or a cala export
 * (`.npz`), whose `meta_json.run` is the run file it was written with.
 */
export async function readConfigFile(
  file: File,
  opts: { pinDerived?: boolean } = {},
): Promise<LoadedConfig | ConfigRefusal> {
  const refuse = (message: string): ConfigRefusal => ({ message, errors: [] });
  if (!file.name.toLowerCase().endsWith('.npz')) {
    let text: string;
    try {
      text = await file.text();
    } catch (e) {
      return refuse(errMsg(e));
    }
    return readConfig(text, file.name, opts);
  }
  let run: Record<string, unknown> | null;
  try {
    run = await exportRunFile(file);
  } catch (e) {
    return refuse(errMsg(e));
  }
  if (!run)
    return refuse(
      'This export is older than the run file (format 8): it does not carry its settings.',
    );
  return readConfigJson(run, file.name, opts);
}

/** The text of a cala config file holding `params`, each value tagged with its source. */
export function configText(
  params: ParamsLayer,
  sources: Record<string, RequestSource>,
  opts: { note?: string; ignored?: Record<string, unknown> } = {},
): string {
  return sharedConfigText(CALA_SPEC, params, sources, opts);
}

/** The config file of a cala run: what it asked for, without what the data set (null: none). */
export function runConfigText(run: object, note?: string): string | null {
  return sharedRunConfigText(CALA_SPEC, run, note);
}
