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
  JOINT_SUBSET_DEFAULTS,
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
import {
  numSubsets,
  subsetsPerSession,
  targetCoverage,
  aspectRatio,
  seed,
  subsetPlan,
} from './subset-store.ts';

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
      subsets_per_session: subsetsPerSession(),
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
 * default (for the number of subsets, the default rule: one per solver worker; for coverage and
 * aspect of a run over several sessions, `joint` true, the Joint defaults), else `ui` (CaDecon
 * reads no project or file layers).
 */
export function paramSources(params: CadeconParams, joint = false): Record<string, string> {
  const out: Record<string, string> = {};
  const jointDefault: Record<string, number> = {
    '/subsets/target_coverage': JOINT_SUBSET_DEFAULTS.target_coverage,
    '/subsets/aspect_ratio': JOINT_SUBSET_DEFAULTS.aspect_ratio,
  };
  for (const f of schemaFields(CADECON_PARAMS_SCHEMA_DOC)) {
    const v = getAt(params, f.pointer);
    const byDefault =
      f.pointer === '/subsets/num_subsets'
        ? v === resolveWorkerCount()
        : joint && f.pointer in jointDefault
          ? v === jointDefault[f.pointer]
          : v === f.default;
    out[f.pointer] = byDefault ? 'default' : 'ui';
  }
  return out;
}

/** What the run on screen was started with; null before any run. */
export interface RunSnapshot {
  params: CadeconParams;
  /** Where the run's subsets went: per session, and their size in frames and rows. */
  subsets: { perSession: number[]; frames: number; cells: number };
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
  const plan = subsetPlan();
  setRunSnapshot({
    params: currentParams(),
    subsets: { perSession: plan.perSession, frames: plan.tSub, cells: plan.nSub },
    data,
    started: now.toISOString(),
    stoppedByUser: false,
  });
}

/** Record that the user stopped the run on screen (called by `stopRun`). */
export function markRunStopped(): void {
  setRunSnapshot((s) => (s ? { ...s, stoppedByUser: true } : s));
}

/** How a run ended, as the run observer is told. */
export type RunEnd = 'complete' | 'error' | 'reset';

/** Whoever follows the run's life (the project store writes the run file at its start and end). */
export interface RunObserver {
  /** The solver run just started on the data of `snapshotRunStart`. */
  started(): void;
  /** The run on screen ended: `complete` (also when stopped by the user), `error`, or `reset`. */
  ended(how: RunEnd): void;
}

let observer: RunObserver | null = null;

/** Set the one run observer (null clears it). */
export function setRunObserver(o: RunObserver | null): void {
  observer = o;
}

/** Tell the observer a run started (called by `startRun`, once the run is `running`). */
export function notifyRunStarted(): void {
  observer?.started();
}

/** Tell the observer the run on screen ended. */
export function notifyRunEnded(how: RunEnd): void {
  observer?.ended(how);
}
