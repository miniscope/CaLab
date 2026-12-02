/**
 * CaBaNA in the shared project layer (`@calab/project` `registerApp`). Importing this module
 * registers two apps:
 *
 * - `cabana`: the analyses (params schema generated from `crates/cabana`; one `session` step per
 *   session; a session result is `cabana-results.npz` (place cells), `cabana-auroc.npz` or `cabana-peth.npz`, written by the analysis workspaces).
 * - `behavior`: the behaviour import. A run of it reads the files registered on a session and writes
 *   the session's `calab-behavior` artifact. It is its own app so that a newer analysis run never
 *   becomes "the current behaviour" of a session: results are picked per app and target.
 */
import { registerApp, BEHAVIOR_FILE, BEHAVIOR_FORMAT } from '@calab/project';
import type { ParamSchema } from '@calab/core';
import { CABANA_PARAMS_SCHEMA, CABANA_PARAMS_VERSION } from '../params/schema.ts';
import {
  BEHAVIOR_APP,
  BEHAVIOR_PARAMS_SCHEMA_NAME,
  BEHAVIOR_PARAMS_VERSION,
  CABANA_APP,
  CABANA_PARAMS_SCHEMA_NAME,
} from './app-ids.ts';

export {
  BEHAVIOR_APP,
  BEHAVIOR_PARAMS_SCHEMA_NAME,
  BEHAVIOR_PARAMS_VERSION,
  CABANA_APP,
  CABANA_PARAMS_SCHEMA_NAME,
};

/** The artifact kind of one session's analysis results. */
export const CABANA_RESULTS = 'cabana-results';
/** Its file name, in the session's folder below the run folder. */
export const CABANA_RESULTS_FILE = 'cabana-results.npz';
/** The artifact kind of one session's auROC results and its file name. */
export const CABANA_AUROC = 'cabana-auroc';
export const CABANA_AUROC_FILE = 'cabana-auroc.npz';
/** The artifact kind of one session's PETH results and its file name. */
export const CABANA_PETH = 'cabana-peth';
export const CABANA_PETH_FILE = 'cabana-peth.npz';
/** CaBaNA's plan-step kinds: one analysis run of one session. */
export const CABANA_STEP_KINDS = ['session'] as const;

/** The plan-step kind of the behaviour import. */
export const BEHAVIOR_STEP_KINDS = ['import'] as const;

/**
 * The choices an import cannot read from its files (`importBehavior` options), recorded in the run
 * file. Each is `null` until the user answers: an import never assumes them.
 */
export const BEHAVIOR_IMPORT_SCHEMA: ParamSchema = {
  type: 'object',
  title: 'Behaviour import',
  properties: {
    position_units: {
      type: ['string', 'null'],
      enum: ['px', 'cm', null],
      title: 'Position units',
      description: 'The units of the position file.',
      default: null,
      'x-unit': 'none',
      'x-level': 'main',
    },
    event_clock: {
      type: ['string', 'null'],
      enum: ['camera', 'neural', null],
      title: 'Event clock',
      description: 'The clock the epochs and markers were scored on.',
      default: null,
      'x-unit': 'none',
      'x-level': 'main',
    },
    camera_timestamps: {
      type: ['string', 'null'],
      title: 'Camera time stamps',
      description: 'The Miniscope-format time-stamp file that is the behaviour camera’s.',
      default: null,
      'x-unit': 'none',
      'x-level': 'main',
    },
  },
  'x-params-version': BEHAVIOR_PARAMS_VERSION,
};

/** CaBaNA's registration. */
export const CABANA_SPEC = registerApp({
  app: CABANA_APP,
  params: {
    version: CABANA_PARAMS_VERSION,
    schemaName: CABANA_PARAMS_SCHEMA_NAME,
    schema: CABANA_PARAMS_SCHEMA,
  },
  stepKinds: CABANA_STEP_KINDS,
  artifacts: [
    { name: CABANA_RESULTS, file: CABANA_RESULTS_FILE, scope: 'session' },
    { name: CABANA_AUROC, file: CABANA_AUROC_FILE, scope: 'session' },
    { name: CABANA_PETH, file: CABANA_PETH_FILE, scope: 'session' },
  ],
});

/** The behaviour import's registration. */
export const BEHAVIOR_SPEC = registerApp({
  app: BEHAVIOR_APP,
  params: {
    version: BEHAVIOR_PARAMS_VERSION,
    schemaName: BEHAVIOR_PARAMS_SCHEMA_NAME,
    schema: BEHAVIOR_IMPORT_SCHEMA,
  },
  stepKinds: BEHAVIOR_STEP_KINDS,
  artifacts: [{ name: BEHAVIOR_FORMAT, file: BEHAVIOR_FILE, scope: 'session' }],
});
