/**
 * The Final settle's frame supply on a live stream with `?factors` (look-back
 * worker 0): the frames the slow loop asks for, rebuilt
 * from the factor windows Discover wrote (`rebuildFrames`) and solved with
 * the newest published library, as `LookbackReader` does for a recording.
 * It reads only windows the compress worker reported done, whole, through
 * `FactorFiles` (no lock, no create, list or removal). The Final settle's
 * window engine asks for whole windows instead (`serveWindow`), solved as
 * Extract on factors solves a window (`solveWindow`: by projection, or on
 * rebuilt frames where a pixel without data lies under the library).
 */
import { factorName } from './compress-runner.ts';
import { rebuildFrames, type FactorWindowLike } from './factor-frames.ts';
import { solveWindow, type FactorExtractorLike } from './factor-solve.ts';
import type { LookbackFrame, LookbackSolved } from './lookback-reader.ts';
import type { FactorFiles } from './window-store.ts';
import type { CompressedWindow } from '../workers/compress-types.ts';
import type { LookbackTiming } from './work-meter.ts';

/** What the look-back worker serves requests with (`LookbackReader` or `FactorReader`). */
export interface FrameServer {
  setLibrary(version: number, bytes: Uint8Array): void;
  serve(
    frames: LookbackFrame[],
    out: Float32Array,
    skip?: ArrayLike<number>,
  ): Promise<LookbackSolved>;
  /**
   * A whole factor window (the Final settle's window engine) solved with `library` (null: nothing
   * solved); absent: the server has no factors.
   */
  serveWindow?(
    window: CompressedWindow,
    library: { version: number; bytes: Uint8Array } | null,
  ): Promise<WindowSolved>;
  dispose(): void;
}

/** A factor window solved whole (`FrameServer.serveWindow`). */
export interface WindowSolved {
  /** Library version the traces were solved with (0: none yet, nothing solved). */
  version: number;
  /** Stream index of the window's first frame, and its frames. */
  start: number;
  count: number;
  cells: number;
  /** The window's factor file, a buffer of its own (the reader keeps no reference). */
  factors: Uint8Array;
  /** `count * cells`, frame-major. */
  traces: Float32Array;
  /** The background coefficients, frame-major (absent: no cells or nothing solved). */
  background?: Float32Array;
  /** Solved by projection (false: on rebuilt frames, or nothing solved). */
  projected: boolean;
  /** Pixels the window solve leaves out (`SettleCrop`, over every window of the run). */
  cropPx: number;
  timing: LookbackTiming;
}

/** The window solver: Extract's `FactorExtractor`, which can be cropped. */
export interface WindowSolverLike extends FactorExtractorLike {
  /** Solve with the library cropped to `keep` (1 keeps a pixel). */
  crop(keep: Uint8Array): void;
}

/** The window settle's crop rule (the WASM `SettleCrop`). */
export interface SettleCropLike {
  /** Take one factor file's pixels without data into the crop. */
  add(bytes: Uint8Array): void;
  /** Pixels left out so far. */
  leftOut(): number;
  /** Per pixel, 1 to keep it, 0 to leave it out. */
  keep(): Uint8Array;
  free(): void;
}

/** A trace solver on one library (the WASM `TraceEngine`, or a fake). */
export interface FactorSolver {
  readonly cells: number;
  processFrames(y: Float32Array, n: number): Float32Array;
  lastBackground(): Float32Array;
  free(): void;
}

/** Windows kept decoded: the settle reads in plan order, so the current and the next are enough. */
export const FACTOR_CACHE = 2;

interface Cached {
  start: number;
  frames: number;
  win: FactorWindowLike;
  never: Uint8Array | null;
}

export class FactorReader implements FrameServer {
  private cache: Cached[] = [];
  /** The newest library in hand (null: none yet); its solver and extractor are built on first use. */
  private lib: { version: number; bytes: Uint8Array } | null = null;
  private solver: FactorSolver | null = null;
  private extractor: WindowSolverLike | null = null;
  /**
   * The window solve's crop over every window of the run (undefined: not taken yet; null:
   * nothing to leave out), taken at the first window served.
   */
  private keep: { mask: Uint8Array; px: number } | null | undefined = undefined;
  private pending: { version: number; bytes: Uint8Array } | null = null;
  private disposed = false;
  /** Window files read (each cache miss, and each whole window). */
  reads = 0;

  constructor(
    private readonly files: FactorFiles,
    private readonly windows: readonly CompressedWindow[],
    private readonly px: number,
    private readonly deps: {
      open(bytes: Uint8Array): FactorWindowLike;
      solver(library: Uint8Array): FactorSolver;
      /** The window engine's solver (`FactorExtractor`) on one library. */
      extractor(library: Uint8Array): WindowSolverLike;
      /** An empty crop (`SettleCrop`). */
      crop(): SettleCropLike;
    },
  ) {}

  setLibrary(version: number, bytes: Uint8Array): void {
    if (version > (this.lib?.version ?? 0) && version > (this.pending?.version ?? 0))
      this.pending = { version, bytes };
  }

  async serve(
    frames: LookbackFrame[],
    out: Float32Array,
    skip?: ArrayLike<number>,
  ): Promise<LookbackSolved> {
    if (out.length < frames.length * this.px)
      throw new RangeError(`factors: a buffer of ${out.length} for ${frames.length} frames`);
    const t0 = performance.now();
    const timing: LookbackTiming = {
      readMs: 0,
      preprocessMs: 0,
      solveMs: 0,
      otherMs: 0,
      waitMs: 0,
    };
    this.applyLibrary();
    const solver = this.frameSolver();
    const cells = solver?.cells ?? 0;
    const traces = new Float32Array(frames.length * cells);
    let background: Float32Array | undefined;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i].frame;
      const y = out.subarray(i * this.px, (i + 1) * this.px);
      const r0 = performance.now();
      const w = await this.window(f);
      timing.readMs += performance.now() - r0;
      if (this.disposed) throw new Error('look-back stopped');
      const p0 = performance.now();
      rebuildFrames(w.win, w.never, f - w.start, 1, y);
      timing.preprocessMs += performance.now() - p0;
      if (!solver || cells === 0 || skip?.[i]) continue;
      const s0 = performance.now();
      traces.set(solver.processFrames(y, 1), i * cells);
      const bg = solver.lastBackground();
      background ??= new Float32Array(frames.length * bg.length);
      background.set(bg, i * bg.length);
      timing.solveMs += performance.now() - s0;
    }
    timing.otherMs = Math.max(
      0,
      performance.now() - t0 - timing.readMs - timing.preprocessMs - timing.solveMs,
    );
    return {
      version: solver ? this.lib!.version : 0,
      cells,
      traces,
      ...(background ? { background } : {}),
      timing,
    };
  }

  /**
   * Every frame of `window` (one of the run's compressed windows) solved with `library` (the
   * request's own, whatever libraries came on their own), cold, as Extract on factors solves a
   * window (`solveWindow`): by projection, or on
   * rebuilt frames when a pixel without data lies under the library. The library is first
   * cropped (`SettleCrop`): the pixels without data in any window of the run are left out of the
   * solve, so no window takes the rebuilt route for them; the first window served reads every
   * window's file for that. Reads the file afresh, outside the frame cache, and returns its bytes
   * with the traces and background.
   */
  async serveWindow(
    window: CompressedWindow,
    library: { version: number; bytes: Uint8Array } | null,
  ): Promise<WindowSolved> {
    const t0 = performance.now();
    const w = this.windows.find((x) => x.index === window.index);
    if (!w || w.start !== window.start || w.frames !== window.frames)
      throw new Error(
        `factors: window ${window.index} (${window.start}+${window.frames}) is not a compressed window`,
      );
    if (library?.version !== this.lib?.version) {
      this.dropSolvers();
      this.lib = library;
    }
    if (this.keep === undefined) await this.takeCrop();
    const factors = await this.readWindow(w);
    this.reads++;
    const readMs = performance.now() - t0;
    if (this.disposed) throw new Error('look-back stopped');
    const mismatch = (start: number, frames: number) =>
      new Error(
        `factors: ${factorName(w.index)} holds frames ${start}+${frames}, the compressor listed ${w.start}+${w.frames}`,
      );
    const x = this.windowSolver();
    const s0 = performance.now();
    let solved: { traces: Float32Array; background?: Float32Array; projected: boolean };
    let cells = 0;
    if (x) {
      const r = solveWindow(x, factors, (b) => this.deps.open(b), this.px, false, true);
      if (r.start !== w.start || r.count !== w.frames) throw mismatch(r.start, r.count);
      cells = x.ids().length;
      solved = r;
    } else {
      // No library yet: nothing to solve; the file is still checked against the listing.
      const win = this.deps.open(factors);
      try {
        if (win.start !== w.start || win.frames !== w.frames) throw mismatch(win.start, win.frames);
      } finally {
        win.free();
      }
      solved = { traces: new Float32Array(0), projected: false };
    }
    const solveMs = performance.now() - s0;
    return {
      version: x ? this.lib!.version : 0,
      start: w.start,
      count: w.frames,
      cells,
      factors,
      traces: solved.traces,
      ...(solved.background && cells > 0 ? { background: solved.background } : {}),
      projected: solved.projected,
      cropPx: this.keep?.px ?? 0,
      timing: {
        readMs,
        preprocessMs: 0,
        solveMs,
        otherMs: Math.max(0, performance.now() - t0 - readMs - solveMs),
        waitMs: 0,
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const c of this.cache.splice(0)) c.win.free();
    this.dropSolvers();
  }

  /**
   * The pending library becomes the one in hand (its solvers are built on first use), unless the
   * one in hand is as new (a window request's own library).
   */
  private applyLibrary(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    if (p.version <= (this.lib?.version ?? 0)) return;
    this.dropSolvers();
    this.lib = p;
  }

  /** The frame solver on the library in hand (null: none yet). */
  private frameSolver(): FactorSolver | null {
    if (!this.lib) return null;
    this.solver ??= this.deps.solver(this.lib.bytes);
    return this.solver;
  }

  /** The window solver on the library in hand, cropped (null: no library yet). */
  private windowSolver(): WindowSolverLike | null {
    if (!this.lib) return null;
    if (!this.extractor) {
      const x = this.deps.extractor(this.lib.bytes);
      try {
        if (this.keep) x.crop(this.keep.mask);
      } catch (err) {
        x.free();
        throw err;
      }
      this.extractor = x;
    }
    return this.extractor;
  }

  /** The crop over every window of the run (`SettleCrop`), once. */
  private async takeCrop(): Promise<void> {
    const crop = this.deps.crop();
    try {
      for (const w of this.windows) {
        const bytes = await this.readWindow(w);
        this.reads++;
        if (this.disposed) throw new Error('look-back stopped');
        crop.add(bytes);
      }
      const px = crop.leftOut();
      this.keep = px > 0 ? { mask: crop.keep(), px } : null;
    } finally {
      crop.free();
    }
    // A solver built before the crop is not cropped.
    this.extractor?.free();
    this.extractor = null;
  }

  private dropSolvers(): void {
    this.solver?.free();
    this.solver = null;
    this.extractor?.free();
    this.extractor = null;
  }

  /** Window `w`'s factor file. */
  private readWindow(w: CompressedWindow): Promise<Uint8Array> {
    return this.files.read(factorName(w.index));
  }

  private async window(frame: number): Promise<Cached> {
    if (this.disposed) throw new Error('look-back stopped');
    const hit = this.cache.find((c) => frame >= c.start && frame < c.start + c.frames);
    if (hit) return hit;
    const w = this.windows.find((x) => frame >= x.start && frame < x.start + x.frames);
    if (!w) throw new Error(`factors: frame ${frame} is in no compressed window`);
    const name = factorName(w.index);
    const win = this.deps.open(await this.readWindow(w));
    if (win.start !== w.start || win.frames !== w.frames) {
      win.free();
      throw new Error(
        `factors: ${name} holds frames ${win.start}+${win.frames}, the compressor listed ${w.start}+${w.frames}`,
      );
    }
    this.reads++;
    const c: Cached = { start: w.start, frames: w.frames, win, never: win.neverValid?.() ?? null };
    this.cache.push(c);
    if (this.cache.length > FACTOR_CACHE) this.cache.shift()!.win.free();
    return c;
  }
}
