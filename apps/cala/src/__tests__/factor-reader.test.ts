import { describe, expect, it, vi } from 'vitest';
import {
  FACTOR_CACHE,
  FactorReader,
  type FactorSolver,
  type WindowSolverLike,
} from '../lib/factor-reader.ts';
import type { FactorWindowLike } from '../lib/factor-frames.ts';

const PX = 3;
/** Three windows of 10 frames from frame 0. */
const EVEN = [0, 1, 2].map((i) => ({ start: 10 * i, frames: 10 }));

/**
 * Window files whose byte 0 is the window index; window i holds `layout[i]` (default: frames
 * 10*i.., 10 frames each), and a rebuilt frame's pixels are its stream frame.
 * `leftOut`: the pixels the crop leaves out (`SettleCrop`; 0: none).
 */
function setup(leftOut = 0, layout = EVEN) {
  const reads: string[] = [];
  const files = {
    read: vi.fn(async (name: string) => {
      reads.push(name);
      return Uint8Array.of(Number(name.slice(1, -4)));
    }),
  };
  const windows = layout.map((w, i) => ({ index: i, ...w }));
  const freed: number[] = [];
  const open = (bytes: Uint8Array): FactorWindowLike => {
    const i = bytes[0];
    const { start, frames } = layout[i];
    return {
      start,
      frames,
      reconstruct(t0, n, out) {
        for (let k = 0; k < n; k++) for (let p = 0; p < PX; p++) out[k * PX + p] = start + t0 + k;
      },
      neverValid: () => Uint8Array.of(0, 0, 1),
      free: () => void freed.push(i),
    };
  };
  const solver = (lib: Uint8Array): FactorSolver => ({
    cells: 1,
    processFrames: (y) => Float32Array.of(y[0] + 1000 * lib[0]),
    lastBackground: () => Float32Array.of(0.5),
    free: vi.fn(),
  });
  // The window solver: window 2 has a pixel without data under the library (rebuilt route)
  // unless the library is cropped. Projection gives 100 * lib + frame, rebuilt frames
  // 200 * lib + the frame's first pixel.
  const extractors: { lib: number; freed: boolean; cropped: boolean }[] = [];
  const extractor = (lib: Uint8Array): WindowSolverLike => {
    const me = { lib: lib[0], freed: false, cropped: false };
    extractors.push(me);
    let win = -1;
    let last = new Float32Array(0);
    const bg = (k: number) => new Float32Array(k).fill(0.25);
    return {
      ids: () => Uint32Array.of(7),
      get start() {
        return layout[win].start;
      },
      open: (bytes) => ((win = bytes[0]), layout[win].frames),
      neverValidUnder: () => win === 2 && !me.cropped,
      crop: (keep) => void (me.cropped = keep.length === PX),
      coldStart: () => {},
      solve: (t0, k) => {
        last = bg(k);
        return Float32Array.from({ length: k }, (_, j) => 100 * me.lib + t0 + j);
      },
      solveFrames: (y, k) => {
        last = bg(k);
        return Float32Array.from({ length: k }, (_, j) => 200 * me.lib + y[j * PX]);
      },
      lastSigned: () => new Float32Array(0),
      lastBackground: () => last,
      free: () => void (me.freed = true),
    };
  };
  const added: number[] = [];
  const crop = () => ({
    add: (bytes: Uint8Array) => void added.push(bytes[0]),
    leftOut: () => leftOut,
    keep: () => Uint8Array.of(1, 1, 0),
    free: () => {},
  });
  const r = new FactorReader(files, windows, PX, { open, solver, extractor, crop });
  return { r, reads, freed, extractors, added };
}
const F = (frame: number) => ({ frame, block: -1 });

/** A window request's library: version `v`, its bytes `[v]` (the fakes read the version from them). */
const L = (v: number) => ({ version: v, bytes: Uint8Array.of(v) });

describe('FactorReader', () => {
  it('rebuilds the asked frames (NaN where never valid) and solves them with the newest library', async () => {
    const t = setup();
    t.r.setLibrary(4, Uint8Array.of(4));
    const out = new Float32Array(2 * PX);
    const s = await t.r.serve([F(3), F(12)], out);
    expect([...out]).toEqual([3, 3, NaN, 12, 12, NaN]);
    expect(s.version).toBe(4);
    expect([...s.traces]).toEqual([4003, 4012]);
    expect([...s.background!]).toEqual([0.5, 0.5]);
  });
  it('before a library it rebuilds but solves nothing (version 0)', async () => {
    const t = setup();
    const s = await t.r.serve([F(0)], new Float32Array(PX));
    expect(s.version).toBe(0);
    expect(s.traces).toHaveLength(0);
  });
  it('reads each window once while cached, and frees what leaves the cache', async () => {
    const t = setup();
    const out = new Float32Array(PX);
    for (const f of [0, 1, 11, 2, 21, 3]) await t.r.serve([F(f)], out);
    expect(t.reads).toEqual(['f0.bin', 'f1.bin', 'f2.bin', 'f0.bin']);
    expect(FACTOR_CACHE).toBe(2);
    expect(t.freed).toEqual([0, 1]);
  });
  it('a held-out frame (skip) is rebuilt but not solved', async () => {
    const t = setup();
    t.r.setLibrary(1, Uint8Array.of(1));
    const s = await t.r.serve([F(0), F(1)], new Float32Array(2 * PX), Uint8Array.of(0, 1));
    expect([...s.traces]).toEqual([1000, 0]);
  });
  it('refuses a frame no compressed window holds, and a file that is not the window listed', async () => {
    const t = setup();
    await expect(t.r.serve([F(30)], new Float32Array(PX))).rejects.toThrow('frame 30');
    const bad = new FactorReader(
      { read: async () => Uint8Array.of(2) },
      [{ index: 0, start: 0, frames: 10 }],
      PX,
      {
        open: (b) => ({ start: 10 * b[0], frames: 10, reconstruct() {}, free() {} }),
        solver: () => {
          throw new Error();
        },
        extractor: () => {
          throw new Error();
        },
        crop: () => {
          throw new Error();
        },
      },
    );
    await expect(bad.serve([F(0)], new Float32Array(PX))).rejects.toThrow('f0.bin');
  });
  it('ragged windows (a session start, a 2-frame window): each frame from the window that holds it', async () => {
    const t = setup(0, [
      { start: 0, frames: 9 },
      { start: 9, frames: 2 },
      { start: 11, frames: 10 },
    ]);
    t.r.setLibrary(1, Uint8Array.of(1));
    const out = new Float32Array(4 * PX);
    const s = await t.r.serve([F(8), F(9), F(10), F(11)], out);
    expect([...out]).toEqual([8, 8, NaN, 9, 9, NaN, 10, 10, NaN, 11, 11, NaN]);
    expect([...s.traces]).toEqual([1008, 1009, 1010, 1011]);
    expect(t.reads).toEqual(['f0.bin', 'f1.bin', 'f2.bin']);
    const w = await t.r.serveWindow({ index: 1, start: 9, frames: 2 }, L(1));
    expect([w.start, w.count]).toEqual([9, 2]);
    expect([...w.traces]).toEqual([100, 101]); // projection, from the window's first frame
  });
  it('after dispose a serve fails with "look-back stopped"', async () => {
    const t = setup();
    t.r.dispose();
    await expect(t.r.serve([F(0)], new Float32Array(PX))).rejects.toThrow('look-back stopped');
  });
  it('serves a whole window by projection: its file bytes, traces and background, frame-major', async () => {
    const t = setup();
    const s = await t.r.serveWindow({ index: 1, start: 10, frames: 10 }, L(2));
    expect(s.version).toBe(2);
    expect(s.projected).toBe(true);
    expect([s.start, s.count, s.cells]).toEqual([10, 10, 1]);
    expect([...s.factors]).toEqual([1]);
    expect([...s.traces]).toEqual(Array.from({ length: 10 }, (_, k) => 200 + k));
    expect([...s.background!]).toEqual(new Array(10).fill(0.25));
    // Every window read once for the crop, then the window afresh, outside the frame cache;
    // the frame solver is not built for it. Nothing to leave out: the library is not cropped.
    expect(t.reads).toEqual(['f0.bin', 'f1.bin', 'f2.bin', 'f1.bin']);
    expect(t.added).toEqual([0, 1, 2]);
    expect(t.extractors).toEqual([{ lib: 2, freed: false, cropped: false }]);
    expect(s.cropPx).toBe(0);
  });
  it('a window with a pixel without data under the library is solved on rebuilt frames', async () => {
    const t = setup();
    const s = await t.r.serveWindow({ index: 2, start: 20, frames: 10 }, L(3));
    expect(s.projected).toBe(false);
    expect([...s.traces]).toEqual(Array.from({ length: 10 }, (_, k) => 600 + 20 + k));
    expect([...s.background!]).toEqual(new Array(10).fill(0.25));
    // The rebuilt route opened the window for its frames and freed it.
    expect(t.freed).toEqual([2]);
  });
  it('with pixels to leave out, the window solve is cropped and every window goes by projection', async () => {
    const t = setup(1);
    const s = await t.r.serveWindow({ index: 2, start: 20, frames: 10 }, L(3));
    expect(s.projected).toBe(true);
    expect(s.cropPx).toBe(1);
    expect([...s.traces]).toEqual(Array.from({ length: 10 }, (_, k) => 300 + k));
    // The crop is taken once per run; a later library is cropped too.
    await t.r.serveWindow({ index: 1, start: 10, frames: 10 }, L(4));
    expect(t.added).toEqual([0, 1, 2]);
    expect(t.extractors.map((x) => [x.lib, x.cropped])).toEqual([
      [3, true],
      [4, true],
    ]);
  });
  it("a window is solved with its request's library, never with one sent on its own", async () => {
    const t = setup();
    t.r.setLibrary(5, Uint8Array.of(5));
    const s = await t.r.serveWindow({ index: 1, start: 10, frames: 10 }, L(4));
    expect(s.version).toBe(4);
    expect(t.extractors.map((x) => x.lib)).toEqual([4]);
  });
  it('a new library replaces the window solver (the old one is freed)', async () => {
    const t = setup();
    await t.r.serveWindow({ index: 0, start: 0, frames: 10 }, L(1));
    await t.r.serveWindow({ index: 1, start: 10, frames: 10 }, L(1));
    const s = await t.r.serveWindow({ index: 1, start: 10, frames: 10 }, L(2));
    expect(s.version).toBe(2);
    expect(t.extractors).toEqual([
      { lib: 1, freed: true, cropped: false },
      { lib: 2, freed: false, cropped: false },
    ]);
    t.r.dispose();
    expect(t.extractors[1].freed).toBe(true);
  });
  it('a whole window before a library solves nothing (version 0); a window not listed is refused', async () => {
    const t = setup();
    const s = await t.r.serveWindow({ index: 0, start: 0, frames: 10 }, null);
    expect(s.version).toBe(0);
    expect(s.traces).toHaveLength(0);
    expect(s.background).toBeUndefined();
    await expect(t.r.serveWindow({ index: 0, start: 0, frames: 9 }, null)).rejects.toThrow(
      'not a compressed window',
    );
  });
});
