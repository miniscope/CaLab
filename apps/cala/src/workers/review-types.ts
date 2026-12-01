/**
 * Messages of the history review: a periodic pass over the recent compressed
 * history (the factors of the last `REVIEW_HISTORY_S`) that proposes cells
 * the slow loop missed. Every few windows the compress worker tells the
 * review worker which factor files to read and hands it the newest library;
 * the review worker sends what it finds to the main thread, which passes it
 * to the slow worker.
 *
 * (Not the "History view" tab, which plots a run's metrics over time.)
 */

import type { BusySnapshot } from '../lib/side-busy.ts';

/** Compress worker -> main thread (`review-pool.ts`), over the port the main thread gives it. */
export type CompressToReview =
  /** A run starts. `params`: its resolved params (`run-params.ts`), whose cell diameter the review's distances follow. */
  | { type: 'init'; session: number; width: number; height: number; params: string }
  /**
   * A review is due: of the factor files `names` (stream order) of run folder
   * `folder`. `library`: the newest library (`TraceLibrary.toBytes()`,
   * transferred), `null` before the first one.
   */
  | {
      type: 'review';
      session: number;
      version: number;
      library: Uint8Array | null;
      folder: string;
      names: string[];
    }
  /** Pipeline stopped or restarted: drop everything. */
  | { type: 'reset'; session: number };

/** The review worker's status. */
export interface ReviewStatus {
  /** Reviews finished, and reviews that were due while one was running. */
  reviews: number;
  skipped: number;
  /** Candidates found by all reviews. */
  candidates: number;
  /** A review is running. */
  running: boolean;
  /** Windows the last review covered, and its wall time, s. */
  windows: number;
  seconds: number;
  /** The most factor bytes one band of the last review held (none between reviews), and the WASM heap. */
  factorBytes: number;
  heapBytes: number;
  /**
   * The review worker's time in reviews, cumulative since the run began, open while a review
   * runs (`SideBusyMeter`); absent from older builds.
   */
  busy?: BusySnapshot;
}

/** A review's status, candidates and errors, to the review store (`review-store.ts`). */
export type ReviewToMain =
  | { type: 'status'; session: number; status: ReviewStatus }
  /**
   * What a review found, for `SlowLoop.addReviewed` (see
   * `HistoryReview.finish` for the layout). `version`: the library the review
   * ran against. Transferred.
   */
  | { type: 'candidates'; session: number; version: number; candidates: Float32Array }
  | { type: 'error'; session: number; message: string };
