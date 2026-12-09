import { describe, expect, it, vi } from 'vitest';
import { FactorReader, type FactorSolver } from '../lib/factor-reader.ts';
import type { FactorWindowLike } from '../lib/factor-frames.ts';
import {
  FactorsUnavailable,
  FactorTap,
  QUANT_MISSING,
  TAP_FULL_TEXT,
  TAP_MAX_WINDOWS,
} from '../lib/factor-tap.ts';
import type { CompressToLookback } from '../workers/compress-types.ts';

const PX = 2;
const QUANT = 4;
const S = 1;

/** Frames `start..start + count` tapped, frame t's pixels quantized from t and -t. */
function frames(start: number, count: number): CompressToLookback {
  const data = new Int16Array(count * PX);
  for (let k = 0; k < count; k++) {
    data[k * PX] = (start + k) * QUANT;
    data[k * PX + 1] = -(start + k) * QUANT;
  }
  return { type: 'frames', session: S, start, count, quant: QUANT, data };
}
const win = (index: number, start: number, n: number) => ({ index, start, frames: n });
const closed = (index: number, start: number, n: number): CompressToLookback => ({
  type: 'closed',
  session: S,
  window: win(index, start, n),
});
const written = (index: number, start: number, n: number): CompressToLookback => ({
  type: 'written',
  session: S,
  window: win(index, start, n),
  folder: 'run1',
});

describe('FactorTap', () => {
  it('gives the factors up past its bound when nothing prunes it, and holds no more frames', async () => {
    const t = new FactorTap();
    const W = 4;
    let at = 0;
    // Windows close, but the slow loop never says what it has seen (no prune).
    for (let k = 0; at + W <= TAP_MAX_WINDOWS * W; k++, at += W) {
      t.handle(frames(at, W));
      t.handle(closed(k, at, W));
    }
    expect(t.held).toBe(TAP_MAX_WINDOWS * W);
    expect(t.gone).toBeNull();
    t.handle(frames(at, 1));
    expect(t.gone).toBe(TAP_FULL_TEXT);
    expect(t.held).toBe(0);
    t.handle(frames(at + 1, W));
    expect(t.held).toBe(0);
    // A waiting request resolves at once, and reads no frame.
    await t.reach(at + 10);
    expect(t.route(at + 1, at + 2).kind).toBe('missing');
  });

  it('stays within its bound while the slow loop says what it has seen', () => {
    const t = new FactorTap();
    const W = 4;
    for (let k = 0; k < 10 * TAP_MAX_WINDOWS; k++) {
      t.handle(frames(k * W, W));
      t.handle(closed(k, k * W, W));
      t.prune((k + 1) * W);
    }
    expect(t.gone).toBeNull();
    expect(t.held).toBe(0);
  });

  it('serves a window from its factors only once it closed by the request, by frame index', () => {
    const t = new FactorTap();
    t.handle(frames(0, 3));
    t.handle(frames(3, 1));
    // Frame 3 completes window 0..4.
    t.handle(closed(0, 0, 4));
    t.handle(frames(4, 2));
    // Taken at 3: window 0 had not closed, so its frames are the open window's.
    expect(t.route(3, 3).kind).toBe('open');
    expect(t.route(0, 3).kind).toBe('open');
    // Taken at 4: frame 3 (the one that completed the window) reads the factors, frame 4 (the
    // first after) the open window, at its own index.
    expect(t.route(3, 4)).toEqual({ kind: 'window', window: win(0, 0, 4) });
    const r4 = t.route(4, 4);
    expect(r4.kind).toBe('open');
    const y = new Float32Array(PX);
    t.dequantize((r4 as { data: Int16Array }).data, y);
    expect(Array.from(y)).toEqual([4, -4]);
  });

  it('prunes the open frames of windows closed by a request, and a lagging request then reads the written window', () => {
    const t = new FactorTap();
    t.handle(frames(0, 4));
    t.handle(closed(0, 0, 4));
    t.handle(frames(4, 2));
    expect(t.held).toBe(6);
    t.prune(3);
    expect(t.held).toBe(6);
    t.prune(4);
    expect(t.held).toBe(2);
    // A request taken at 3 after the prune: not in the buffer, not written yet.
    expect(t.route(1, 3).kind).toBe('missing');
    t.handle(written(0, 0, 4));
    expect(t.route(1, 3)).toEqual({ kind: 'window', window: win(0, 0, 4) });
  });

  it('waits for the tap to reach a request and for a closed window to be written', async () => {
    const t = new FactorTap();
    let reached = false;
    const p = t.reach(4).then(() => (reached = true));
    t.handle(frames(0, 3));
    await Promise.resolve();
    expect(reached).toBe(false);
    t.handle(frames(3, 1));
    await p;
    expect(reached).toBe(true);
    const w = t.whenWritten(win(0, 0, 4));
    t.handle(written(0, 0, 4));
    expect(await w).toBe(true);
    expect(t.folder).toBe('run1');
  });

  it('ends every wait when the factors are given up', async () => {
    const t = new FactorTap();
    const reach = t.reach(10);
    const w = t.whenWritten(win(0, 0, 4));
    t.handle({ type: 'gone', session: S, reason: 'backlog' });
    await reach;
    expect(await w).toBe(false);
    expect(t.gone).toBe('backlog');
  });

  it('dequantizes a sample without data to NaN', () => {
    const t = new FactorTap();
    t.handle(frames(0, 1));
    const y = new Float32Array(2);
    t.dequantize(Int16Array.of(QUANT_MISSING, 6), y);
    expect(Number.isNaN(y[0])).toBe(true);
    expect(y[1]).toBe(1.5);
  });
});

describe('FactorReader on a tap', () => {
  function setup() {
    const tap = new FactorTap();
    const reads: string[] = [];
    const files = {
      read: vi.fn(async (name: string) => {
        reads.push(name);
        return Uint8Array.of(Number(name.slice(1, -4)));
      }),
    };
    // A rebuilt frame's pixels are 100 + its stream frame (the open window's are t, -t).
    const open = (bytes: Uint8Array): FactorWindowLike => {
      const w = tap.written.find((x) => x.index === bytes[0])!;
      return {
        start: w.start,
        frames: w.frames,
        reconstruct(t0, n, out) {
          for (let k = 0; k < n; k++)
            for (let p = 0; p < PX; p++) out[k * PX + p] = 100 + w.start + t0 + k;
        },
        free: () => {},
      };
    };
    const keeps: (number | undefined)[] = [];
    const solver = (lib: Uint8Array, keep?: { version: number }): FactorSolver => {
      keeps.push(keep?.version);
      return {
        cells: 1,
        processFrames: (y) => Float32Array.of(y[0] + 1000 * lib[0]),
        lastBackground: () => Float32Array.of(0),
        free: () => {},
      };
    };
    const r = new FactorReader(
      files,
      tap.written,
      PX,
      {
        open,
        solver,
        extractor: () => {
          throw new Error('not used');
        },
        crop: () => {
          throw new Error('not used');
        },
      },
      tap,
    );
    return { tap, r, reads, keeps };
  }
  const F = (frame: number) => ({ frame, block: 0 });

  it('reads a closed window from its factors and the open window from the tap, and counts both', async () => {
    const { tap, r } = setup();
    r.setLibrary(1, Uint8Array.of(1));
    tap.handle(frames(0, 4));
    tap.handle(closed(0, 0, 4));
    tap.handle(written(0, 0, 4));
    tap.handle(frames(4, 2));
    const out = new Float32Array(3 * PX);
    const s = await r.serve([F(2), F(3), F(5)], out, undefined, { at: 6 });
    expect(Array.from(out)).toEqual([102, 102, 103, 103, 5, -5]);
    expect(Array.from(s.traces)).toEqual([1102, 1103, 1005]);
    expect(s.from).toEqual({ written: 2, open: 1 });
  });

  it('waits for a window closed by the request until its file is written', async () => {
    const { tap, r } = setup();
    tap.handle(frames(0, 4));
    tap.handle(closed(0, 0, 4));
    const out = new Float32Array(PX);
    let done = false;
    const p = r.serve([F(1)], out, undefined, { at: 4 }).then(() => (done = true));
    await new Promise((res) => setTimeout(res, 0));
    expect(done).toBe(false);
    tap.handle(written(0, 0, 4));
    await p;
    expect(Array.from(out)).toEqual([101, 101]);
  });

  it('throws FactorsUnavailable when the factors are given up', async () => {
    const { tap, r } = setup();
    tap.handle(frames(0, 4));
    tap.handle(closed(0, 0, 4));
    const p = r.serve([F(1)], new Float32Array(PX), undefined, { at: 4 });
    tap.handle({ type: 'gone', session: S, reason: 'GPU lost' });
    await expect(p).rejects.toBeInstanceOf(FactorsUnavailable);
  });

  it('solves with the library a request names, and zeroes pixels outside its keep', async () => {
    const { tap, r, keeps } = setup();
    r.setLibrary(1, Uint8Array.of(1));
    r.setLibrary(2, Uint8Array.of(2));
    r.setKeep(3, Uint8Array.of(1, 0));
    tap.handle(frames(0, 2));
    const out = new Float32Array(PX);
    const s = await r.serve([F(1)], out, undefined, { at: 2, version: 1, keepVersion: 3 });
    expect(s.version).toBe(1);
    expect(Array.from(out)).toEqual([1, 0]);
    expect(keeps).toEqual([3]);
    const s2 = await r.serve([F(1)], out, undefined, { at: 2 });
    expect(s2.version).toBe(2);
    expect(Array.from(out)).toEqual([1, -1]);
  });
});
