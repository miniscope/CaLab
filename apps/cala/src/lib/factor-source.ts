/**
 * What the factors inspector reads of a factor run: its factor files, input samples and noise
 * maps in the run's OPFS folder (`factor-inspect.ts`), read whole through `FactorFiles` (no lock,
 * so never while the compress worker writes them: the inspector opens only a finished run's
 * folder). Up to `KEPT_WINDOWS` decoded windows are kept, so playback reads the next one ahead.
 *
 * The folder lives as long as the compress worker keeps it: until the next compressing run starts
 * (`CompressRunner` clears it at `init`) or, after a reload, until a new run sweeps it. So a saved
 * result can be inspected only in the page that ran it, and only until the next run.
 */
import { factorName } from './compress-runner.ts';
import type { FactorWindowLike } from './factor-frames.ts';
import { rebuildFrames } from './factor-frames.ts';
import {
  firstGridTiles,
  noiseName,
  SAMPLE_EVERY,
  SAMPLE_PHASE,
  sampleFrame,
  sampleFramesIn,
  sampleIndex,
  sampleName,
  tileStatsOf,
  type TileStat,
} from './factor-inspect.ts';
import type { FactorFiles } from './window-store.ts';
import type { CompressedWindow, CompressTiling } from '../workers/compress-types.ts';

/** A tile's factors (the WASM `TileFactors`, or a fake). */
export interface TileFactorsInspectLike {
  readonly rank: number;
  readonly svdRank: number;
  spatial(): Float32Array;
  temporal(): Float32Array;
  free(): void;
}

/** A factor window as the inspector reads it (the WASM `FactorWindow`, or a fake). */
export interface FactorWindowInspectLike extends FactorWindowLike {
  readonly width: number;
  readonly height: number;
  readonly tile: number;
  readonly tiling: string;
  tileStats(): Float64Array;
  tileFactors(i: number): TileFactorsInspectLike;
  discardedMean(): Float32Array;
  /** Per pixel, 1 where it has a valid sample in every frame of the window (absent: every pixel). */
  alwaysValid?(): Uint8Array;
}

/** The factors of the run a result came from, as the main thread knows them (`FactorInfo`). */
export interface FactorRunInfo {
  folder: string;
  tiling: CompressTiling;
  /** The run's compressed windows, in stream order. */
  windows: readonly CompressedWindow[];
}

/** One window, decoded. */
export interface InspectedWindow {
  window: CompressedWindow;
  /** Edge of the tile grid, px. */
  tile: number;
  tiles: TileStat[];
  /**
   * Frame `frame` (a stream index inside the window) rebuilt into `out` (a new array when
   * absent), NaN where the window had no data.
   */
  rebuild(frame: number, out?: Float32Array): Float32Array;
  /** Per pixel, the variance the rank cut removed (`discardedOf`). */
  discarded(): Float32Array;
  /** Tile `index`'s components: `spatial` (`w*h x rank`) and `temporal` (`frames x rank`). */
  components(index: number): { rank: number; spatial: Float32Array; temporal: Float32Array };
}

/**
 * Per pixel, the variance the rank cut removed (`FactorWindow.discardedMean`), NaN where it says
 * nothing about the rank cut: where the pixel misses a sample in some frame of the window (the
 * compressor counts missing frames as zero residual, so the value reads low: the motion edge)
 * and where it is exactly 0 (a pixel constant over the window, e.g. clipped black outside the
 * lens: no noise to compare with Discover's noise map).
 */
export function discardedOf(win: FactorWindowInspectLike): Float32Array {
  const d = win.discardedMean();
  const always = win.alwaysValid?.();
  for (let p = 0; p < d.length; p++) if (d[p] === 0 || (always && !always[p])) d[p] = NaN;
  return d;
}

/** Decoded windows kept at once: the one on screen, the one asked for next, and one read ahead. */
export const KEPT_WINDOWS = 3;

interface OpenWindow {
  win: FactorWindowInspectLike;
  view: InspectedWindow;
  kill: () => void;
}

export class FactorSource {
  /** Decoded and decoding windows by index, least recently used first. */
  private readonly cache = new Map<
    number,
    { load: Promise<OpenWindow>; done: OpenWindow | null }
  >();
  /** Token of the newest `window` call: an older call that resolves later never pins its window. */
  private latest = 0;
  /** The window the newest `window` call delivered: never evicted. */
  private shown: number | null = null;
  private readonly noise = new Map<number, Promise<Float32Array | null>>();
  private disposed = false;

  constructor(
    readonly info: FactorRunInfo,
    private readonly files: FactorFiles,
    private readonly fromBytes: (bytes: Uint8Array) => FactorWindowInspectLike,
  ) {}

  /**
   * Window `w`'s tiles and per-pixel discarded variance (the scan over every window). A window
   * the cache holds is read there; any other is decoded and freed at once, leaving the cache as is.
   */
  async summary(w: CompressedWindow): Promise<{ tiles: TileStat[]; discarded: Float32Array }> {
    const held = this.cache.get(w.index)?.done;
    if (held) return { tiles: held.view.tiles, discarded: discardedOf(held.win) };
    const win = await this.decode(w);
    try {
      return { tiles: this.tilesOf(win), discarded: discardedOf(win) };
    } finally {
      win.free();
    }
  }

  /**
   * Window `w` (one of `info.windows`) decoded, from the cache when it holds it. Calls may
   * overlap and resolve in any order. The view returned to the newest call stays open until a
   * newer call returns another window; any other view stays open while the cache keeps its
   * window (`KEPT_WINDOWS`), and its methods throw once it is evicted.
   */
  async window(w: CompressedWindow): Promise<InspectedWindow> {
    const token = ++this.latest;
    const open = await this.load(w);
    if (token === this.latest) this.shown = w.index;
    this.trim();
    return open.view;
  }

  /**
   * Window `w` at once if the cache holds it decoded (null: not yet), counted as the newest
   * `window` call: what playback shows on the frame it enters a window read ahead.
   */
  windowNow(w: CompressedWindow): InspectedWindow | null {
    const hit = this.cache.get(w.index)?.done;
    if (!hit) return null;
    ++this.latest;
    this.shown = w.index;
    void this.load(w);
    return hit.view;
  }

  /** Decode window `w` into the cache ahead of a `window` call for it (errors are dropped). */
  prefetch(w: CompressedWindow): void {
    this.load(w).then(
      () => this.trim(),
      () => {},
    );
  }

  /** Windows the cache holds decoded, least recently used first. */
  held(): number[] {
    return [...this.cache].filter(([, e]) => e.done).map(([i]) => i);
  }

  private load(w: CompressedWindow): Promise<OpenWindow> {
    const hit = this.cache.get(w.index);
    if (hit) {
      // Most recently used: to the end of the map's order.
      this.cache.delete(w.index);
      this.cache.set(w.index, hit);
      return hit.load;
    }
    const entry: { load: Promise<OpenWindow>; done: OpenWindow | null } = {
      load: this.open(w).then(
        (o) => {
          if (this.cache.get(w.index) === entry && !this.disposed) entry.done = o;
          else this.kill(o);
          return o;
        },
        (err: unknown) => {
          if (this.cache.get(w.index) === entry) this.cache.delete(w.index);
          throw err;
        },
      ),
      done: null,
    };
    this.cache.set(w.index, entry);
    return entry.load;
  }

  /** Evicts the least recently used decoded windows past `KEPT_WINDOWS`, never the shown one. */
  private trim(): void {
    let over = this.cache.size - KEPT_WINDOWS;
    for (const [i, e] of this.cache) {
      if (over <= 0) break;
      if (!e.done || i === this.shown) continue;
      this.cache.delete(i);
      this.kill(e.done);
      over--;
    }
  }

  private kill(o: OpenWindow): void {
    o.kill();
    o.win.free();
  }

  private async open(w: CompressedWindow): Promise<OpenWindow> {
    const win = await this.decode(w);
    let alive = true;
    const live = (): FactorWindowInspectLike => {
      if (!alive) throw new Error(`Window ${w.index} is no longer open in the inspector.`);
      return win;
    };
    const px = win.width * win.height;
    const never = win.neverValid?.() ?? null;
    const view: InspectedWindow = {
      window: w,
      tile: win.tile,
      tiles: this.tilesOf(win),
      rebuild: (frame, out = new Float32Array(px)) => {
        if (!(frame >= w.start && frame < w.start + w.frames))
          throw new RangeError(`Frame ${frame} is not in window ${w.index}.`);
        rebuildFrames(live(), never, frame - w.start, 1, out);
        return out;
      },
      discarded: () => discardedOf(live()),
      components: (index) => {
        const t = live().tileFactors(index);
        try {
          return { rank: t.rank, spatial: t.spatial(), temporal: t.temporal() };
        } finally {
          t.free();
        }
      },
    };
    return {
      win,
      view,
      kill: () => {
        alive = false;
      },
    };
  }

  private async decode(w: CompressedWindow): Promise<FactorWindowInspectLike> {
    const bytes = await this.files.read(factorName(w.index));
    if (this.disposed) throw new Error('The factors inspector was closed.');
    const win = this.fromBytes(bytes);
    if (win.start !== w.start || win.frames !== w.frames) {
      win.free();
      throw new Error(
        `${factorName(w.index)} holds frames ${win.start}+${win.frames}, the run listed ${w.start}+${w.frames}.`,
      );
    }
    return win;
  }

  private tilesOf(win: FactorWindowInspectLike): TileStat[] {
    const first = firstGridTiles(win.width, win.height, win.tile);
    return tileStatsOf(win.tileStats(), win.tiling === 'offset' ? first : Infinity);
  }

  /** The kept input frame of stream frame `frame` (null: not kept, or its file is missing). */
  async sample(frame: number, pixels: number): Promise<Float32Array | null> {
    const k = sampleIndex(frame);
    if (k === null) return null;
    return this.floats(sampleName(k), pixels);
  }

  /** Session `s`'s newest noise map (null: none kept). */
  noiseMap(s: number, pixels: number): Promise<Float32Array | null> {
    let p = this.noise.get(s);
    if (!p) {
      p = this.floats(noiseName(s), pixels);
      this.noise.set(s, p);
    }
    return p;
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.cache.values()) if (e.done) this.kill(e.done);
    this.cache.clear();
  }

  private async floats(name: string, pixels: number): Promise<Float32Array | null> {
    let bytes: Uint8Array;
    try {
      bytes = await this.files.read(name);
    } catch {
      return null;
    }
    if (bytes.byteLength !== pixels * 4) return null;
    return new Float32Array(bytes.slice().buffer);
  }
}

/**
 * The input frames shown beside their rebuild in the inspector's Raw and Difference views, on
 * the run's frame axis. Frames without one have no Raw or Difference view; play steps through
 * the frames that have one.
 */
export interface RawFrames {
  /** Every frame has a raw view (no ticks are drawn on the timeline). */
  readonly everyFrame: boolean;
  /** Frame `frame` has a raw view. */
  has(frame: number): boolean;
  /** The frame in `[start, end)` with a raw view nearest to `frame` (null: none). */
  nearest(frame: number, start: number, end: number): number | null;
  /** The first frame after `frame` and before `end` with a raw view (null: none). */
  next(frame: number, end: number): number | null;
  /** The frames in `[start, end)` with a raw view, ascending (empty when `everyFrame`). */
  marks(start: number, end: number): readonly number[];
  /** Frame `frame`'s raw view, `width * height` (null: none, or its file is missing). */
  read(frame: number): Promise<Float32Array | null>;
}

/** The input samples a factor run keeps beside its factors (one frame in `SAMPLE_EVERY`). */
export function keptInputFrames(source: FactorSource, pixels: number): RawFrames {
  return {
    everyFrame: false,
    has: (f) => sampleIndex(f) !== null,
    nearest: (f, start, end) => {
      const k = Math.round((f - SAMPLE_PHASE) / SAMPLE_EVERY);
      let best: number | null = null;
      for (const c of [k - 1, k, k + 1].map(sampleFrame)) {
        if (c < start || c >= end) continue;
        if (best === null || Math.abs(c - f) < Math.abs(best - f)) best = c;
      }
      return best ?? sampleFramesIn(start, end)[0] ?? null;
    },
    next: (f, end) => {
      const n = sampleFrame(Math.max(0, Math.floor((f - SAMPLE_PHASE) / SAMPLE_EVERY) + 1));
      return n > f && n < end ? n : null;
    },
    marks: (start, end) => sampleFramesIn(start, end),
    read: (f) => source.sample(f, pixels),
  };
}

/**
 * The frame play shows after `frame` in the session `[start, end)`: the next frame, or with
 * `raw` the next frame that has a raw view. Past the end it is the session's first such frame
 * when `loop`; null: play stops (the end without `loop`, or nothing else to show).
 */
export function playNext(
  frame: number,
  start: number,
  end: number,
  raw: RawFrames | null,
  loop: boolean,
): number | null {
  const n = raw ? raw.next(frame, end) : frame + 1 < end ? frame + 1 : null;
  if (n !== null) return n;
  if (!loop) return null;
  const first = raw ? raw.nearest(start, start, end) : start;
  return first === frame ? null : first;
}
