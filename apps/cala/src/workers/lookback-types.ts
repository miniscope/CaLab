/**
 * Messages of look-back (concurrent Refine inside Discover;
 * see `lib/lookback-reader.ts`): between the slow worker, which owns the
 * scheduler (`SlowLoop.lookbackTake`), the look-back worker, which re-reads
 * the frames it asks for from the recording and preprocesses and solves
 * them, and the main thread, which feeds the look-back worker what the live
 * pipeline recorded (motion and flicker per frame, the back half's state, the
 * flat field).
 *
 * The slow worker and the look-back worker talk over a `MessageChannel` the
 * main thread wires, so frames never go through the UI thread. Every message
 * carries the pipeline `session`; stale ones are dropped.
 */
import type { FlatFieldMap } from '../lib/flat-field.ts';
import type { GovernorStatus } from '../lib/settle-governor.ts';
import type { LookbackTiming } from '../lib/work-meter.ts';
import type { FolderEntry, SessionInput } from '../lib/frame-source.ts';
import type { SessionTransform } from '../lib/session-boundary.ts';
import type { CompressedWindow } from './compress-types.ts';
import type { SettleEngine } from '../params/cala-params.d.ts';

/** The window engine's windows observed, by the route of their trace solve (`SettleStatus.windows`). */
export interface SettleWindows {
  projected: number;
  rebuilt: number;
  /** Pixels the window solve left out (`SettleCrop`: without data in some window of the run). */
  cropPx: number;
  /** `settle.on_factors.window_refines`: refining visits per tile per window, the engine's budget. */
  refines: number;
  /** Sweeps over every tile made after the windows were observed (`SlowLoop.sweepStart`). */
  sweeps: number;
  /** Sweeps the windows taken up so far call for (`settle.on_factors.window_refines` refining visits each). */
  sweepsPlanned: number;
}

/** Slow worker -> look-back worker. */
export type SlowToLookback =
  /**
   * Frames to supply: `SlowLoop.lookbackTake` output, `[frame, block, n,
   * id_1..id_n, ...]` (transferred). Answered by one `frames` (or `error`)
   * with the same `id`. At most one is outstanding, besides one `hold`
   * request of the end settle waiting for its cue.
   */
  | {
      type: 'request';
      session: number;
      id: number;
      items: Float64Array;
      /**
       * Per frame, 1: preprocess it (the block's preprocessor runs on) but do
       * not solve it (a held-out frame of the settle during Discover, which
       * never reaches fitting). Absent: solve every frame.
       */
      skip?: Uint8Array;
      /**
       * The end settle: read nothing before the main thread's `final` (the
       * last back state and flat-field map are in), so every settle frame is
       * preprocessed from the same inputs whatever the machine's speed.
       */
      final?: boolean;
      /**
       * The end settle: read and preprocess now, then wait for this id's
       * `solve` (solved with the newest library that came before it, then
       * answered) or `drop` (never answered).
       */
      hold?: boolean;
      /**
       * A repeatable run's request (it may wait behind others): solve with this library version,
       * not a newer one that came meanwhile. Absent: the newest in hand.
       */
      version?: number;
      /**
       * A repeatable run's request: the inputs the live pipeline had at the batch end it was
       * issued at (`LookbackPins`), so it is preprocessed the same whenever its turn comes.
       * Absent: the newest in hand.
       */
      pins?: LookbackPins;
      /**
       * The keep region (`KeepRegion.version`, sent before as `keep`) the slow loop held when it
       * issued the request: the frames are 0 outside it and solved with the library cropped to it.
       * Absent: the sensor FOV mask (no keep sent yet).
       */
      keepVersion?: number;
      /**
       * Discover's look-back on factors (`MainToLookback` `discover-factors`): the stream frames
       * the slow loop had seen when the request was taken, which decides each frame's source
       * (`FactorTap`). Absent: the Final settle's requests, and look-back on the file.
       */
      at?: number;
    }
  /** Discover's keep region `version` (1 = kept; a copy, transferred), ahead of the requests issued under it. */
  | { type: 'keep'; session: number; version: number; mask: Uint8Array }
  /**
   * Discover's look-back on factors: the slow loop has seen `at` stream frames, and every later
   * request is taken at `at` or more (the open window's frames before it can go).
   */
  | { type: 'seen'; session: number; at: number }
  /** Solve the `hold` request `id` now, with the newest library that came before this message. */
  | { type: 'solve'; session: number; id: number }
  /** Give up the `hold` request `id` (Stop, cancelled requests): it is not answered. */
  | { type: 'drop'; session: number; id: number }
  /** A library the slow loop published (`TraceLibrary.toBytes()`, a copy; transferred). */
  | { type: 'library'; session: number; version: number; bytes: Uint8Array }
  /** The `frames` buffer of a reply, back for reuse (transferred). */
  | { type: 'release'; session: number; frames: Float32Array }
  /** A recording's settle with `?factors=file`: serve every later request from these factors. */
  | { type: 'factors'; session: number; factors: FactorSource['factors'] }
  /**
   * The Final settle's window engine (`settle.on_factors.engine` `window`): solve every frame of
   * factor window `window` (one of the run's compressed windows) with `library` (transferred; null:
   * nothing published yet, nothing is solved), never with a library sent on its own. Answered by
   * one `window` (or `error`) with the same `id`; served from factors only.
   */
  | {
      type: 'window';
      session: number;
      id: number;
      window: CompressedWindow;
      library: { version: number; bytes: Uint8Array } | null;
    };

/** What a repeatable run's look-back request is preprocessed with (`FastToSlow` `frames` stamps). */
export interface LookbackPins {
  /** The flat-field map in force (its seq; 0: the map from the first frame, or none). */
  flat: number;
  /** The stream frame of the back-state snapshot a new block starts from (0: none taken yet). */
  state: number;
}

/** Look-back worker -> slow worker. */
export type LookbackToSlow =
  | {
      type: 'frames';
      session: number;
      /** The request answered. */
      id: number;
      /** Library version the traces were solved with (0: none yet, nothing solved). */
      version: number;
      /** Frames, in request order. */
      count: number;
      /** Cells per frame in `traces`. */
      cells: number;
      /** Pooled buffer, at least `count * width * height` preprocessed frames (send it back with `release`). */
      frames: Float32Array;
      /** `count * cells` traces, library slot order. */
      traces: Float32Array;
      /** The background coefficients of the same solve, frame after frame (absent: no cells). */
      background?: Float32Array;
      /** Frames this worker's trace solve met with a non-finite pixel so far (absent: not counted). */
      framesWithMissing?: number;
      /** What the worker spent on this answer (instrumentation only; absent: not reported). */
      timing?: LookbackTiming;
      /** When the worker posted it, epoch ms (instrumentation only: the `?debug` relay timing). */
      postedAt?: number;
      /** Discover's look-back on factors: frames from written windows and from the open one (absent: from the file). */
      from?: { written: number; open: number };
      /** Discover's look-back reads the file from this answer on: why the factors cannot serve it. */
      fileReason?: string;
    }
  /**
   * The answer to a `window` request: the window's factor file and its traces. No pooled buffer
   * (nothing goes back with `release`).
   */
  | {
      type: 'window';
      session: number;
      /** The request answered. */
      id: number;
      /** Library version the traces were solved with (0: none yet, nothing solved). */
      version: number;
      /** Stream index of the window's first frame, and its frames. */
      start: number;
      count: number;
      /** Cells per frame in `traces`. */
      cells: number;
      /** The window's factor file, a copy (transferred): what `SlowLoop.observeWindow` reads. */
      factors: Uint8Array;
      /** `count * cells` traces, frame-major, library slot order. */
      traces: Float32Array;
      /** The background coefficients of the same solve, frame-major (absent: no cells). */
      background?: Float32Array;
      /** Solved by projection (false: on rebuilt frames, a pixel without data under the library; or nothing solved). */
      projected: boolean;
      /** Pixels the solve left out (`SettleCrop`). */
      cropPx: number;
      /** What the worker spent on this answer (instrumentation only; absent: not reported). */
      timing?: LookbackTiming;
      /** When the worker posted it, epoch ms (instrumentation only: the `?debug` relay timing). */
      postedAt?: number;
    }
  | { type: 'error'; session: number; id: number; message: string };

/**
 * The recording the look-back worker opens (its own `FrameSource`, from the same `File`s).
 * `spatialBinning`: the run's `input.spatial_binning` (absent: 1); the worker reads the frames
 * binned as the pipeline does.
 */
export type LookbackSource = ({ entries: FolderEntry[] } | { sessions: SessionInput[] }) & {
  spatialBinning?: number;
};

/** A live stream's factors (`?factors`): the compress worker's run folder and its compressed windows. */
export type FactorSource = {
  factors: { folder: string; windows: CompressedWindow[]; width: number; height: number };
};

/**
 * A live stream's Discover with look-back: there is no recording to open. Its look-back reads
 * the factors the stream compresses (`discover-factors`, worker 0 only); a request the factors
 * cannot serve fails. `width` x `height`: the stream's frames as the compressor gets them (binned).
 */
export type StreamSource = { stream: { width: number; height: number } };

/** Main thread -> look-back worker. */
export type MainToLookback =
  /** The port to the slow worker (transferred). */
  | { type: 'connect'; port: MessagePort }
  /** The port from the compress worker (`CompressToLookback`, worker 0 only; transferred). */
  | { type: 'tap'; port: MessagePort }
  /**
   * Discover's look-back of this run reads the factors (the compress worker taps them): requests
   * with `at` are served from the run's `FactorTap`, the Final settle's as before. Sent before
   * the run's first frame.
   */
  | { type: 'discover-factors'; session: number }
  /**
   * A Discover run with look-back starts: open the recording (a live stream: nothing to open,
   * `StreamSource`; the Final settle on a stream's factors: `FactorSource`). `prune`: a
   * settle-pool worker, which serves the current session only, keeps the
   * back states of the newest two sessions only (worker 0 keeps every
   * session's, for the Final settle). `params`: the run's resolved params
   * when they are known at the start (as a later `params`); a run begun
   * without them has none until its `params` arrives, never an earlier run's.
   */
  | {
      type: 'begin';
      session: number;
      source: LookbackSource | FactorSource | StreamSource;
      prune?: boolean;
      params?: string;
    }
  /** What the live pipeline recorded for frames `start..start + dy.length` (copies; transferred). */
  | {
      type: 'rows';
      session: number;
      start: number;
      dy: Float32Array;
      dx: Float32Array;
      flags: Uint8Array;
      flickerOffset: Float32Array;
      flickerGain: Float32Array;
    }
  /**
   * The live back half's state (`Preprocessor.state()` of stage C) after
   * stream frame `frame`: a look-back block starts from the newest one.
   */
  | { type: 'back-state'; session: number; frame: number; state: Uint8Array }
  /**
   * The run's resolved params (`run-params.ts`), sent once the pipeline resolved them, before
   * any request: the motion corrector and trace engines are built from them.
   */
  | { type: 'params'; session: number; params: string }
  /**
   * The newest flat-field map (null: none) and its sequence number (the estimator's; 0: the map in
   * force from the run's first frame). A pinned request names the seq it is preprocessed with.
   */
  | { type: 'flat'; session: number; map: FlatFieldMap | null; seq: number }
  /**
   * A Joint run: Discover re-registered session `index` (1-based) by
   * `transform` (`RunRecord.noteSession`); sent before the rows of the
   * session's first frame.
   */
  | { type: 'session'; session: number; index: number; transform: SessionTransform }
  /**
   * Discover ended and the inputs above are final: its last back state was
   * sent, and the flat field's last map (the estimator finished). The end
   * settle's requests (`final`) wait for it.
   */
  | { type: 'final'; session: number }
  /** The run stopped: close the recording, drop everything. */
  | { type: 'reset'; session: number };

/** Look-back worker -> main thread. */
export type LookbackToMain = { type: 'error'; session: number; message: string };

/** Slow status: look-back counters (absent: look-back off). */
export interface LookbackStatus {
  /** Look-back frames handed out, observed, held out, dropped (library version gone). */
  requested: number;
  pushed: number;
  heldOut: number;
  dropped: number;
  /** Cell births noted, and cells that still need look-back frames. */
  births: number;
  inNeed: number;
  /** Size of the held-out record, bytes. */
  recordBytes: number;
  /**
   * Settling (after the last frame, part of Discover): running; then the
   * drain's steps (need-driven look-back, when it runs) and the settle pass
   * (`settle`).
   */
  settling: boolean;
  drainSteps: number;
  /** The drain stopped at its step cap with cells still in need. */
  capped: boolean;
  /** The settle pass (absent until it starts). */
  settle?: SettleStatus;
  /** Settle during Discover (absent: off for this run). */
  csettle?: BgSettleStatus;
  /** Look-back stopped by an error (Discover goes on without it). */
  error?: string;
  /**
   * Discover's look-back frames by source: rebuilt from written factor windows, the open
   * window's quantized live frames, and re-read from the file (absent: no answer yet).
   */
  source?: LookbackSourceCounts;
}

/** Discover's look-back frames by source (`LookbackStatus.source`). */
export interface LookbackSourceCounts {
  written: number;
  open: number;
  file: number;
  /** Discover's look-back was to read the factors and reads the file instead: why. */
  fileReason?: string;
}

/**
 * Settle during Discover (frames only; `SlowRunner`): saved
 * frames re-read while Discover runs, spread over the history seen so far.
 */
export interface BgSettleStatus {
  /** The ceiling: re-read frames per live frame the slow loop observes. */
  rate: number;
  /** Frames asked of the look-back worker. */
  requested: number;
  /** Frames that came back and went into the footprint statistics. */
  fit: number;
  /** Held-out frames (re-read, never solved or fitted). */
  heldOut: number;
  /** Frames dropped (their library version was gone, or none was published yet). */
  dropped: number;
  /** Live frames the slow loop observed in Discover (what the ceiling is counted against). */
  live: number;
  /** Answers handled, and the slow worker's time on them, ms (in all, and the longest stretch without giving way). */
  answers: number;
  answerMs: number;
  maxBlockMs: number;
  /** Frames per piece when the slow worker gives way inside an answer (0: whole answers). */
  yieldFrames: number;
  /** Pool look-back workers serving the settle now (0: it takes turns on worker 0). Absent: not reported. */
  settleWorkers?: number;
  /**
   * Why the settle stopped: on worker 0 it is off for the rest of Discover; for a pool worker
   * (see `workersLost`) it is the cause of the latest one lost. Absent: nothing stopped.
   */
  error?: string;
  /** Pool workers left out of the settle after a failed request (absent: none). */
  workersLost?: number;
  /** The settle governor's state (absent: governor off, the per-live-frame dose). */
  governor?: GovernorStatus;
}

/**
 * The Final settle's tile visits on the visit workers. The frame engine's pass is budgeted by
 * `rate` (`SETTLE.visitRate`): each frame fed earns `rate` visits and a visit is handed out only
 * against that credit; what was earned and not yet handed out is handed out before the last
 * round. So with a rate the pass makes `floor(rate x fed)` visits whatever the timing (`handed`),
 * less `unpaid`. The window engine has no rate: it makes its windows' sweeps
 * (`SettleWindows.sweeps`), each tile handed out once per sweep, and counts them in `handed`.
 */
export interface SettleVisits {
  /**
   * Visits per settle frame fed (0: no rate, visits whenever a visit worker is free). The frame
   * engine's budget; the window engine has none (0) and is budgeted per window (`SettleWindows`).
   */
  rate: number;
  /** Visits handed out in the pass (paid at its end included). */
  handed: number;
  /** Of those, handed out after the last frame was fed (credit the pass could not spend in time). */
  paidAtEnd: number;
  /** Earned and never handed out: nothing could be visited even with every tile due (0 normally). */
  unpaid: number;
  /** The most visits owed at once (earned, not yet handed out). */
  owedMax: number;
  /** Waits of the settle's observation while the visits owed were above `SETTLE.visitOwedFrames`' worth, and their time, ms. */
  holds: number;
  heldMs: number;
  /**
   * A repeatable settle: of `holds`, those that waited to apply the oldest visit out before its
   * due point because too many were owed (the rest waited for a visit at its due point).
   */
  holdsOwed?: number;
  /** Times credit was owed with no visit out and no tile due (it was carried to later frames). */
  starved: number;
  /** Visits handed out in the last round (every tile due; under its own caps, not the rate). */
  finalRound: number;
}

/** The settle pass of a look-back run (`lib/settle.ts`). */
export interface SettleStatus {
  /** Frames fed through `observe`, of the frames planned (one pass, at most the params' `settle.final.max_s`). */
  fed: number;
  total: number;
  /** Frames in the recording (the plan samples it when longer than that cap). */
  recording: number;
  /**
   * At the last checkpoint: cells with a noise estimate, and of those the
   * ones that moved by more than `SETTLE.movingK` times their split-half
   * noise since the checkpoint before (null before the first).
   */
  moving: { cells: number; above: number } | null;
  /** The user stopped it early. */
  stopped: boolean;
  done: boolean;
  /** The settle read the factors (`?factors`, `?factors=file`) or, with `?factors=file`, the file. */
  source?: 'factors' | 'file';
  /** With `?factors=file`: why the settle reads the file. */
  fileReason?: string;
  /**
   * How the settle fed the slow loop: frame by frame, or one factor window at a time
   * (`settle.on_factors.engine`, which applies only to a settle on factors). Absent: not reported.
   */
  engine?: SettleEngine;
  /** The window engine: windows observed, solved by projection or on rebuilt frames. Absent: the frame engine. */
  windows?: SettleWindows;
  /**
   * Look-back workers that answered the settle's requests (worker 0 alone, or on a
   * recording's factors the whole settle pool). Absent before the settle starts.
   */
  workers?: number;
  /** The settle's tile visits (with visit workers; absent without them). */
  visits?: SettleVisits;
  /** Discover is over and the factors are not ready yet (the settle has not started). */
  waiting?: boolean;
  /** The factors could not be used: Discover's library is the final one. */
  error?: string;
}
