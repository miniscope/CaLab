import { describe, expect, it } from 'vitest';
import { MaxSoFar } from '../lib/max-so-far.ts';
import { MOTION_FLAGGED, MOTION_HELD } from '../lib/motion-flags.ts';
import type { PreviewImage } from '../lib/preview.ts';

const img = (...v: number[]): PreviewImage => ({
  width: v.length,
  height: 1,
  data: Float32Array.from(v),
});

describe('MaxSoFar', () => {
  it('has no image before the second preview', () => {
    const m = new MaxSoFar();
    expect(m.image()).toBeNull();
    m.add(img(1, 2));
    expect(m.image()).toBeNull();
    expect(m.count).toBe(0);
  });

  it('keeps the largest mean of two consecutive previews per pixel', () => {
    const m = new MaxSoFar();
    // Pixel 0: a transient over two previews keeps its height. Pixel 1: a one-preview spike is halved.
    for (const p of [img(0, 0), img(10, 0), img(10, 8), img(0, 0), img(0, 0)]) m.add(p);
    expect(Array.from(m.image()!.data)).toEqual([10, 4]);
    expect(m.count).toBe(4);
  });

  it('folds in held frames and skips frames motion correction flagged', () => {
    const m = new MaxSoFar();
    // A recording with nothing to register holds every frame: its previews still build the image.
    for (const p of [img(1), img(3), img(3)]) m.add(p, MOTION_HELD);
    expect(Array.from(m.image()!.data)).toEqual([3]);
    // A flagged frame (here also held, as a blank frame is) never reaches the max.
    m.add(img(50), MOTION_HELD | MOTION_FLAGGED);
    m.add(img(50), MOTION_FLAGGED);
    expect(Array.from(m.image()!.data)).toEqual([3]);
    expect(m.count).toBe(2);
  });

  it('skips pixels without data and never lets them lower the max', () => {
    const m = new MaxSoFar();
    for (const p of [img(4, NaN), img(6, NaN), img(NaN, 2), img(NaN, 2)]) m.add(p);
    const out = m.image()!.data;
    expect(out[0]).toBe(5);
    expect(out[1]).toBe(2);
  });

  it('returns a copy, and starts over on reset or a new size', () => {
    const m = new MaxSoFar();
    m.add(img(1, 1));
    m.add(img(3, 3));
    const a = m.image()!;
    a.data[0] = 99;
    expect(m.image()!.data[0]).toBe(2);
    m.add(img(5, 5, 5));
    expect(m.image()).toBeNull();
    m.add(img(7, 7, 7));
    expect(Array.from(m.image()!.data)).toEqual([6, 6, 6]);
    m.reset();
    expect(m.image()).toBeNull();
  });
});
