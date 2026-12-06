/**
 * Messages of the replay-frame worker (`replay-frame-worker.ts`): the factors inspector's Raw view
 * re-reads frames of the recording and preprocesses them by look-back's replay path
 * (`LookbackReader.prepare`). Every message carries the `epoch` of the `open` it belongs to; a
 * reply of another epoch is stale and dropped.
 */
import type { FlatFieldMap } from '../lib/flat-field.ts';
import type { SessionTransform } from '../lib/session-boundary.ts';
import type { LookbackSource } from './lookback-types.ts';

/** What a finished Discover run left for replaying its frames (`ReplayInputs` in `replay-frames.ts`). */
export interface ReplayOpen {
  /** The recording's files (a Joint run's sessions are opened together, on the run's frame axis). */
  source: LookbackSource;
  /** The run's resolved params (`plan.params`). */
  params: string;
  /** Discover's record of every frame from 0 (`RunRecord.snapshot()`). */
  rows: {
    dy: Float32Array;
    dx: Float32Array;
    flags: Uint8Array;
    flickerOffset: Float32Array;
    flickerGain: Float32Array;
  };
  /** Session re-registrations of a Joint run, by session index (1-based; absent: identity). */
  sessionTransforms: (SessionTransform | undefined)[];
  /** The run's newest flat-field map (null: none). */
  flat: FlatFieldMap | null;
  /** The newest back-half state of each session, with the stream frame after its batch. */
  states: { frame: number; state: Uint8Array }[];
}

/** Main thread -> replay-frame worker. */
export type MainToReplay =
  /** Open the recording with what the run left (drops any earlier epoch). */
  | ({ type: 'open'; epoch: number } & ReplayOpen)
  /** Frame `frame` (on the run's frame axis), preprocessed by the replay path; answered by `id`. */
  | { type: 'read'; epoch: number; id: number; frame: number }
  /** Drop these queued reads (answered `cancelled`); a read being served still completes. */
  | { type: 'cancel'; epoch: number; ids: number[] }
  /** Close the recording and free everything. */
  | { type: 'close'; epoch: number };

/** Replay-frame worker -> main thread. */
export type ReplayToMain =
  | { type: 'opened'; epoch: number; frameCount: number }
  /** Read `id`'s frame, `width * height` (transferred). */
  | { type: 'frame'; epoch: number; id: number; frame: number; pixels: Float32Array }
  | { type: 'cancelled'; epoch: number; id: number }
  /** `id` absent: the open failed. */
  | { type: 'failed'; epoch: number; id?: number; message: string };
