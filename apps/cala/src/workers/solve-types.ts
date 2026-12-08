/**
 * Messages between the trace worker (stage C) and the solve worker, which solves Extract's
 * traces (see `SolveStage` in `lib/pipeline-stages.ts`). The main thread wires one
 * `MessageChannel` between them, or a relayed channel with the relay on (`frame-client.ts`); the solve worker answers the main thread
 * directly with each step's `pipeline-step` response, in the order the steps came.
 */
import type { FastLoopOptions } from '../lib/fast-loop.ts';
import type { PipelineStepResult } from '../lib/pipeline-types.ts';

/** Trace worker -> solve worker. `epoch` is the stage chain's (`StageMsg`). */
export type TraceToSolve =
  /** A new Extract run: solve its batches with a fast loop of these options. */
  | { type: 'start'; epoch: number; options: FastLoopOptions }
  /**
   * Stage C's result for the request `id`, passed on in order. A batch comes with its pooled
   * frames after the back half (transferred), which go back as a `StageFree` once solved.
   */
  | { type: 'step'; epoch: number; id: number; step: PipelineStepResult; frames?: Float32Array }
  | { type: 'stop'; epoch: number };

/** Main thread -> solve worker: its port to the trace worker. */
export interface SolveLink {
  type: 'solve-link';
  port: MessagePort;
}
