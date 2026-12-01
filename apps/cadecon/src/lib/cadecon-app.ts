/**
 * CaDecon in the shared project layer: its registration (`registerApp`: params schema, the
 * `session` step kind, the `cadecon-activity` artifact per stream) and the settings of the run
 * on screen, as its run file records them.
 */
import { createSignal } from 'solid-js';
import { schemaFields, getAt } from '@calab/core';
import { registerApp } from '@calab/project';
import { resolveWorkerCount } from '@calab/compute';
import {
  CADECON_APP,
  CADECON_ARTIFACT,
  CADECON_PARAMS_SCHEMA,
  CADECON_PARAMS_SCHEMA_DOC,
  CADECON_PARAMS_VERSION,
  type CadeconParams,
} from './cadecon-params.ts';
import {
  maxFiringRate,
  hpFilterEnabled,
  lpFilterEnabled,
  maxIterations,
  convergenceTol,
  convergencePatience,
  convergenceMinIters,
  finalSelectionWindow,
  traceFistaMaxIters,
  traceFistaTol,
  kernelFistaMaxIters,
  kernelFistaTol,
  kernelSmoothLambda,
} from './algorithm-store.ts';
import { numSubsets, targetCoverage, aspectRatio, seed } from './subset-store.ts';

/** CaDecon's registration with the project layer. */
export const CADECON_SPEC = registerApp({
  app: CADECON_APP,
  params: {
    version: CADECON_PARAMS_VERSION,
    schemaName: CADECON_PARAMS_SCHEMA,
    schema: CADECON_PARAMS_SCHEMA_DOC,
  },
  stepKinds: ['session'],
  artifacts: [{ name: CADECON_ARTIFACT, file: 'cadecon-activity.npz', scope: 'stream' }],
});

/** The settings in the stores now. */
export function currentParams(): CadeconParams {
  return {
    subsets: {
      num_subsets: numSubsets(),
      target_coverage: targetCoverage(),
      aspect_ratio: aspectRatio(),
      seed: seed(),
    },
    algorithm: {
      max_firing_rate_hz: maxFiringRate(),
      hp_filter: hpFilterEnabled(),
      lp_filter: lpFilterEnabled(),
      max_iterations: maxIterations(),
    },
    convergence: {
      tol: convergenceTol(),
      patience: convergencePatience(),
      min_iterations: convergenceMinIters(),
      final_selection_window: finalSelectionWindow(),
    },
    solver: {
      trace_fista_max_iters: traceFistaMaxIters(),
      trace_fista_tol: traceFistaTol(),
      kernel_fista_max_iters: kernelFistaMaxIters(),
      kernel_fista_tol: kernelFistaTol(),
      kernel_smooth_lambda: kernelSmoothLambda(),
    },
  };
}

/**
 * A run file's `config.sources` for `params`: each setting's pointer, `default` when it equals the
 * schema's default (for the number of subsets, the default rule: one per solver worker), else
 * `ui` (CaDecon reads no project or file layers).
 */
export function paramSources(params: CadeconParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of schemaFields(CADECON_PARAMS_SCHEMA_DOC)) {
    const v = getAt(params, f.pointer);
    const byDefault =
      f.pointer === '/subsets/num_subsets' ? v === resolveWorkerCount() : v === f.default;
    out[f.pointer] = byDefault ? 'default' : 'ui';
  }
  return out;
}

/** What the run on screen was started with; null before any run. */
export interface RunSnapshot {
  params: CadeconParams;
  /** The trace matrix the run was started on (identity: results belong to this data only). */
  data: unknown;
  /** When it started, ISO time. */
  started: string;
  /** Set when the user stopped it before it ended. */
  stoppedByUser: boolean;
}

const [runSnapshot, setRunSnapshot] = createSignal<RunSnapshot | null>(null);

/** The settings and start time of the run on screen (the sliders may have moved since). */
export { runSnapshot };

/** Record the settings a run starts with (called by `startRun`). */
export function snapshotRunStart(data: unknown, now: Date = new Date()): void {
  setRunSnapshot({
    params: currentParams(),
    data,
    started: now.toISOString(),
    stoppedByUser: false,
  });
}

/** Record that the user stopped the run on screen (called by `stopRun`). */
export function markRunStopped(): void {
  setRunSnapshot((s) => (s ? { ...s, stoppedByUser: true } : s));
}
