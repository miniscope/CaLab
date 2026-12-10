/**
 * What each CaLab app declares to the shared project layer (`registerApp`): its params schema,
 * the plan-step kinds it runs and the artifacts its runs write. The shared layer never looks
 * inside a params block or an artifact; it stores an app's partial params by app id, reads them
 * only at the app's params version (never migrated), and names plan steps of a kind their app
 * does not declare (`unknownStepKinds`).
 *
 * An app registers itself when its bundle loads. Another app's entries in a project file are
 * kept as they are when that app is not registered in this bundle (cala never registers CaBaNA).
 */
import { deleteAt, type ParamSchema } from '@calab/core';
import type { ProjectFile } from './generated/files';

/** What a result covers: one stream, one session, several sessions, or the whole project. */
export type ResultScope = 'stream' | 'session' | 'sessions' | 'project';

/** A kind of file an app's runs write, one per result. */
export interface AppArtifact {
  /** The artifact kind, written into each result (`cala-export`). */
  name: string;
  /** Its file name inside the result's folder (`cala-export.npz`). */
  file: string;
  /** What one artifact covers. */
  scope: ResultScope;
}

/** An app's params: one JSON Schema (with the `x-` field metadata) at one layout version. */
export interface AppParamsSpec {
  /** The params layout version this build reads and writes. */
  version: number;
  /** The `config.schema` name written into run files, e.g. `cala-params`. */
  schemaName: string;
  schema: ParamSchema;
  /**
   * Older layout versions this build still reads, each with the fields that version had and this
   * one does not (JSON pointers; a pointer covers its subtree). Every other field of such a
   * version means the same in this one, so its params are read with those fields left out.
   * Absent, or a version not listed: only `version` is read.
   */
  dropped?: Readonly<Record<number, readonly string[]>>;
  /**
   * Per older version it reads, a rewrite of its params into this version's meaning, applied
   * before `dropped`: for a field whose value this version carries in another field. Pure; it
   * returns the params it is given when nothing applies.
   */
  migrate?: Readonly<Record<number, (params: Record<string, unknown>) => Record<string, unknown>>>;
}

/** What an app registers. */
export interface AppSpec {
  /** `cala`, `cadecon`, `cabana`, ...: the key of the app's entries in every project file. */
  app: string;
  params: AppParamsSpec;
  /** The plan-step kinds the app runs (a step's and a run's `kind`). */
  stepKinds: readonly string[];
  /** The artifacts its runs write. */
  artifacts: readonly AppArtifact[];
}

const registry = new Map<string, AppSpec>();

/** Register (or replace) an app; returns the spec, so the app can keep it as a constant. */
export function registerApp<S extends AppSpec>(spec: S): S {
  registry.set(spec.app, spec);
  return spec;
}

/** The registered spec of `app`, or null when this bundle did not register it. */
export function registeredApp(app: string): AppSpec | null {
  return registry.get(app) ?? null;
}

/** The registered spec of `app`; throws when the app never registered. */
export function appSpec(app: string): AppSpec {
  const a = registry.get(app);
  if (!a) throw new Error(`App "${app}" is not registered.`);
  return a;
}

/** Artifact `name` of `app`'s spec; throws when the app does not declare it. */
export function appArtifact(spec: AppSpec, name: string): AppArtifact {
  const a = spec.artifacts.find((x) => x.name === name);
  if (!a) throw new Error(`${spec.app} declares no artifact "${name}".`);
  return a;
}

/**
 * `params` of layout `version` as the app's current layout (`AppParamsSpec.dropped`): as they are
 * at the current version, migrated (`AppParamsSpec.migrate`) and without the dropped fields at an older version it lists, else null (a
 * version it does not read).
 */
export function paramsAtVersion(
  spec: AppSpec,
  version: unknown,
  params: Record<string, unknown>,
): Record<string, unknown> | null {
  if (version === spec.params.version) return params;
  const gone = typeof version === 'number' ? spec.params.dropped?.[version] : undefined;
  if (!gone) return null;
  let out = spec.params.migrate?.[version as number]?.(params) ?? params;
  for (const ptr of gone) out = deleteAt(out, ptr);
  return out;
}

/**
 * A project's default params for an app: `{}` when the project sets none. Params of a layout
 * version the app does not read (`paramsAtVersion`) are an error.
 */
export function projectDefaults(
  project: Pick<ProjectFile, 'defaults'>,
  spec: AppSpec,
): { params: Record<string, unknown> } | { error: string } {
  const d = project.defaults[spec.app];
  if (!d) return { params: {} };
  const v = spec.params.version;
  const params = paramsAtVersion(spec, d.params_version, d.params);
  if (!params)
    return {
      error: `The project's ${spec.app} defaults are params version ${d.params_version}; this ${spec.app} reads version ${v} only.`,
    };
  return { params };
}
