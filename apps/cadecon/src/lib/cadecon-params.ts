/**
 * CaDecon's params schema (`cadecon-params`, layout version 1): the settings a run is made with,
 * in four blocks (`subsets`, `algorithm`, `convergence`, `solver`). It is the only place their
 * defaults are written: the stores (`algorithm-store.ts`, `subset-store.ts`) start from
 * `CADECON_DEFAULTS`. Written into a project run file's `config` (`cadecon-app.ts`).
 *
 * The schema is provisional: it lists the settings the stores hold, and gains its `x-level` and
 * unit metadata when CaDecon reads params from a project or a config file.
 */
import { CONVERGENCE_RANGES, type ParamSchema, type ParamSchemaNode } from '@calab/core';
import { DEFAULT_MAX_FIRING_RATE, MAX_FIRING_RATE_LIMIT } from './max-firing-rate.ts';

/** The app id of CaDecon's entries in project files. */
export const CADECON_APP = 'cadecon';
/** The artifact a CaDecon run writes per stream. */
export const CADECON_ARTIFACT = 'cadecon-activity';

/** The params layout version this build writes. */
export const CADECON_PARAMS_VERSION = 1;
/** The `config.schema` name in run files. */
export const CADECON_PARAMS_SCHEMA = 'cadecon-params';

const range = (r: { min: number; max: number; default: number }, type: 'number' | 'integer') =>
  ({ type, minimum: r.min, maximum: r.max, default: r.default }) satisfies ParamSchemaNode;

/** CaDecon's params schema. */
export const CADECON_PARAMS_SCHEMA_DOC: ParamSchema = {
  title: 'CaDecon params',
  type: 'object',
  'x-params-version': CADECON_PARAMS_VERSION,
  properties: {
    subsets: {
      title: 'Subsets',
      type: 'object',
      properties: {
        num_subsets: {
          title: 'Subsets',
          description:
            'Subset rectangles per iteration of a one-session run. Fixed, not tied to the number of ' +
            'solver workers, so the same data and settings give the same kernel on any machine. ' +
            'A run over several sessions records the total it placed.',
          type: 'integer',
          minimum: 1,
          default: 8,
        },
        subsets_per_session: {
          title: 'Subsets per session',
          description:
            'Subsets per session of mean length in a run over several sessions (a Joint load); each session gets this many in proportion to its length, at least 3. Unused by a one-session run.',
          type: 'integer',
          minimum: 1,
          default: 8,
        },
        target_coverage: {
          title: 'Coverage',
          description: 'Fraction of the cells x frames area the subsets cover, in (0, 1].',
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 1,
          default: 0.25,
        },
        aspect_ratio: {
          title: 'Aspect ratio',
          description: 'Frames-to-cells shape of a subset relative to the whole matrix.',
          type: 'number',
          exclusiveMinimum: 0,
          default: 1,
        },
        seed: {
          title: 'Seed',
          description: 'Seed of the subset tiling.',
          type: 'integer',
          default: 42,
        },
      },
    },
    algorithm: {
      title: 'Algorithm',
      type: 'object',
      properties: {
        max_firing_rate_hz: {
          title: 'Max firing rate',
          description:
            'Highest burst rate, spikes/s: caps events per frame at max(1, round(rate / fs)).',
          type: 'number',
          exclusiveMinimum: 0,
          maximum: MAX_FIRING_RATE_LIMIT,
          default: DEFAULT_MAX_FIRING_RATE,
          'x-unit': 'Hz',
        },
        hp_filter: {
          title: 'High-pass filter',
          type: 'boolean',
          default: true,
        },
        lp_filter: {
          title: 'Low-pass filter',
          type: 'boolean',
          default: true,
        },
        max_iterations: {
          title: 'Max iterations',
          type: 'integer',
          minimum: 1,
          default: 30,
        },
      },
    },
    convergence: {
      title: 'Convergence',
      type: 'object',
      properties: {
        tol: {
          title: 'Tolerance',
          description: 'Peak-normalized kernel RMSE between iterations below which one is stable.',
          ...range(CONVERGENCE_RANGES.convergenceTol, 'number'),
        },
        patience: {
          title: 'Patience',
          description: 'Consecutive stable iterations before convergence.',
          ...range(CONVERGENCE_RANGES.convergencePatience, 'integer'),
        },
        min_iterations: {
          title: 'Min iterations',
          ...range(CONVERGENCE_RANGES.convergenceMinIters, 'integer'),
        },
        final_selection_window: {
          title: 'Final selection window',
          description: 'Trailing iterates whose kernel shapes are median-combined.',
          ...range(CONVERGENCE_RANGES.finalSelectionWindow, 'integer'),
        },
      },
    },
    solver: {
      title: 'Solver',
      type: 'object',
      properties: {
        trace_fista_max_iters: {
          title: 'Trace FISTA iterations',
          type: 'integer',
          minimum: 1,
          default: 500,
        },
        trace_fista_tol: {
          title: 'Trace FISTA tolerance',
          type: 'number',
          exclusiveMinimum: 0,
          default: 1e-4,
        },
        kernel_fista_max_iters: {
          title: 'Kernel FISTA iterations',
          type: 'integer',
          minimum: 1,
          default: 200,
        },
        kernel_fista_tol: {
          title: 'Kernel FISTA tolerance',
          type: 'number',
          exclusiveMinimum: 0,
          default: 1e-4,
        },
        kernel_smooth_lambda: {
          title: 'Kernel smoothness',
          description: 'TV-L1 penalty of the kernel estimate; 0: none.',
          type: 'number',
          minimum: 0,
          default: 0,
        },
      },
    },
  },
};

/** The settings of one run, in the schema's layout. */
export interface CadeconParams {
  subsets: {
    num_subsets: number;
    subsets_per_session: number;
    target_coverage: number;
    aspect_ratio: number;
    seed: number;
  };
  algorithm: {
    max_firing_rate_hz: number;
    hp_filter: boolean;
    lp_filter: boolean;
    max_iterations: number;
  };
  convergence: {
    tol: number;
    patience: number;
    min_iterations: number;
    final_selection_window: number;
  };
  solver: {
    trace_fista_max_iters: number;
    trace_fista_tol: number;
    kernel_fista_max_iters: number;
    kernel_fista_tol: number;
    kernel_smooth_lambda: number;
  };
}

/** The schema's defaults, block by block. */
function defaultsOf(schema: ParamSchema): CadeconParams {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [block, node] of Object.entries(schema.properties)) {
    out[block] = {};
    for (const [key, field] of Object.entries(node.properties ?? {}))
      out[block][key] = field.default;
  }
  return out as unknown as CadeconParams;
}

/** Every setting's default. */
export const CADECON_DEFAULTS: CadeconParams = defaultsOf(CADECON_PARAMS_SCHEMA_DOC);

/**
 * The subset geometry a run over several sessions starts from, in place of the schema's
 * defaults: wide windows (about 7 minutes of a 10-minute session at 8 subsets per session), so
 * each subset holds enough events of its few cells for its kernel fit. The stores switch to these when a Joint load replaces one-session data,
 * and back when one-session data replaces a Joint load.
 */
export const JOINT_SUBSET_DEFAULTS = { target_coverage: 0.5, aspect_ratio: 7.5 } as const;
