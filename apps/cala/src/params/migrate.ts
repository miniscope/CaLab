/**
 * Stored cala params brought up to this build's layout version: the TS mirror of
 * `crates/cala/src/params/migrate.rs`, so the synchronous readers (config files, the project's
 * defaults) can migrate without the wasm module. A vitest checks each step against the wasm
 * `migrateParams`.
 */
import { CALA_PARAMS_VERSION } from './schema.ts';

type Params = Record<string, unknown>;

const isObject = (v: unknown): v is Params =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Version 2 split the physical cell diameter into the cell body and the footprint spread: a
 * version 1 `scales.expected_cell_diameter_um` (the footprint in µm) becomes
 * `scales.cell_body_diameter_um` with `scales.footprint_spread` 1, so it gives the same pixels.
 */
function v1ToV2(params: Params): Params {
  const scales = params.scales;
  if (scales === undefined) return params;
  if (!isObject(scales)) throw new Error('scales must be an object');
  if (!('expected_cell_diameter_um' in scales)) return params;
  const { expected_cell_diameter_um: um, ...rest } = scales;
  const next: Params =
    um === null ? rest : { ...rest, cell_body_diameter_um: um, footprint_spread: 1 };
  return { ...params, scales: next };
}

/** Version 3 made `seed.from` an object: a version 2 string named the past run (`{run}`). */
function v2ToV3(params: Params): Params {
  const seed = params.seed;
  if (seed === undefined) return params;
  if (!isObject(seed)) throw new Error('seed must be an object');
  if (typeof seed.from !== 'string') return params;
  return { ...params, seed: { ...seed, from: { run: seed.from } } };
}

/** Steps by the version they read. */
const STEPS: Record<number, (p: Params) => Params> = { 1: v1ToV2, 2: v2ToV3 };

/** `params`, stored at layout version `from`, at this build's version; throws when it cannot. */
export function migrateParams(params: unknown, from: number): Params {
  if (!isObject(params)) throw new Error('params must be an object');
  if (from > CALA_PARAMS_VERSION)
    throw new Error(
      `params version ${from} is newer than this build's ${CALA_PARAMS_VERSION}; not read`,
    );
  let p = params;
  for (let v = from; v < CALA_PARAMS_VERSION; v++) {
    const step = STEPS[v];
    if (!step) throw new Error(`no migration from params version ${v}`);
    p = step(p);
  }
  return p;
}
