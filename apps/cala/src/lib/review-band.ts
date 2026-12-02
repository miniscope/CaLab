/**
 * The final history review, split over several workers (`final-review.ts`
 * starts them): each worker reads the run's factor files from OPFS, keeps only
 * the tiles under its band of grid rows (`HistoryReview.setBand`) and scans
 * that band. The main thread collects every band's spot statistics and hands
 * them, in band order, to the worker of band 0, which picks the candidates
 * from all of them (`HistoryReview.finishBands`). The bands' statistics are
 * those of one whole review (crates/cala/src/compress/review.rs tests).
 */
import type { FactorFiles } from './window-store.ts';
import { errMsg } from './errors.ts';
import { REVIEW_ROWS_PER_STEP } from './review-history.ts';

/** What a band worker needs of the WASM `HistoryReview` (tests pass fakes). */
export interface BandReviewLike {
  setBand(part: number, parts: number): void;
  addWindow(bytes: Uint8Array): number;
  begin(library: Uint8Array): number;
  scan(rows: number): number;
  readonly running: boolean;
  readonly factorBytes: number;
  bandStats(): Float32Array;
  finishBands(stats: Float32Array): Float32Array;
  free(): void;
}

/** Main thread -> band worker. */
export type MainToBand =
  /**
   * Review band `part` of `parts` on the factor files `names` (in stream
   * order) of the run folder `folder`, against `library`
   * (`TraceLibrary.toBytes()`; null: no cells yet).
   */
  | {
      type: 'band';
      session: number;
      folder: string;
      names: string[];
      width: number;
      height: number;
      params: string;
      library: Uint8Array | null;
      part: number;
      parts: number;
    }
  /** Band 0 only: every band's statistics, in band order. */
  | { type: 'merge'; session: number; stats: Float32Array };

/** Band worker -> main thread. */
export type BandToMain =
  /** A band's spot statistics (`running` false: too little history, no review). Transferred. */
  | {
      type: 'stats';
      session: number;
      part: number;
      stats: Float32Array;
      running: boolean;
      factorBytes: number;
    }
  /** Band 0: the candidates of the whole review (`SlowLoop.addReviewed`'s array). Transferred. */
  | { type: 'candidates'; session: number; candidates: Float32Array }
  | { type: 'error'; session: number; message: string };

export interface BandRunnerDeps {
  create: (width: number, height: number, params: string) => BandReviewLike;
  files: (folder: string) => FactorFiles;
  toMain: { postMessage(msg: BandToMain, transfer?: Transferable[]): void };
  /** Lets queued messages run between steps (default: a macrotask). */
  yieldNow?: () => Promise<void>;
}

const NO_LIBRARY = new Uint8Array(0);
const macrotask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** One band worker's logic: one band per worker, then (band 0) the merge. */
export class BandRunner {
  private review: BandReviewLike | null = null;
  private readonly yieldNow: () => Promise<void>;

  constructor(private readonly deps: BandRunnerDeps) {
    this.yieldNow = deps.yieldNow ?? macrotask;
  }

  async handle(msg: MainToBand): Promise<void> {
    try {
      if (msg.type === 'band') await this.band(msg);
      else this.merge(msg);
    } catch (err) {
      this.free();
      this.deps.toMain.postMessage({ type: 'error', session: msg.session, message: errMsg(err) });
    }
  }

  private async band(msg: Extract<MainToBand, { type: 'band' }>): Promise<void> {
    this.free();
    const review = this.deps.create(msg.width, msg.height, msg.params);
    this.review = review;
    review.setBand(msg.part, msg.parts);
    const files = this.deps.files(msg.folder);
    for (const name of msg.names) review.addWindow(await files.read(name));
    let left = review.begin(msg.library ?? NO_LIBRARY);
    while (left > 0) {
      left = review.scan(REVIEW_ROWS_PER_STEP);
      await this.yieldNow();
    }
    const running = review.running;
    const stats = running ? review.bandStats() : new Float32Array(0);
    const factorBytes = review.factorBytes;
    // Band 0 keeps its review (and its library) for the merge.
    if (msg.part !== 0 || !running) this.free();
    this.deps.toMain.postMessage(
      { type: 'stats', session: msg.session, part: msg.part, stats, running, factorBytes },
      [stats.buffer as ArrayBuffer],
    );
  }

  private merge(msg: Extract<MainToBand, { type: 'merge' }>): void {
    const review = this.review;
    const candidates = review?.running ? review.finishBands(msg.stats) : new Float32Array(0);
    this.free();
    this.deps.toMain.postMessage({ type: 'candidates', session: msg.session, candidates }, [
      candidates.buffer as ArrayBuffer,
    ]);
  }

  private free(): void {
    this.review?.free();
    this.review = null;
  }
}
