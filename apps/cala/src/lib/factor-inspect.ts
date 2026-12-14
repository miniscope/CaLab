/**
 * The factors inspector's arithmetic (the saved-result viewer's "Show factors"): which window and
 * tile a frame and a pixel fall in, each tile's rank and explained variance, the singular values
 * of a tile and its components with the keep rule's autocorrelation, the difference of a kept input frame from its rebuild in units of Discover's noise,
 * and the leftover-structure map. Pure: the factor files are read by `factor-source.ts`.
 *
 * Beside its factor files a factor run keeps, in the same OPFS run folder:
 *
 * - input samples `s<k>.f32`: the compress input (the preprocessed frame Discover solved, after
 *   registration, flat field and background floor) of stream frame `k * SAMPLE_EVERY +
 *   SAMPLE_PHASE`, float32 `width * height`, NaN where the frame had no data;
 * - noise maps `n<s>.f32`: the newest per-pixel noise map (`Preprocessor.noiseSigma`) Discover
 *   had in session `s` (0-based, the run's session order), float32 `width * height`.
 */
import type { CompressedWindow } from '../workers/compress-types.ts';
import { quantile } from './corr-distance.ts';

/** Stream frames between two kept input samples (two per 600-frame window). */
export const SAMPLE_EVERY = 300;
/** The kept frame's place in its block of `SAMPLE_EVERY` (mid-block: away from window starts). */
export const SAMPLE_PHASE = 150;

/** The file of input sample `k` (stream frame `sampleFrame(k)`). */
export const sampleName = (k: number): string => `s${k}.f32`;
/** The file of session `s`'s noise map. */
export const noiseName = (s: number): string => `n${s}.f32`;

/** The input sample of stream frame `frame` (null: the frame is not kept). */
export function sampleIndex(frame: number): number | null {
  return frame >= 0 && frame % SAMPLE_EVERY === SAMPLE_PHASE
    ? (frame - SAMPLE_PHASE) / SAMPLE_EVERY
    : null;
}

/** The stream frame of input sample `k`. */
export const sampleFrame = (k: number): number => k * SAMPLE_EVERY + SAMPLE_PHASE;

/** The kept frames in `[start, end)`, ascending. */
export function sampleFramesIn(start: number, end: number): number[] {
  const out: number[] = [];
  const first = Math.max(0, Math.ceil((start - SAMPLE_PHASE) / SAMPLE_EVERY));
  for (let k = first; sampleFrame(k) < end; k++) out.push(sampleFrame(k));
  return out;
}

/**
 * The 0-based session of stream frame `frame`, for a run whose sessions 1.. start at
 * `sessionStarts` (a plan's `boundaries`; starts at or below 0 are ignored).
 */
export function sessionOf(frame: number, sessionStarts: readonly number[]): number {
  let s = 0;
  for (const b of sessionStarts) if (b > 0 && frame >= b) s++;
  return s;
}

/** The window of `windows` (in stream order) holding stream frame `frame` (null: none). */
export function windowAt(
  windows: readonly CompressedWindow[],
  frame: number,
): CompressedWindow | null {
  let lo = 0;
  let hi = windows.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const w = windows[mid];
    if (frame < w.start) hi = mid - 1;
    else if (frame >= w.start + w.frames) lo = mid + 1;
    else return w;
  }
  return null;
}

/**
 * Why a saved result cannot be inspected on its factors (null: it can). The factors live in the
 * compress worker's OPFS folder only until the next compressing run starts, so only the newest
 * run of this page has them.
 */
export function factorsUnavailable(o: {
  /** The page has a compress worker (not `?factors=0`). */
  compressing: boolean;
  /**
   * The run whose factors this page holds and its sessions' stream refs (every session of a Joint
   * run, the last one of a Separate step); null: none.
   */
  held: { run: string; streams: readonly string[] } | null;
  /** The run and stream ref the result came from (`calab-index.json`). */
  result: { run?: string; session?: string };
  /** Windows the held run compressed. */
  windows: number;
  /** The compressor has written the held run's last window (before that, `windows` may grow). */
  final: boolean;
}): string | null {
  if (!o.compressing) return 'This page runs without factors (?factors=0).';
  const h = o.held;
  if (!h || o.result.run !== h.run || !h.streams.includes(o.result.session ?? ''))
    return 'The factors are kept only for the newest run, in the page that ran it, until the next run starts; this result is from another run or an earlier page.';
  if (o.windows === 0 && o.final)
    return 'This run kept no factors: its Final settle read the file.';
  return null;
}

/**
 * The session a result holds, on its run's frame axis: a Joint run's session from
 * `meta_json.session` (`start_frame`, `index`), else the whole run as session 0.
 */
export function sessionOfResult(
  meta: Record<string, unknown>,
  frames: number,
): { start: number; frames: number; index: number } {
  const s = meta.session as { mode?: unknown; index?: unknown; start_frame?: unknown } | undefined;
  if (s?.mode === 'joint' && typeof s.start_frame === 'number' && typeof s.index === 'number')
    return { start: s.start_frame, frames, index: s.index };
  return { start: 0, frames, index: 0 };
}

/** The windows with a frame in `[start, start + frames)` (one session of a Joint run). */
export function windowsIn(
  windows: readonly CompressedWindow[],
  start: number,
  frames: number,
): CompressedWindow[] {
  return windows.filter((w) => w.start < start + frames && w.start + w.frames > start);
}

/** One tile of a window (`FactorWindow.tileStats`). */
export interface TileStat {
  /** Index in the factor file. */
  index: number;
  /** 0: the grid cut at multiples of the tile edge; 1: the grid offset by half a tile (offset tiling). */
  grid: 0 | 1;
  x0: number;
  y0: number;
  w: number;
  h: number;
  /** Components kept. */
  rank: number;
  /** Components the last randomized SVD computed (the cut is below it). */
  svdRank: number;
  /** `Σ (y − mean)²` over the tile and the window, and the part the kept components carry. */
  energy: number;
  kept: number;
}

/**
 * Tiles of the first grid (cuts at multiples of `tile`, as the engine's `BlendLayout::tile_count`
 * counts them): an offset tiling's file holds them before the offset grid's.
 */
export function firstGridTiles(width: number, height: number, tile: number): number {
  const t = Math.max(2, tile);
  const axis = (n: number) => (t < n ? Math.floor((n - 1 - t) / t) + 2 : 1);
  return axis(width) * axis(height);
}

/** `FactorWindow.tileStats` (8 numbers per tile) as tiles; `firstGrid`: tiles of grid 0. */
export function tileStatsOf(flat: ArrayLike<number>, firstGrid: number): TileStat[] {
  const out: TileStat[] = [];
  for (let i = 0; 8 * i + 7 < flat.length; i++) {
    const o = 8 * i;
    out.push({
      index: i,
      grid: i < firstGrid ? 0 : 1,
      x0: flat[o],
      y0: flat[o + 1],
      w: flat[o + 2],
      h: flat[o + 3],
      rank: flat[o + 4],
      svdRank: flat[o + 5],
      energy: flat[o + 6],
      kept: flat[o + 7],
    });
  }
  return out;
}

/** The share of a tile's mean-removed energy the kept components carry, in [0, 1] (NaN: no energy). */
export function explainedOf(t: Pick<TileStat, 'energy' | 'kept'>): number {
  return t.energy > 0 ? Math.min(1, Math.max(0, t.kept / t.energy)) : NaN;
}

/** The tiles of `grid` containing pixel `(x, y)` (at most one per grid). */
export function tileAt(
  tiles: readonly TileStat[],
  grid: 0 | 1,
  x: number,
  y: number,
): TileStat | null {
  return (
    tiles.find(
      (t) => t.grid === grid && x >= t.x0 && x < t.x0 + t.w && y >= t.y0 && y < t.y0 + t.h,
    ) ?? null
  );
}

/** Mean of `rank` over `tiles` (NaN: none). */
export function meanRank(tiles: readonly TileStat[]): number {
  return tiles.length ? tiles.reduce((s, t) => s + t.rank, 0) / tiles.length : NaN;
}

/**
 * The kept singular values of a tile, descending as stored: the column norms of `spatial`
 * (`pixels x rank`, row-major, the left factors scaled by the singular values).
 */
export function singularValues(spatial: Float32Array, pixels: number, rank: number): Float64Array {
  const s = new Float64Array(rank);
  for (let p = 0; p < pixels; p++)
    for (let j = 0; j < rank; j++) {
      const v = spatial[p * rank + j];
      s[j] += v * v;
    }
  for (let j = 0; j < rank; j++) s[j] = Math.sqrt(s[j]);
  return s;
}

/** The root of the energy the rank cut removed: the spectrum's one bar for every dropped component. */
export function droppedNorm(t: Pick<TileStat, 'energy' | 'kept'>): number {
  return Math.sqrt(Math.max(0, t.energy - t.kept));
}

/**
 * The compressor's keep rule, as `CompressConfig::default` in `crates/cala/src/compress/mod.rs`
 * sets it (the app does not change it): a component is kept when the lag-1 autocorrelation of its
 * time course exceeds `max(KEEP_Z / √frames, KEEP_RHO_MIN)`.
 */
export const KEEP_RHO_MIN = 0.2;
/** See `KEEP_RHO_MIN`. */
export const KEEP_Z = 4;

/** The keep rule's lag-1 cut for a window of `frames` frames. */
export function keepThreshold(frames: number): number {
  return Math.max(KEEP_Z / Math.sqrt(Math.max(1, frames)), KEEP_RHO_MIN);
}

/**
 * Lag-1 autocorrelation of column `j` of the row-major `frames x rank` matrix `temporal`, as the
 * compressor computes it (`lag1_autocorr`): mean removed, the lag-1 sum over the full sum of
 * squares, in float64. In [-1, 1]; 0 for a constant column.
 */
export function lag1Autocorr(
  temporal: ArrayLike<number>,
  frames: number,
  rank: number,
  j: number,
): number {
  let mu = 0;
  for (let i = 0; i < frames; i++) mu += temporal[i * rank + j];
  mu /= Math.max(1, frames);
  let num = 0;
  let den = 0;
  let prev = 0;
  for (let i = 0; i < frames; i++) {
    const a = temporal[i * rank + j] - mu;
    den += a * a;
    if (i > 0) num += a * prev;
    prev = a;
  }
  return num / Math.max(den, 1e-30);
}

/**
 * Column `j` of the row-major `rows x rank` matrix `m`, scaled to unit length (all zeros stays
 * zeros): the shape of a component without its size, for the fixed ±4/√rows display range.
 */
export function unitColumn(
  m: ArrayLike<number>,
  rows: number,
  rank: number,
  j: number,
): Float32Array {
  const out = new Float32Array(rows);
  let norm = 0;
  for (let r = 0; r < rows; r++) {
    out[r] = m[r * rank + j];
    norm += out[r] * out[r];
  }
  const k = norm > 0 ? 1 / Math.sqrt(norm) : 0;
  for (let r = 0; r < rows; r++) out[r] *= k;
  return out;
}

/** One kept component of a tile, as the component panel lists it. */
export interface ComponentRow {
  /** Column in the tile's factors, 0-based (stored largest singular value first). */
  j: number;
  /** `s² / energy`: the component's share of the tile's mean-removed energy (NaN: no energy). */
  share: number;
  /** Lag-1 autocorrelation of its time course (`lag1Autocorr`). */
  rho: number;
  /** Spatial component as a unit vector, `w * h` row-major. */
  spatial: Float32Array;
  /** Time course over the window as a unit vector, one value per frame of the window. */
  temporal: Float32Array;
}

/**
 * Every kept component of a tile, in stored order: `spatial` is `pixels x rank` (U·S) and
 * `temporal` is `frames x rank`, both row-major; `frames` is read from `temporal`'s length.
 */
export function componentRows(
  tile: Pick<TileStat, 'w' | 'h' | 'energy'>,
  comps: { rank: number; spatial: Float32Array; temporal: Float32Array },
): { rows: ComponentRow[]; frames: number } {
  const { rank, spatial, temporal } = comps;
  const pixels = tile.w * tile.h;
  const frames = rank > 0 ? temporal.length / rank : 0;
  const s = singularValues(spatial, pixels, rank);
  const rows: ComponentRow[] = [];
  for (let j = 0; j < rank; j++)
    rows.push({
      j,
      share: tile.energy > 0 ? (s[j] * s[j]) / tile.energy : NaN,
      rho: lag1Autocorr(temporal, frames, rank, j),
      spatial: unitColumn(spatial, pixels, rank, j),
      temporal: unitColumn(temporal, frames, rank, j),
    });
  return { rows, frames };
}

/**
 * `(raw − rebuilt) / σ` per pixel into `out`: the difference in units of Discover's noise. NaN
 * where any input is not finite or `σ` is not positive.
 */
export function sigmaDiff(
  raw: Float32Array,
  rebuilt: Float32Array,
  sigma: Float32Array,
  out: Float32Array = new Float32Array(raw.length),
): Float32Array {
  for (let p = 0; p < raw.length; p++) {
    const s = sigma[p];
    const d = raw[p] - rebuilt[p];
    out[p] = s > 0 && Number.isFinite(d) ? d / s : NaN;
  }
  return out;
}

/** Per-pixel |difference| / σ is clipped at this before the shift scores are averaged (outliers). */
export const GAP_SHIFT_CLIP = 10;

/** How one replay frame compares with the compressor's input of the same frame (`replayGap`). */
export interface FrameGap {
  /** Median and 99th percentile over pixels of `|replay − input| / σ`. */
  median: number;
  p99: number;
  /**
   * The shift `[dy, dx]`, px, in {−1, 0, 1}² for which the replay frame's pixel `(y + dy, x + dx)`
   * is closest to the input's `(y, x)` (mean clipped `|difference| / σ` over the pixels at least
   * 1 px from the edge): `[0, 0]` when the replay frame is registered as the input was.
   */
  shift: [number, number];
}

/**
 * The gap between a replay frame and the compressor's input of the same frame (a kept input
 * sample), in units of Discover's noise `σ`, and the 1-px shift that minimises it. Pixels where
 * any input is not finite or `σ` is not positive are skipped; null when none is left.
 */
export function replayGap(
  replay: Float32Array,
  input: Float32Array,
  sigma: Float32Array,
  width: number,
  height: number,
): FrameGap | null {
  const d = sigmaDiff(replay, input, sigma);
  let n = 0;
  for (let p = 0; p < d.length; p++) if (Number.isFinite(d[p])) d[n++] = Math.abs(d[p]);
  if (n === 0) return null;
  const abs = d.subarray(0, n).sort();
  let best: [number, number] = [0, 0];
  let bestScore = Infinity;
  for (const dy of [0, -1, 1])
    for (const dx of [0, -1, 1]) {
      let sum = 0;
      let n = 0;
      for (let y = 1; y < height - 1; y++)
        for (let x = 1; x < width - 1; x++) {
          const p = y * width + x;
          const s = sigma[p];
          const v = (replay[p + dy * width + dx] - input[p]) / s;
          if (!(s > 0) || !Number.isFinite(v)) continue;
          sum += Math.min(GAP_SHIFT_CLIP, Math.abs(v));
          n++;
        }
      const score = n > 0 ? sum / n : Infinity;
      if (score < bestScore) {
        bestScore = score;
        best = [dy, dx];
      }
    }
  return { median: quantile(abs, 0.5)!, p99: quantile(abs, 0.99)!, shift: best };
}

/**
 * The leftover-structure map of a window: per pixel `discarded / σ² − 1`, the mean over the
 * window of `(difference / σ)²` above what noise alone gives (0: the rank cut removed noise only;
 * above 0: it dropped structure). `discarded` is `FactorWindow.discardedMean`. NaN where either is
 * missing or `σ` is not positive.
 */
export function leftoverOf(discarded: Float32Array, sigma: Float32Array): Float32Array {
  const out = new Float32Array(discarded.length);
  for (let p = 0; p < out.length; p++) {
    const s = sigma[p];
    const d = discarded[p];
    out[p] = s > 0 && Number.isFinite(d) ? d / (s * s) - 1 : NaN;
  }
  return out;
}

/** The spread of a map's finite values: minimum, median, 99th percentile and maximum. */
export interface MapSpread {
  min: number;
  p50: number;
  p99: number;
  max: number;
  /** Finite pixels counted. */
  n: number;
}

/** `MapSpread` of the finite values of `map` (null: none finite). */
export function mapSpread(map: ArrayLike<number>): MapSpread | null {
  const v: number[] = [];
  for (let p = 0; p < map.length; p++) if (Number.isFinite(map[p])) v.push(map[p]);
  if (v.length === 0) return null;
  const sorted = Float64Array.from(v).sort();
  return {
    min: sorted[0],
    p50: quantile(sorted, 0.5)!,
    p99: quantile(sorted, 0.99)!,
    max: sorted[sorted.length - 1],
    n: sorted.length,
  };
}

/** The leftover maps of several windows, averaged per pixel with each window's frames as weight. */
export class LeftoverMean {
  private readonly sum: Float64Array;
  private readonly weight: Float64Array;
  /** Frames added. */
  frames = 0;

  constructor(pixels: number) {
    this.sum = new Float64Array(pixels);
    this.weight = new Float64Array(pixels);
  }

  /** One window's map (`leftoverOf`) over `frames` frames; NaN pixels are left out. */
  add(map: Float32Array, frames: number): void {
    for (let p = 0; p < map.length; p++) {
      const v = map[p];
      if (!Number.isFinite(v)) continue;
      this.sum[p] += v * frames;
      this.weight[p] += frames;
    }
    this.frames += frames;
  }

  /** The weighted mean per pixel (NaN: no window had the pixel). */
  result(): Float32Array {
    const out = new Float32Array(this.sum.length);
    for (let p = 0; p < out.length; p++)
      out[p] = this.weight[p] > 0 ? this.sum[p] / this.weight[p] : NaN;
    return out;
  }
}

/** Mean over the finite pixels of `map` (NaN: none). */
export function finiteMean(map: ArrayLike<number>): number {
  let s = 0;
  let n = 0;
  for (let i = 0; i < map.length; i++) {
    const v = map[i];
    if (Number.isFinite(v)) {
      s += v;
      n++;
    }
  }
  return n ? s / n : NaN;
}

/**
 * RGBA pixels of `values` through a 256-entry RGB lookup table (`lut`, length 768) on the fixed
 * range `[lo, hi]`; non-finite values are `missing` (RGBA).
 */
export function lutToRgba(
  values: ArrayLike<number>,
  lo: number,
  hi: number,
  lut: Uint8Array,
  missing: readonly [number, number, number, number] = [0, 0, 0, 0],
  out: Uint8ClampedArray<ArrayBuffer> = new Uint8ClampedArray(values.length * 4),
): Uint8ClampedArray<ArrayBuffer> {
  const k = 255 / (hi - lo);
  for (let p = 0; p < values.length; p++) {
    const v = values[p];
    const o = 4 * p;
    if (!Number.isFinite(v)) {
      out[o] = missing[0];
      out[o + 1] = missing[1];
      out[o + 2] = missing[2];
      out[o + 3] = missing[3];
      continue;
    }
    const i = Math.max(0, Math.min(255, Math.round((v - lo) * k))) * 3;
    out[o] = lut[i];
    out[o + 1] = lut[i + 1];
    out[o + 2] = lut[i + 2];
    out[o + 3] = 255;
  }
  return out;
}

/** A 256-entry grey lookup table (black to white), for `lutToRgba`. */
export const GREY_LUT: Uint8Array = (() => {
  const l = new Uint8Array(768);
  for (let i = 0; i < 256; i++) l[3 * i] = l[3 * i + 1] = l[3 * i + 2] = i;
  return l;
})();
