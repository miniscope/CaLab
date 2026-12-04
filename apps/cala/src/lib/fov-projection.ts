/**
 * Mean and max projections of the field of view over a run, for the export
 * (format version 4, `fov_mean` / `fov_max`) and the saved-result viewer.
 *
 * Extract feeds every frame of the recording once, in order, with the final
 * flat field from frame 0 and Discover's recorded motion, so the images match
 * the traces in the same export. A run whose Extract may read factors (which
 * replays no frames) builds them in Discover instead, from every frame
 * Discover reads (`FovProjections.pass`). Each image lives in the domain
 * where it says most, both in preprocessed grey levels at full resolution:
 *
 *   mean: the registered, preprocessed frame before the background floor is
 *         removed (the "Motion-corrected" view): the anatomy, vessels and
 *         glow, what sessions are aligned by;
 *   max:  the same frame with the background floor removed (the "Bg removed"
 *         view, what the cell model fits): every cell that ever fired.
 *
 * Pixels without data in a frame (moved in from outside the FOV mask by the
 * shift; non-finite) are skipped; a pixel with no data in any frame is NaN.
 *
 * The trace stage folds each batch into its session's accumulator inside the
 * fast loop's WASM call (`imagesFor`), from the copy of the frames that call
 * makes anyway; `addRegistered` / `addOutput` copy the frames in themselves.
 *
 * A multi-session (Joint) run keeps one pair per session, split at the
 * session boundaries, so each session's export gets its own images. Memory:
 * per session a float64 sum, a uint32 count and a float32 max per pixel
 * (16 bytes per pixel: 5.8 MB for 600 x 600), in the WASM heap.
 */
import { FovAccumulator } from './cala-wasm.ts';

/** The projections of one span of frames. */
export interface FovProjectionSpan {
  /** First frame of the span, and the frames that went into it. */
  start: number;
  frames: number;
  /** `height * width`, row-major, preprocessed grey levels (NaN: no data). */
  mean: Float32Array;
  max: Float32Array;
}

/** The projections of a run: one span per session (one for a single recording). */
export interface FovProjections {
  width: number;
  height: number;
  spans: FovProjectionSpan[];
  /**
   * Which pass fed the images: 'extract' (absent too) every frame once with the final flat field,
   * 'discover' every frame Discover read with the flat field in force at that frame.
   */
  pass?: 'extract' | 'discover';
}

/** One session's accumulator: the WASM images of its frames (`FovAccumulator`). */
interface Acc {
  start: number;
  images: FovAccumulator;
}

/**
 * Feeds the frames of a run into one `FovAccumulator` per session. The
 * per-pixel work runs in WASM (it is on the trace stage, Discover's slowest);
 * the rules are the ones stated above. Call `free` when done with it.
 */
export class FovProjector {
  private readonly px: number;
  private readonly accs: Acc[] = [];

  /** `boundaries`: first frames of sessions 1.. (empty for one recording). */
  constructor(
    readonly width: number,
    readonly height: number,
    private readonly boundaries: readonly number[] = [],
  ) {
    this.px = width * height;
  }

  /** First frame of the session holding `frame`. */
  private sessionStart(frame: number): number {
    let s = 0;
    while (s < this.boundaries.length && frame >= this.boundaries[s]) s++;
    return s === 0 ? 0 : this.boundaries[s - 1];
  }

  /** The accumulator of the session starting at `start`. */
  private accAt(start: number): Acc {
    let a = this.accs.find((x) => x.start === start);
    if (!a) {
      a = { start, images: new FovAccumulator(this.px) };
      this.accs.push(a);
    }
    return a;
  }

  /**
   * The accumulator frames `[start, start + count)` all go into (they feed
   * its mean before the back half and its max after it, as `addRegistered`
   * and `addOutput` do), or null when they span a session boundary.
   */
  imagesFor(start: number, count: number): FovAccumulator | null {
    const s = this.sessionStart(start);
    if (count > 1 && this.sessionStart(start + count - 1) !== s) return null;
    return this.accAt(s).images;
  }

  /** Hands `fold` each run of frames `[k0, k1)` of the batch that lies in one session. */
  private bySession(
    frames: Float32Array,
    start: number,
    count: number,
    fold: (a: FovAccumulator, part: Float32Array, n: number) => void,
  ): void {
    let k0 = 0;
    while (k0 < count) {
      const s = this.sessionStart(start + k0);
      let k1 = k0 + 1;
      while (k1 < count && this.sessionStart(start + k1) === s) k1++;
      fold(this.accAt(s).images, frames.subarray(k0 * this.px, k1 * this.px), k1 - k0);
      k0 = k1;
    }
  }

  /**
   * Frames `start .. start + count` (row-major, frame after frame) before the
   * background floor is removed: they feed the mean.
   */
  addRegistered(frames: Float32Array, start: number, count: number): void {
    this.bySession(frames, start, count, (a, part, n) => a.addMean(part, n));
  }

  /** The same frames with the background floor removed: they feed the max. */
  addOutput(frames: Float32Array, start: number, count: number): void {
    this.bySession(frames, start, count, (a, part, n) => a.addMax(part, n));
  }

  /** The images so far, one span per session seen, in frame order. */
  result(): FovProjections {
    const spans = [...this.accs]
      .sort((a, b) => a.start - b.start)
      .map((a) => ({
        start: a.start,
        frames: a.images.frames,
        mean: a.images.mean(),
        max: a.images.max(),
      }));
    return { width: this.width, height: this.height, spans };
  }

  /** Frees the WASM accumulators; the projector is unusable afterwards. */
  free(): void {
    for (const a of this.accs) a.images.free();
    this.accs.length = 0;
  }
}

/**
 * The projections of frames `[start, end)`: the spans inside it, combined
 * (frame-weighted mean, max of maxes). Null when no span lies inside.
 */
export function projectionFor(
  p: FovProjections | null | undefined,
  range: { start: number; end: number },
): { mean: Float32Array; max: Float32Array; frames: number } | null {
  if (!p) return null;
  const spans = p.spans.filter((s) => s.start >= range.start && s.start + s.frames <= range.end);
  if (spans.length === 0) return null;
  if (spans.length === 1)
    return { mean: spans[0].mean, max: spans[0].max, frames: spans[0].frames };
  const px = p.width * p.height;
  const mean = new Float32Array(px);
  const max = new Float32Array(px).fill(NaN);
  let frames = 0;
  for (const s of spans) frames += s.frames;
  for (let i = 0; i < px; i++) {
    let sum = 0;
    let w = 0;
    for (const s of spans) {
      const v = s.mean[i];
      if (Number.isFinite(v)) {
        sum += v * s.frames;
        w += s.frames;
      }
      const m = s.max[i];
      if (Number.isFinite(m) && !(m <= max[i])) max[i] = m;
    }
    mean[i] = w > 0 ? sum / w : NaN;
  }
  return { mean, max, frames };
}
