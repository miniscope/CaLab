/**
 * Discover's look-back on the factors, in look-back worker 0: what the compress worker taps
 * (`CompressToLookback`) for one run, and which source serves a frame.
 *
 * A request carries `at`, the stream frames the slow loop had seen when it was taken. Frame `f`
 * is served
 *
 *  - from its window's factors when that window closed by `at` (it ends at or before `at`),
 *    waiting for the window's file if the compressor has not written it yet;
 *  - otherwise from the open window: the live frame quantized as the compressor got it.
 *
 * So the source of a frame depends on frame indices only, never on how far the compressor is;
 * a request waits for the tap to reach `at` before it decides. Frames of a window closed by a
 * request's `at` are dropped (`prune`): later requests read that window's factors. So the buffer
 * holds the open window and the frames the slow loop has not yet seen, at most
 * `window_frames + lag` frames of 2 bytes a pixel.
 *
 * A frame no source can serve (the factors were given up, or a frame never reached the
 * compressor) throws `FactorsUnavailable`; the caller decides what reads it instead.
 *
 * The buffer is bounded: past `TAP_MAX_WINDOWS` windows of frames (the slow loop stopped saying
 * what it has seen, or a request waits on a window the compressor does not write), the tap gives
 * the factors up (`gone`), drops what it holds and keeps no more. A live stream cannot be slowed
 * down, so without the bound such a stall would hold every later frame.
 */
import type { CompressedWindow, CompressToLookback } from '../workers/compress-types.ts';

/** `compress::MISSING`: a quantized sample without data. */
export const QUANT_MISSING = -32768;

/** No factor source can serve a frame (the factors were given up, or the frame never came). */
export class FactorsUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FactorsUnavailable';
  }
}

/**
 * The most frames the tap holds, in windows (the largest closed so far): the open window, one
 * closed window waiting for its file, and one window of slow-loop lag.
 */
export const TAP_MAX_WINDOWS = 3;

/** Why the tap gave the factors up when it passed `TAP_MAX_WINDOWS` (`FactorTap.gone`). */
export const TAP_FULL_TEXT = `look-back fell more than ${TAP_MAX_WINDOWS} factor windows behind`;

/** Where a frame of a request comes from (`FactorTap.route`). */
export type TapRoute =
  | { kind: 'window'; window: CompressedWindow }
  | { kind: 'open'; data: Int16Array }
  | { kind: 'missing' };

export class FactorTap {
  /** Values are `round(value * quant)` (0: no frame came yet). */
  quant = 0;
  /** Pixels per frame (0: no frame came yet). */
  px = 0;
  /** The run folder of the factor files (null: none written yet). */
  folder: string | null = null;
  /** Windows whose factor file is whole, in stream order (a `FactorReader` reads this list as it grows). */
  readonly written: CompressedWindow[] = [];
  /** Windows that hold all their frames, in stream order. */
  private readonly closed: CompressedWindow[] = [];
  /** Closed windows whose frames `prune` dropped (a prefix of `closed`). */
  private prunedClosed = 0;
  /** The open window's quantized frames by stream index (views of the tapped chunks). */
  private readonly frames = new Map<number, Int16Array>();
  /** Every frame before this one was tapped (or skipped by the compressor). */
  private tapped = 0;
  /** Why the factors were given up (null: they were not). */
  gone: string | null = null;
  /** The largest window closed so far, frames (0: none yet; the buffer's bound counts in it). */
  private windowMax = 0;
  private stopped = false;
  private waiters: (() => void)[] = [];

  /** One tap message of this run (the caller checks its session). */
  handle(msg: CompressToLookback): void {
    switch (msg.type) {
      case 'frames': {
        const px = msg.data.length / Math.max(1, msg.count);
        if (!Number.isInteger(px) || px <= 0)
          throw new Error(`factor tap: ${msg.data.length} values for ${msg.count} frames`);
        this.px = px;
        this.quant = msg.quant;
        if (this.gone === null)
          for (let k = 0; k < msg.count; k++)
            this.frames.set(msg.start + k, msg.data.subarray(k * px, (k + 1) * px));
        this.tapped = Math.max(this.tapped, msg.start + msg.count);
        if (this.windowMax > 0 && this.frames.size > TAP_MAX_WINDOWS * this.windowMax) {
          this.gone = TAP_FULL_TEXT;
          this.frames.clear();
        }
        break;
      }
      case 'closed':
        this.closed.push(msg.window);
        this.windowMax = Math.max(this.windowMax, msg.window.frames);
        break;
      case 'written':
        this.folder = msg.folder;
        this.written.push(msg.window);
        break;
      case 'gone':
        this.gone ??= msg.reason;
        break;
    }
    this.wake();
  }

  /** Quantized frames held now (the memory the open window costs is 2 bytes a pixel of each). */
  get held(): number {
    return this.frames.size;
  }

  /**
   * Resolves once every frame before `at` was tapped (so every window closed by `at` is known),
   * or the factors are gone, or the tap stopped.
   */
  async reach(at: number): Promise<void> {
    while (this.tapped < at && this.gone === null && !this.stopped) await this.next();
  }

  /** Resolves true once `w`'s factor file is written, false when the factors are gone or the tap stopped. */
  async whenWritten(w: CompressedWindow): Promise<boolean> {
    for (;;) {
      if (this.isWritten(w)) return true;
      if (this.gone !== null || this.stopped) return false;
      await this.next();
    }
  }

  /** The source of frame `f` for a request taken at `at` (after `reach(at)`). */
  route(f: number, at: number): TapRoute {
    const w = this.closedWindowOf(f);
    if (w && w.start + w.frames <= at) return { kind: 'window', window: w };
    const data = this.frames.get(f);
    if (data) return { kind: 'open', data };
    // A request lagging behind a prune: its window's factors hold the frame.
    if (w && this.isWritten(w)) return { kind: 'window', window: w };
    return { kind: 'missing' };
  }

  /** Frame `data` (`route`'s `open`) as the compressor holds it, into `out`; NaN where it had no sample. */
  dequantize(data: Int16Array, out: Float32Array): void {
    const q = this.quant;
    for (let p = 0; p < data.length; p++) out[p] = data[p] === QUANT_MISSING ? NaN : data[p] / q;
  }

  /** No request taken at `at` or later reads the open frames of windows closed by `at`: drop them. */
  prune(at: number): void {
    while (this.prunedClosed < this.closed.length) {
      const w = this.closed[this.prunedClosed];
      if (w.start + w.frames > at) break;
      for (let f = w.start; f < w.start + w.frames; f++) this.frames.delete(f);
      this.prunedClosed++;
    }
  }

  /** The run ended: every wait resolves, nothing more is held. */
  stop(): void {
    this.stopped = true;
    this.frames.clear();
    this.wake();
  }

  private isWritten(w: CompressedWindow): boolean {
    for (let i = this.written.length - 1; i >= 0; i--) {
      const x = this.written[i];
      if (x.index === w.index) return true;
      if (x.start < w.start) return false;
    }
    return false;
  }

  /** The closed window holding stream frame `f` (null: none). */
  private closedWindowOf(f: number): CompressedWindow | null {
    let lo = 0;
    let hi = this.closed.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.closed[mid].start <= f) lo = mid + 1;
      else hi = mid;
    }
    const w = lo > 0 ? this.closed[lo - 1] : null;
    return w && f < w.start + w.frames ? w : null;
  }

  private next(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private wake(): void {
    for (const w of this.waiters.splice(0)) w();
  }
}
