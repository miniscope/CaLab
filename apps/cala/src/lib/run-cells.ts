/**
 * A Discover run's slow-loop options and the rules that tie them together, in one place.
 * `pipeline-store` sets them, the trace worker hands them to `FastLoop`, `FastLoop` puts them in
 * the slow loop's `init` (`SlowInit`), and `SlowRunner` reads them there. Every layer passes
 * them through `normalizeRunCells`, so a rule holds the same in each thread and for tests that
 * feed a layer directly.
 */
import { compressQuant } from './cala-wasm.ts';
import { runParams } from './run-params.ts';
import type { CellsSettings } from '../workers/frame-types.ts';
import type { CompressFeedOptions } from './compress-feed.ts';
import type { FastLoopOptions } from './fast-loop.ts';
import type { PipelinePlan } from './pipeline-plan.ts';
import type { FastLoopSetup } from './pipeline-types.ts';

/** The slow loop's run options (`CellsSettings`, `FastLoopOptions` and `SlowInit` share them). */
export interface RunCells {
  /**
   * Look-back (a recording's Discover; absent = off): the slow loop is built with the look-back
   * options (`LOOKBACK` in `lib/slow-runner.ts`, visit workers alike),
   * re-reads past frames through the look-back worker during Discover and settles after the
   * last frame (see `SlowRunner`). Stage C reports its back half's state periodically
   * (`PipelineStepResult` `backState`) for the look-back worker.
   */
  lookback?: boolean;
  /**
   * A live stream with `?factors` (absent = off): after the last frame the slow loop waits for the
   * stream's factors and settles on them (see `SlowRunner`). Without `lookback` the slow loop is
   * built with the cluster replay of `settle.on_factors` (`run-params.ts`; visit workers alike);
   * with it, Discover's look-back reads the factors as they are compressed (`lookbackFactors`).
   */
  factorSettle?: boolean;
  /** A recording with `?factors=file` (needs `lookback`): at Discover's end the settle may read the factors (`SlowRunner`). */
  factorFile?: boolean;
  /**
   * Discover's look-back reads the factors the run compresses (needs `lookback` and `compress`):
   * the compress worker taps its frames and windows to look-back worker 0 (`CompressInit.tap`,
   * `FactorTap`), and look-back requests carry the frames seen (`at`).
   */
  lookbackFactors?: boolean;
  /**
   * With `lookback` or `factorSettle`: the share of the final settle pass to read, in plan order
   * (a Final-settle level, `FINAL_SETTLE_LEVELS`), in (0, 1); absent = the whole pass.
   */
  settleFraction?: number;
  /**
   * With `settleFraction`: the level reads its share spread evenly over the plan (`spreadPlan`,
   * `windowPlan`) instead of the first part in plan order.
   */
  settleSpread?: true;
  /**
   * With `lookback`, a Joint run: the first stream frame of sessions 1.. (the plan's boundaries).
   * While Discover runs, look-back re-reads frames of the current session
   * only (`SlowLoop.setLookbackFloor`); the Final settle covers every session.
   */
  sessionStarts?: readonly number[];
  /**
   * The Discover visit rate's schedule (`SlowLoop.setVisitSchedule`, `discover/visitrate.rs`):
   * `fixed` (the default) or `auto`; it sets the visit cap and the target the frame-loop hold
   * aims at. Absent: no cap (`?debug&visitrate=off`).
   */
  visitSchedule?: 'auto' | 'fixed';
  /**
   * The frame engine's Final settle visit rate (`SETTLE.visitRate`), visits per settle frame fed: with visit
   * workers, a fixed count however fast the settle runs. Absent: visits whenever a visit worker
   * is free (`?debug&settlevisits=off`).
   */
  settleVisitRate?: number;
  /**
   * The frame-indexed schedule (every recording; absent for a live stream): at any speed, the fast
   * loop forwards every batch (waiting for a free buffer, `FastLoop.forwardRoom`) and adopts each
   * library at the frame it is stamped with; the slow worker hands out visits and look-back
   * requests at batch ends only, on fixed logical slots and lanes, and applies their results a
   * fixed number of frames later in hand-out order (`ApplyBarrier`), waiting for a late one; stage
   * A feeds every batch to the flat-field estimator and puts each map in force at a frame fixed by
   * the data (`FLAT_APPLY_LAG`). So results depend on the input and settings only. Absent: results
   * are applied as they arrive and a batch is dropped when the slow loop is busy.
   */
  repeatable?: boolean;
}

/**
 * The run options with their rules applied: `factorSettle` only without `factorFile`;
 * `factorFile`, `lookbackFactors` and `sessionStarts` only with `lookback`; `settleFraction` (and
 * `settleSpread`) only with `lookback` or `factorSettle` and below 1; `settleVisitRate` only above 0.
 * Fields that are off or at their default are absent. Idempotent; other keys of `c` are dropped.
 */
export function normalizeRunCells(c: RunCells): RunCells {
  const lookback = c.lookback === true;
  const factorFile = lookback && c.factorFile === true;
  const factorSettle = c.factorSettle === true && !factorFile;
  return {
    ...(lookback ? { lookback } : {}),
    ...(factorSettle ? { factorSettle } : {}),
    ...(factorFile ? { factorFile } : {}),
    ...(lookback && c.lookbackFactors === true ? { lookbackFactors: true } : {}),
    ...((lookback || factorSettle) && c.settleFraction !== undefined && c.settleFraction < 1
      ? { settleFraction: c.settleFraction, ...(c.settleSpread ? { settleSpread: true } : {}) }
      : {}),
    ...(lookback && c.sessionStarts?.length ? { sessionStarts: [...c.sessionStarts] } : {}),
    ...(c.visitSchedule ? { visitSchedule: c.visitSchedule } : {}),
    ...(c.settleVisitRate !== undefined &&
    Number.isFinite(c.settleVisitRate) &&
    c.settleVisitRate > 0
      ? { settleVisitRate: c.settleVisitRate }
      : {}),
    ...(c.repeatable === true ? { repeatable: true } : {}),
  };
}

/**
 * The trace worker's `FastLoop` options for a pipeline start. Extract (`cells.library`) solves
 * with that library and never talks to the slow loop, so it carries no run options; Discover
 * talks to it only when `slowConnected`. `boundaries`: the plan's session starts (Joint run).
 */
export function fastLoopOptions(
  setup: FastLoopSetup,
  cells: CellsSettings | undefined,
  boundaries: readonly number[] | undefined,
  slowConnected: boolean,
): FastLoopOptions {
  const replay = cells?.library !== undefined;
  return {
    ...setup,
    session: cells?.session ?? 0,
    discover: (cells?.discover ?? true) && slowConnected && !replay,
    qc: cells?.qc ?? true,
    residual: cells?.residual ?? false,
    signed: cells?.signed ?? false,
    ...(cells?.library ? { initialLibrary: cells.library } : {}),
    ...(cells?.library && cells.keep ? { keep: cells.keep } : {}),
    ...(cells && !replay
      ? normalizeRunCells({ ...cells, ...(boundaries ? { sessionStarts: boundaries } : {}) })
      : {}),
    ...(cells?.forwardBuffers ? { poolSize: cells.forwardBuffers } : {}),
    ...(cells?.seeded && !replay ? { seedMoving: true } : {}),
  };
}

/**
 * The `CompressFeed` options of a run that feeds the compress worker (`cells.compress`). `plan`:
 * the run's frame count (a recording's windows are cut at its session starts; a stream's
 * `UNBOUNDED` count cuts every window from its first frame) and session starts.
 */
export function compressFeedOptions(
  cells: CellsSettings,
  setup: FastLoopSetup,
  plan: Pick<PipelinePlan, 'frameCount' | 'boundaries'>,
): CompressFeedOptions {
  return {
    width: setup.width,
    height: setup.height,
    session: cells.session,
    window: runParams(setup.params).engine.factors.window_frames,
    params: setup.params,
    quant: compressQuant(setup.bitDepth),
    ...(Number.isFinite(plan.frameCount)
      ? { frameCount: plan.frameCount, sessionStarts: plan.boundaries }
      : {}),
    ...(cells.compressTiling ? { tiling: cells.compressTiling } : {}),
    ...(cells.compressPool ? { pool: cells.compressPool } : {}),
    ...(cells.compressBacklogCap !== undefined ? { backlogCap: cells.compressBacklogCap } : {}),
    ...(cells.compressFrameExtract ? { frameExtract: true } : {}),
    ...(cells.compressGpu ? { gpu: true } : {}),
    ...(cells.compressGpuCheck ? { gpuCheck: cells.compressGpuCheck } : {}),
    ...(cells.compressGpuKeepOnWait ? { gpuKeepOnWait: true } : {}),
    ...(cells.lookback && cells.lookbackFactors ? { tap: true } : {}),
  };
}
