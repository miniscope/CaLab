/**
 * The "Max so far" image of the field of view: the brightest each pixel has been in the
 * Bg-removed previews of a run. Every cell that has fired stays lit, so light without a footprint
 * over it is activity no cell has claimed.
 *
 * It is built from the previews the run already sends (one per batch, at preview resolution), so
 * it costs the pipeline workers nothing. A pixel takes the max of the mean of two consecutive
 * previews: a calcium transient outlasts two batches and keeps its height, while single-preview
 * noise is damped before it can stick. Display only: the export's `fov_max` is built from every
 * frame at full resolution (`fov-projection.ts`).
 */
import { MOTION_FLAGGED } from './motion-flags.ts';
import type { PreviewImage } from './preview.ts';

/** Accumulates the max over a run's Bg-removed previews. */
export class MaxSoFar {
  private width = 0;
  private height = 0;
  private prev: Float32Array | null = null;
  private max: Float32Array | null = null;
  private pairs = 0;

  /** Previews folded in as a pair so far (0: no image yet). */
  get count(): number {
    return this.pairs;
  }

  /**
   * Fold in the next preview, of a frame with these motion record flags (`motion-flags.ts`). A
   * frame motion correction flagged is skipped: it would stay in the max for the rest of the run.
   * A held frame is folded in. Non-finite pixels (no data in that frame) are skipped. A preview of
   * another size starts over.
   */
  add(img: PreviewImage, motionFlags = 0): void {
    if (motionFlags & MOTION_FLAGGED) return;
    if (img.width !== this.width || img.height !== this.height) {
      this.reset();
      this.width = img.width;
      this.height = img.height;
    }
    const cur = img.data;
    const prev = this.prev;
    if (prev) {
      const max = (this.max ??= new Float32Array(cur.length).fill(NaN));
      for (let i = 0; i < cur.length; i++) {
        const v = 0.5 * (cur[i] + prev[i]);
        // NaN never compares greater, and anything compares "not <=" a NaN max.
        if (v === v && !(v <= max[i])) max[i] = v;
      }
      this.pairs++;
    }
    this.prev = cur;
  }

  /** A copy of the image so far (NaN: a pixel with no data yet), or null before the second preview. */
  image(): PreviewImage | null {
    return this.max
      ? { width: this.width, height: this.height, data: Float32Array.from(this.max) }
      : null;
  }

  /** Forget everything (a new run). */
  reset(): void {
    this.prev = null;
    this.max = null;
    this.pairs = 0;
    this.width = 0;
    this.height = 0;
  }
}
