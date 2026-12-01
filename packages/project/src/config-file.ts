/**
 * Config files (`calab-config`): the params a user asked for in one app, without session ids, so
 * one file moves between recordings and animals. The app is named in the file and its params
 * spec (`apps.ts`) is passed in by the caller.
 *
 * A file is JSON; `//` and block comments are accepted on read and never written. Its `params`
 * is a partial params object: missing keys take their defaults. A read checks it against the
 * app's schema: a value out of range or of the wrong type refuses the file; a key that is not a
 * params field is listed as a warning and kept (a save writes it back), but never reaches a run.
 *
 * Three things read as a config: a `calab-config`, a run file of the same app (its
 * `config.requested`), and a bare partial params object.
 */
import {
  checkLayer,
  deleteAt,
  errMsg,
  getAt,
  layerEntries,
  parseJsonWithComments,
  schemaFields,
  setAt,
  type ParamIssue,
  type UnknownParam,
} from '@calab/core';
import type { AppSpec } from './apps.ts';
import { FORMATS } from './formats.ts';

/** The `format` string of a config file. */
export const CONFIG_FORMAT = 'calab-config';
/** The envelope version of the config files this build writes and reads. */
export const CONFIG_VERSION = 1;

/** The source tag of a value the recording named (the app's lowest layer), `detected:<id>`. */
export const DETECTED_PREFIX = 'detected:';

/** A config file as read. */
export interface LoadedConfig<L extends object = Record<string, unknown>> {
  /** The file's name (the `file:<name>` source tag). */
  name: string;
  /** Its params that are params fields: a valid partial layer. */
  layer: L;
  /** Keys that are not params fields, with a suggestion when one is close. */
  unknown: UnknownParam[];
  /** The values of those keys, as given (kept so a save writes them back). */
  ignored: Record<string, unknown>;
  /** The file's `note`, if any. */
  note?: string;
  /** What the file was: a config, a run file's request, or a bare params object. */
  kind: 'config' | 'run' | 'params';
  /**
   * A run file: the values the data set (`derived`) and those its recording named, that can be
   * pinned as settings, pointer → value. Absent: none.
   */
  derived?: Record<string, unknown>;
  /** The derived values pinned into `layer` (a read with `pinDerived`). */
  pinned?: string[];
}

/** Why a file could not be loaded. */
export interface ConfigRefusal {
  message: string;
  /** Values that break the schema, by pointer. */
  errors: ParamIssue[];
}

/** The written form of a config file. */
export interface ConfigFile {
  format: typeof CONFIG_FORMAT;
  version: number;
  /** The app whose params these are. */
  app: string;
  params_version: number;
  note?: string;
  /** Every requested value (and any kept unknown key). */
  params: Record<string, unknown>;
  /** JSON pointer → where the value came from when it was saved (`ui`, `file:<name>`, ...). */
  sources: Record<string, string>;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const refuse = (message: string, errors: ParamIssue[] = []): ConfigRefusal => ({
  message,
  errors,
});

/** True when a read refused the file. */
export function isRefusal<L extends object>(
  r: LoadedConfig<L> | ConfigRefusal,
): r is ConfigRefusal {
  return 'message' in r;
}

/** The pointers of a run file's request that its recording named (`detected:<id>` sources). */
function detectedPointers(run: Record<string, unknown>): string[] {
  const config = isObject(run.config) ? run.config : {};
  const sources = isObject(config.sources) ? config.sources : {};
  return Object.entries(sources)
    .filter(([, tag]) => typeof tag === 'string' && tag.startsWith(DETECTED_PREFIX))
    .map(([ptr]) => ptr);
}

/**
 * The settings a run file's data-set values can be pinned as: pointer of the setting → value.
 * They are its `derived` values that are settings of a plain value, and the requested values its
 * recording named (`detected:<id>`). A derived value whose pointer is not a setting is left out.
 */
export function derivedSettings(
  run: Record<string, unknown>,
  spec: AppSpec,
): Record<string, unknown> {
  const derived = isObject(run.derived) ? run.derived : {};
  const fields = new Set(schemaFields(spec.params.schema).map((f) => f.pointer));
  const out: Record<string, unknown> = {};
  for (const [ptr, d] of Object.entries(derived)) {
    const value = isObject(d) ? d.value : undefined;
    if (fields.has(ptr) && (typeof value === 'number' || typeof value === 'boolean'))
      out[ptr] = value;
  }
  const config = isObject(run.config) ? run.config : {};
  const requested = isObject(config.requested) ? config.requested : {};
  for (const ptr of detectedPointers(run)) {
    const value = getAt(requested, ptr);
    if (fields.has(ptr) && value !== undefined) out[ptr] = value;
  }
  return out;
}

/** The params object a file carries, by its `format`. */
function paramsOf(
  file: Record<string, unknown>,
  spec: AppSpec,
): { params: unknown; kind: LoadedConfig['kind']; version: unknown } | ConfigRefusal {
  const app = spec.app;
  switch (file.format) {
    case CONFIG_FORMAT:
      if (file.app !== undefined && file.app !== app)
        return refuse(`This config is for ${String(file.app)}, not ${app}.`);
      if (typeof file.version === 'number' && file.version !== CONFIG_VERSION)
        return refuse(
          `Config version ${file.version}; this ${app} reads version ${CONFIG_VERSION}.`,
        );
      return { params: file.params ?? {}, kind: 'config', version: file.params_version };
    case FORMATS.run: {
      const header = isObject(file.run) ? file.run : {};
      if (header.app !== undefined && header.app !== app)
        return refuse(`This run file is of ${String(header.app)}, not ${app}.`);
      // What the run asked for, without the values its recording named (pinnable as derived).
      const config = isObject(file.config) ? file.config : {};
      let params: unknown = config.requested ?? {};
      if (isObject(params)) {
        let kept: Record<string, unknown> = params;
        for (const ptr of detectedPointers(file)) kept = deleteAt(kept, ptr);
        params = spec.params.fromRun ? spec.params.fromRun(file, kept) : kept;
      }
      return { params, kind: 'run', version: config.params_version };
    }
    case undefined: {
      // A config written by hand without its envelope keys.
      if (isObject(file.params))
        return { params: file.params, kind: 'config', version: file.params_version };
      // A bare partial params object: its keys are params blocks.
      const { params_version: version, ...rest } = file;
      return { params: rest, kind: 'params', version };
    }
    default:
      return refuse(`"${String(file.format)}" is not a config file ${app} reads.`);
  }
}

/**
 * Read a parsed config of `spec`'s app: a `calab-config`, a run file (its `config.requested`;
 * with `pinDerived` also the values the data set, as settings), or a bare params object.
 */
export function readConfigJson<L extends object = Record<string, unknown>>(
  json: unknown,
  name: string,
  spec: AppSpec,
  opts: { pinDerived?: boolean } = {},
): LoadedConfig<L> | ConfigRefusal {
  if (!isObject(json)) return refuse('Not a JSON object.');
  const got = paramsOf(json, spec);
  if ('message' in got) return got;
  const app = spec.app;
  const p = spec.params;
  if (got.version !== undefined && got.version !== p.version) {
    if (typeof got.version !== 'number' || got.version > p.version)
      return refuse(
        `Params version ${String(got.version)}; this ${app} reads version ${p.version}.`,
      );
    try {
      got.params = p.migrate(got.params, got.version);
    } catch (e) {
      return refuse(`Params version ${got.version}: ${errMsg(e)}`);
    }
  }
  if (!isObject(got.params)) return refuse('Its params are not an object.');
  const derived = got.kind === 'run' ? derivedSettings(json, spec) : {};
  const pinned = opts.pinDerived ? Object.keys(derived) : [];
  let params: Record<string, unknown> = got.params;
  for (const ptr of pinned) params = setAt(params, ptr, derived[ptr]);
  const check = checkLayer(p.schema, params);
  if (check.errors.length > 0)
    return refuse('Some values are outside what the settings allow.', check.errors);
  if (got.kind === 'params' && Object.keys(check.known).length === 0)
    return refuse(`No ${app} settings in this file.`);
  let ignored: Record<string, unknown> = {};
  for (const u of check.unknown) ignored = setAt(ignored, u.pointer, getAt(params, u.pointer));
  return {
    name,
    layer: check.known as L,
    unknown: check.unknown,
    ignored,
    ...(typeof json.note === 'string' ? { note: json.note } : {}),
    kind: got.kind,
    ...(Object.keys(derived).length > 0 ? { derived } : {}),
    ...(pinned.length > 0 ? { pinned } : {}),
  };
}

/** Read a config file's text (JSON; comments accepted). */
export function readConfig<L extends object = Record<string, unknown>>(
  text: string,
  name: string,
  spec: AppSpec,
  opts: { pinDerived?: boolean } = {},
): LoadedConfig<L> | ConfigRefusal {
  let json: unknown;
  try {
    json = parseJsonWithComments(text);
  } catch (e) {
    return refuse(`Not JSON: ${errMsg(e)}`);
  }
  return readConfigJson<L>(json, name, spec, opts);
}

/** `params` with the kept unknown keys put back (objects merged key by key). */
function mergeIgnored(
  params: Record<string, unknown>,
  ignored: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...params };
  for (const [k, v] of Object.entries(ignored)) {
    out[k] = isObject(v) && isObject(out[k]) ? mergeIgnored(out[k], v) : v;
  }
  return out;
}

/** The text of a config file of `spec`'s app holding `params`, each value tagged with its source. */
export function configText(
  spec: AppSpec,
  params: object,
  sources: Readonly<Record<string, string>>,
  opts: { note?: string; ignored?: Record<string, unknown> } = {},
): string {
  const kept: Record<string, string> = {};
  for (const ptr of layerEntries(spec.params.schema, params as Record<string, unknown>).keys()) {
    if (sources[ptr]) kept[ptr] = sources[ptr];
  }
  const file: ConfigFile = {
    format: CONFIG_FORMAT,
    version: CONFIG_VERSION,
    app: spec.app,
    params_version: spec.params.version,
    ...(opts.note ? { note: opts.note } : {}),
    params: mergeIgnored(params as Record<string, unknown>, opts.ignored ?? {}),
    sources: kept,
  };
  return JSON.stringify(file, null, 2) + '\n';
}

/**
 * The config file of a run (its run file's `config.requested`, tagged with the run's sources):
 * what the run asked for, without what the data set. Null when the run file has no usable request.
 */
export function runConfigText(spec: AppSpec, run: object, note?: string): string | null {
  const r = readConfigJson(run, 'run', spec);
  if (isRefusal(r)) return null;
  const config = (run as { config?: { sources?: unknown } }).config;
  const sources = isObject(config?.sources) ? (config.sources as Record<string, string>) : {};
  return configText(spec, r.layer, sources, {
    ...(note ? { note } : {}),
    ...(Object.keys(r.ignored).length > 0 ? { ignored: r.ignored } : {}),
  });
}
