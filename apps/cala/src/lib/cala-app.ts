/**
 * cala as the shared project layer sees it (`@calab/project` `registerApp`): its params, the
 * plan-step kinds it runs and the artifact its runs write. Importing this module registers cala.
 */
import { getAt, setAt, type ParamSchema } from '@calab/core';
import { addSteps, registerApp, type Plan } from '@calab/project';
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

/** Whether `kind` is one of cala's step kinds. */
export function isCalaStepKind(kind: unknown): kind is CalaStepKind {
  return (CALA_STEP_KINDS as readonly unknown[]).includes(kind);
}

/**
 * Add cala steps for `refs`, ordered as in `order` (the table's order): `separate` makes one
 * step per stream, `joint` one step through all of them (a single stream is a Separate step).
 * A stream leaves the cala step it was pending in, and a Joint step left with one stream is
 * Separate. Running steps and other apps' steps are not touched.
 */
export function addCalaSteps(
  plan: Plan,
  kind: 'separate' | 'joint',
  refs: readonly string[],
  order: readonly string[],
): Plan {
  const pick = new Set(refs);
  const streams = order.filter((r) => pick.has(r));
  for (const r of refs) if (!streams.includes(r)) streams.push(r);
  const groups = kind === 'joint' && streams.length > 1 ? [streams] : streams.map((r) => [r]);
  return addSteps(
    plan,
    CALA_APP,
    groups.map((g) => ({ kind: g.length > 1 ? 'joint' : 'separate', streams: g })),
    (s) => (s.kind === 'joint' && s.streams.length === 1 ? 'separate' : s.kind),
  );
}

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
