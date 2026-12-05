// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  discardedOf,
  FactorSource,
  KEPT_WINDOWS,
  keptInputFrames,
  playNext,
  type FactorWindowInspectLike,
} from '../lib/factor-source.ts';
import { sampleFrame } from '../lib/factor-inspect.ts';
import { startPlayback } from '../lib/viewer-store.ts';

const W = 4;
const H = 2;
const WIN = 600;
const windows = Array.from({ length: 6 }, (_, i) => ({ index: i, start: i * WIN, frames: WIN }));

/** A factor window whose every rebuilt pixel is its window index; bytes[0] names the window. */
function fakeWindow(bytes: Uint8Array): FactorWindowInspectLike & { freed: boolean } {
  const index = bytes[0];
  const w = {
    freed: false,
    width: W,
    height: H,
    tile: 4,
    tiling: 'plain',
    frames: WIN,
    start: index * WIN,
    reconstruct: (_t0: number, _n: number, out: Float32Array) => out.fill(index),
    tileStats: () => new Float64Array([0, 0, W, H, 1, 1, 1, 1]),
    tileFactors: () => {
      throw new Error('not used');
    },
    discardedMean: () => new Float32Array(W * H),
    free: () => {
      w.freed = true;
    },
  };
  return w;
}

/** Factor files whose reads resolve when the test says so, in any order. */
function deferredFiles() {
  const pending = new Map<string, () => void>();
  return {
    files: {
      read: (name: string) =>
        new Promise<Uint8Array>((resolve) => {
          pending.set(name, () => resolve(Uint8Array.of(Number(/\d+/.exec(name)![0]))));
        }),
    },
    resolve: async (name: string) => {
      pending.get(name)!();
      pending.delete(name);
      // Let the read's continuations run.
      for (let i = 0; i < 5; i++) await Promise.resolve();
    },
  };
}

const source = (files: { read: (n: string) => Promise<Uint8Array> }) =>
  new FactorSource({ folder: 'run', tiling: 'plain', windows }, files, fakeWindow);

describe('the discarded map', () => {
  it('is NaN where a pixel misses a sample in some frame of the window, or is constant', () => {
    const win = fakeWindow(Uint8Array.of(0));
    win.discardedMean = () => new Float32Array([1, 2, 3, 0, 5, 6, 7, 8]);
    expect([...discardedOf(win)]).toEqual([1, 2, 3, NaN, 5, 6, 7, 8]);
    win.alwaysValid = () => Uint8Array.from([0, 1, 1, 1, 1, 1, 1, 0]);
    expect([...discardedOf(win)]).toEqual([NaN, 2, 3, NaN, 5, 6, 7, NaN]);
  });
});

describe('the window cache', () => {
  it('a slider moved 599 -> 600 -> 599: the late decode of window 1 never closes window 0', async () => {
    const d = deferredFiles();
    const src = source(d.files);
    const first = src.window(windows[0]);
    await d.resolve('f0.bin');
    expect((await first).rebuild(599)[0]).toBe(0);
    // 600 asks for window 1; back on 599 before it arrives asks for window 0 again (a cache hit).
    const one = src.window(windows[1]);
    const zero = await src.window(windows[0]);
    await d.resolve('f1.bin');
    await one;
    // The newest request's view still rebuilds.
    expect(zero.rebuild(599)[0]).toBe(0);
    src.dispose();
  });

  it('out-of-order decodes: the newest request is delivered and pinned, the cache stays bounded', async () => {
    const d = deferredFiles();
    const src = source(d.files);
    const order: number[] = [];
    const calls = [0, 1, 2, 3, 4].map((i) =>
      src.window(windows[i]).then((v) => {
        order.push(v.window.index);
        return v;
      }),
    );
    // The newest request (window 4) resolves first, the older ones after it.
    await d.resolve('f4.bin');
    for (const n of ['f2.bin', 'f0.bin', 'f3.bin', 'f1.bin']) await d.resolve(n);
    const views = await Promise.all(calls);
    expect(order[0]).toBe(4);
    expect(src.held()).toHaveLength(KEPT_WINDOWS);
    expect(src.held()).toContain(4);
    expect(views[4].rebuild(4 * WIN)[0]).toBe(4);
    src.dispose();
    expect(() => views[4].rebuild(4 * WIN)).toThrow(/no longer open/);
  });

  it('prefetch decodes the next window ahead, and a window call for it is then a hit', async () => {
    const reads: string[] = [];
    const src = source({
      read: async (name) => {
        reads.push(name);
        return Uint8Array.of(Number(/\d+/.exec(name)![0]));
      },
    });
    await src.window(windows[0]);
    src.prefetch(windows[1]);
    expect(src.windowNow(windows[1])).toBeNull();
    await src.window(windows[1]);
    expect(reads).toEqual(['f0.bin', 'f1.bin']);
    expect(src.held()).toEqual([0, 1]);
    // A held window is there at once.
    expect(src.windowNow(windows[0])?.rebuild(0)[0]).toBe(0);
    src.dispose();
  });
});

describe('raw frames and play order', () => {
  const src = source({ read: async () => new Uint8Array() });
  const raw = keptInputFrames(src, W * H);

  it('kept input frames: one in 300, nearest and next within a session', () => {
    expect(raw.everyFrame).toBe(false);
    expect(raw.has(150)).toBe(true);
    expect(raw.has(151)).toBe(false);
    expect(raw.nearest(0, 0, 1250)).toBe(150);
    expect(raw.nearest(700, 0, 1250)).toBe(750);
    expect(raw.nearest(1249, 0, 1250)).toBe(1050);
    // A session that starts past the first sample.
    expect(raw.nearest(1250, 1250, 2000)).toBe(1350);
    expect(raw.nearest(10, 200, 400)).toBeNull();
    expect(raw.next(150, 1250)).toBe(450);
    expect(raw.next(151, 1250)).toBe(450);
    expect(raw.next(0, 1250)).toBe(150);
    expect(raw.next(1050, 1250)).toBeNull();
    expect(raw.marks(0, 1250)).toEqual([0, 1, 2, 3].map(sampleFrame));
  });

  it('play steps every frame (rebuilt) or every frame with a raw view, and loops in the session', () => {
    expect(playNext(10, 0, 1250, null, false)).toBe(11);
    expect(playNext(1249, 0, 1250, null, false)).toBeNull();
    expect(playNext(1249, 0, 1250, null, true)).toBe(0);
    expect(playNext(150, 0, 1250, raw, false)).toBe(450);
    expect(playNext(1050, 0, 1250, raw, false)).toBeNull();
    expect(playNext(1050, 0, 1250, raw, true)).toBe(150);
    // One frame with a raw view: nothing else to show.
    expect(playNext(150, 0, 300, raw, true)).toBeNull();
  });
});

describe('startPlayback', () => {
  let frames: ((t: number) => void)[] = [];
  let clock = 0;
  afterEach(() => {
    vi.unstubAllGlobals();
    frames = [];
    clock = 0;
  });
  /** Animation frames every `dt` ms for `span` ms more. */
  const run = (span: number, dt: number) => {
    const stop = clock + span;
    while (clock + dt <= stop + 1e-6) {
      clock += dt;
      const f = frames;
      frames = [];
      for (const cb of f) cb(clock);
    }
  };
  const stub = () => {
    vi.stubGlobal('performance', { now: () => 0 });
    vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
  };

  it('one frame per interval, at most one per animation frame (the Raw file tab)', () => {
    stub();
    let steps = 0;
    startPlayback({
      fps: () => 40,
      busy: () => false,
      step: (n) => !!(steps += n),
      onEnd: () => {},
    });
    // 40 fps on 60 Hz: a step on every other animation frame.
    run(1000, 1000 / 60);
    expect(steps).toBe(30);
  });

  it('keepRate holds the rate above the refresh rate, waits while busy, and stops at the end', () => {
    stub();
    let advanced = 0;
    let calls = 0;
    let busy = false;
    let ended = false;
    startPlayback({
      fps: () => 240,
      busy: () => busy,
      step: (n) => {
        calls++;
        advanced += n;
        return advanced < 400;
      },
      onEnd: () => (ended = true),
      keepRate: true,
    });
    run(1000, 1000 / 60);
    expect(advanced).toBeGreaterThanOrEqual(238);
    expect(advanced).toBeLessThanOrEqual(240);
    expect(calls).toBeLessThanOrEqual(60);
    // Time spent busy is not made up afterwards.
    busy = true;
    const held = advanced;
    run(500, 1000 / 60);
    expect(advanced).toBe(held);
    busy = false;
    run(1000 / 60, 1000 / 60);
    expect(advanced - held).toBeLessThanOrEqual(5);
    run(1000, 1000 / 60);
    expect(ended).toBe(true);
  });

  it('the returned function stops it', () => {
    stub();
    let steps = 0;
    const stop = startPlayback({
      fps: () => 10,
      busy: () => false,
      step: () => !!++steps,
      onEnd: () => {},
    });
    run(250, 10);
    stop();
    const at = steps;
    run(1000, 10);
    expect(steps).toBe(at);
  });
});
