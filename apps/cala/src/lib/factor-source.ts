/**
 * What the factors inspector reads of a factor run: its factor files, input samples and noise
 * maps in the run's OPFS folder (`factor-inspect.ts`), read whole through `FactorFiles` (no lock,
 * so never while the compress worker writes them: the inspector opens only a finished run's
 * folder). One decoded window is kept at a time.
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
  /** Frame `frame` (a stream index inside the window) rebuilt, NaN where the window had no data. */
  rebuild(frame: number): Float32Array;
  /** Per pixel, the variance the rank cut removed (`FactorWindow.discardedMean`). */
  discarded(): Float32Array;
  /** Tile `index`'s components: `spatial` (`w*h x rank`) and `temporal` (`frames x rank`). */
  components(index: number): { rank: number; spatial: Float32Array; temporal: Float32Array };
}

export class FactorSource {
  private open: {
    index: number;
    win: FactorWindowInspectLike;
    view: InspectedWindow;
    kill: () => void;
  } | null = null;
  private readonly noise = new Map<number, Promise<Float32Array | null>>();
  private disposed = false;

  constructor(
    readonly info: FactorRunInfo,
    private readonly files: FactorFiles,
    private readonly fromBytes: (bytes: Uint8Array) => FactorWindowInspectLike,
  ) {}

  /**
   * Window `w`'s tiles and per-pixel discarded variance, decoded and freed at once (the scan over
   * every window; the window `window` keeps open stays open).
   */
  async summary(w: CompressedWindow): Promise<{ tiles: TileStat[]; discarded: Float32Array }> {
    const win = await this.decode(w);
    try {
      return { tiles: this.tilesOf(win), discarded: win.discardedMean() };
    } finally {
      win.free();
    }
  }

  /**
   * Window `w` (one of `info.windows`) decoded. The previous one is freed: a view is usable until
   * the next call with another window (its methods then throw).
   */
  async window(w: CompressedWindow): Promise<InspectedWindow> {
    if (this.open?.index === w.index) return this.open.view;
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
      rebuild: (frame) => {
        if (!(frame >= w.start && frame < w.start + w.frames))
          throw new RangeError(`Frame ${frame} is not in window ${w.index}.`);
        const out = new Float32Array(px);
        rebuildFrames(live(), never, frame - w.start, 1, out);
        return out;
      },
      discarded: () => live().discardedMean(),
      components: (index) => {
        const t = live().tileFactors(index);
        try {
          return { rank: t.rank, spatial: t.spatial(), temporal: t.temporal() };
        } finally {
          t.free();
        }
      },
    };
    this.close();
    this.open = {
      index: w.index,
      win,
      view,
      kill: () => {
        alive = false;
      },
    };
    return view;
  }

  private close(): void {
    if (!this.open) return;
    this.open.kill();
    this.open.win.free();
    this.open = null;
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
    this.close();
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
