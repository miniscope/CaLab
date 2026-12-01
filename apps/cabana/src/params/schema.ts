/**
 * The CaBaNA params schema, generated from the Rust structs in `crates/cabana/src/params`
 * (`npm run gen:params`). This module is the one TS import of the schema file;
 * `cabana-params.d.ts` holds its types.
 */
import schemaJson from '../../../../crates/cabana/schema/cabana-params.schema.json';
import type { ParamSchema } from '@calab/core';
import type { CabanaParams } from './cabana-params.d.ts';

/** The params schema, with every field's default and metadata. */
export const CABANA_PARAMS_SCHEMA = schemaJson as unknown as ParamSchema;

/** The params layout version of this build. */
export const CABANA_PARAMS_VERSION: number = schemaJson['x-params-version'];

/** The defaults the schema states, as one params object. */
export function schemaDefaults(): CabanaParams {
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(schemaJson.properties)) {
    out[k] = (p as { default: unknown }).default;
  }
  return out as unknown as CabanaParams;
}
