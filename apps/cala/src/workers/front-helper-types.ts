/**
 * Messages between the frame worker (stage A) and the front helper worker, which runs every other
 * process batch of an Extract (`FrontHelper` in `lib/pipeline-stages.ts`). The main thread wires
 * one `MessageChannel` between them, or a relayed channel with the relay on (`frame-client.ts`); the frame worker owns the order of the
 * jobs, so the helper answers it, never the main thread.
 */
import type { FolderEntry, SessionInput } from '../lib/frame-source.ts';
import type { FrontHelperBatch, FrontHelperInit } from '../lib/pipeline-stages.ts';

/** The recording the frame worker has open, as it was opened. */
export type FrontHelperSource = { entries: FolderEntry[] } | { sessions: SessionInput[] };

/** Frame worker -> front helper. `epoch` is the stage chain's (`StageMsg`). */
export type FrontToHelper =
  /** A new Extract: open the recording (its calibration follows in `init`). */
  | { type: 'open'; epoch: number; source: FrontHelperSource }
  /** Stage A's calibration ended: build the front half from it. */
  | ({ type: 'init'; epoch: number } & FrontHelperInit)
  /** Read and run the front half of frames `[start, start + count)` into `out` (transferred). */
  | { type: 'batch'; epoch: number; id: number; start: number; count: number; out: Float32Array }
  /** The Extract ended or was replaced: free the recording and the preprocessor. */
  | { type: 'stop'; epoch: number };

/** Front helper -> frame worker, one per `batch`. Buffers are transferred. */
export type HelperToFront =
  | ({ type: 'done'; epoch: number; id: number } & FrontHelperBatch)
  | { type: 'failed'; epoch: number; id: number; message: string };

/** Main thread -> front helper: its port to the frame worker. */
export interface FrontHelperLink {
  type: 'front-link';
  port: MessagePort;
}
