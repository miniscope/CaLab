/**
 * cala as the shared project layer sees it (`@calab/project` `registerApp`): its params, the
 * plan-step kinds it runs and the artifact its runs write. Importing this module registers cala.
 */
import { getAt, setAt, type ParamSchema } from '@calab/core';
import { registerApp } from '@calab/project';
import { CALA_PARAMS_SCHEMA, CALA_PARAMS_VERSION } from '../params/schema.ts';
import { migrateParams } from '../params/migrate.ts';

/** cala's app id: its key in every project file, the suffix of its run ids. */
export const CALA_APP = 'cala';
/** The `config.schema` name of cala's params. */
export const CALA_PARAMS_SCHEMA_NAME = 'cala-params';
/** The artifact kind each written stream of a cala run holds. */
export const CALA_EXPORT = 'cala-export';
/** Its file name, in the stream's folder below the run folder. */
export const CALA_EXPORT_FILE = 'cala-export.npz';

/**
 * cala's plan-step kinds (`docs/projects.md`, "Run plans"): `separate` runs one stream with a
 * library of its own, `joint` one library through several streams in order, `apply` a library
 * from a linked run.
 */
export const CALA_STEP_KINDS = ['separate', 'joint', 'apply'] as const;
export type CalaStepKind = (typeof CALA_STEP_KINDS)[number];

/** The Speed block's pointer. */
const SPEED = '/compute/speed';

/** The field each Speed mode reads (Max reads none). */
const SPEED_MODE_FIELD: Record<string, string | undefined> = {
  fixed: 'fps',
  curve: 'curve',
  auto: 'auto_budget',
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A run file's request as a config: with the Speed block the run ran at (its mode and the one
 * field that mode reads). A run at Max asked for nothing there, and the target speed changes
 * results.
 */
function requestOfRun(
  run: Record<string, unknown>,
  requested: Record<string, unknown>,
): Record<string, unknown> {
  const config = isObject(run.config) ? run.config : {};
  const speed = isObject(config.resolved) ? getAt(config.resolved, SPEED) : undefined;
  if (!isObject(speed)) return requested;
  const field = typeof speed.mode === 'string' ? SPEED_MODE_FIELD[speed.mode] : undefined;
  return setAt(requested, SPEED, {
    ...(speed.mode !== undefined ? { mode: speed.mode } : {}),
    ...(field !== undefined && speed[field] !== undefined ? { [field]: speed[field] } : {}),
  });
}

/** cala's registration. */
export const CALA_SPEC = registerApp({
  app: CALA_APP,
  params: {
    version: CALA_PARAMS_VERSION,
    schemaName: CALA_PARAMS_SCHEMA_NAME,
    schema: CALA_PARAMS_SCHEMA as unknown as ParamSchema,
    migrate: migrateParams,
    fromRun: requestOfRun,
  },
  stepKinds: CALA_STEP_KINDS,
  artifacts: [{ name: CALA_EXPORT, file: CALA_EXPORT_FILE, scope: 'stream' }],
});
