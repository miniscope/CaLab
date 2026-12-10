/**
 * The bounded pool of frame buffers the fast worker forwards to the slow
 * worker. Pure, so the policy is unit-tested without workers.
 *
 * A buffer is busy from `acquire` until the slow worker's `ack` hands it back
 * (`release`), so at most `size` batches are ever in flight or queued at the
 * slow worker, whatever it is doing. Memory is bounded by `size` buffers on
 * each side.
 *
 * Two policies, by source:
 * - A recording (the frame-indexed schedule) never drops a batch: before each
 *   batch the fast loop waits until a buffer is free (`room`), so the slow loop
 *   observes every frame and the frame loop runs at the pace of its slowest
 *   consumer.
 * - A live stream cannot wait: when no buffer is free the batch is dropped for
 *   the slow loop (it is still solved and shown). Dropping is safe for
 *   discovery: the slow loop keeps a reservoir of past frames per tile, and a
 *   cell that is active once is active again.
 */
export class ForwardPool {
  readonly size: number;
  readonly length: number;
  private free: Float32Array[] = [];
  private busy = 0;
  /** Resolvers of `room` calls waiting for a buffer, oldest first. */
  private waiters: (() => void)[] = [];
  /** `releaseWaits` was called: `room` no longer waits (the run is being stopped). */
  private released = false;
  /** Frames forwarded, and frames dropped because no buffer was free. */
  forwardedFrames = 0;
  droppedFrames = 0;
  /** Batches that waited in `room` for a free buffer, and the wait, ms. */
  waits = 0;
  waitMs = 0;

  /** `size` buffers of `length` floats each; `now` is the clock of the wait counters (ms). */
  constructor(
    size: number,
    length: number,
    private readonly now: () => number = () => performance.now(),
  ) {
    if (!(size >= 1) || !(length >= 1))
      throw new RangeError('ForwardPool needs size, length >= 1.');
    this.size = Math.floor(size);
    this.length = Math.floor(length);
  }

  /** Buffers handed out and not yet returned. */
  get inFlight(): number {
    return this.busy;
  }

  /**
   * Null when a buffer is free (or the pool was released); otherwise a promise that resolves once
   * one is, or on `releaseWaits`. The frame-indexed schedule awaits it before each batch.
   */
  room(): Promise<void> | null {
    if (this.busy < this.size || this.released) return null;
    this.waits++;
    const t0 = this.now();
    return new Promise((resolve) => {
      this.waiters.push(() => {
        this.waitMs += this.now() - t0;
        resolve();
      });
    });
  }

  /**
   * A free buffer for a batch of `frames` frames, or `null` (the batch is
   * dropped and counted) when every buffer is in flight.
   */
  acquire(frames: number): Float32Array | null {
    if (this.busy >= this.size) {
      this.droppedFrames += frames;
      return null;
    }
    this.busy++;
    this.forwardedFrames += frames;
    return this.free.pop() ?? new Float32Array(this.length);
  }

  /** A buffer came back. One of the wrong size (not ours) only frees the slot. */
  release(buf: Float32Array | null): void {
    if (this.busy > 0) this.busy--;
    if (buf && buf.length === this.length && this.free.length < this.size) this.free.push(buf);
    this.waiters.shift()?.();
  }

  /** The run is stopped or replaced: every wait in `room` resolves, and none starts from now on. */
  releaseWaits(): void {
    this.released = true;
    for (const w of this.waiters.splice(0)) w();
  }
}
