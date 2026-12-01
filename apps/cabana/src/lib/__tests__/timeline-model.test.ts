import { describe, expect, it } from 'vitest';
import {
  columnMeans,
  defaultSpeedMax,
  defaultValueRange,
  finiteQuantile,
  fitRange,
  framesIn,
  placeWindow,
  unit,
} from '../timeline-model.ts';

describe('display ranges', () => {
  it('finiteQuantile interpolates and ignores non-finite values', () => {
    expect(finiteQuantile([1, 2, 3, 4, Number.NaN], 0.5)).toBeCloseTo(2.5);
    expect(finiteQuantile([Number.NaN], 0.5)).toBeNaN();
  });

  it('the default range starts at 0 and sits at the upper tail, not the maximum', () => {
    const v = new Float32Array(10_000).fill(0);
    for (let i = 0; i < 100; i++) v[i * 100] = 1;
    v[5] = 1000;
    const r = defaultValueRange(v);
    expect(r.lo).toBe(0);
    expect(r.hi).toBeGreaterThan(0);
    expect(r.hi).toBeLessThan(1000);
  });

  it('a negative tail lowers the floor; a constant matrix gets a unit range', () => {
    const neg = Float32Array.from({ length: 1000 }, (_, i) => (i % 10) - 3);
    expect(defaultValueRange(neg).lo).toBeLessThan(0);
    expect(defaultValueRange(new Float32Array(50).fill(2))).toEqual({ lo: 0, hi: 2 });
    expect(defaultValueRange(new Float32Array(50))).toEqual({ lo: 0, hi: 1 });
    expect(defaultValueRange([])).toEqual({ lo: 0, hi: 1 });
  });

  it('unit clamps to [0, 1]', () => {
    expect(unit(5, { lo: 0, hi: 10 })).toBe(0.5);
    expect(unit(-1, { lo: 0, hi: 10 })).toBe(0);
    expect(unit(99, { lo: 0, hi: 10 })).toBe(1);
  });

  it('Fit follows the window only when asked: a spike outside it does not move the fit', () => {
    const frames = 100;
    const t = Float64Array.from({ length: frames }, (_, i) => i);
    const v = new Float32Array(frames).fill(1);
    v[90] = 50;
    const fb = { lo: 0, hi: 1 };
    const inside = fitRange(v, (r) => r, 1, frames, t, { t0: 0, t1: 50 }, fb);
    expect(inside.hi).toBeLessThan(2);
    const wide = fitRange(v, (r) => r, 1, frames, t, { t0: 0, t1: 100 }, fb);
    expect(wide.hi).toBeGreaterThanOrEqual(inside.hi);
    expect(fitRange(v, (r) => r, 1, frames, t, { t0: 200, t1: 300 }, fb)).toEqual(fb);
  });
});

describe('windows and columns', () => {
  const t = Float64Array.from({ length: 10 }, (_, i) => i);
  it('framesIn is half open', () => {
    expect(framesIn(t, { t0: 2, t1: 5 })).toEqual([2, 5]);
    expect(framesIn(t, { t0: -3, t1: 100 })).toEqual([0, 10]);
  });

  it('columnMeans averages frames per column and leaves empty columns NaN', () => {
    const v = Float32Array.from([1, 3, 5, 7, 9, 11, 13, 15, 17, 19]);
    const c = columnMeans(v, 0, 10, t, { t0: 0, t1: 10 }, 5);
    expect(Array.from(c)).toEqual([2, 6, 10, 14, 18]);
    const sparse = columnMeans(v, 0, 10, t, { t0: 0, t1: 10 }, 20);
    expect(sparse.filter(Number.isNaN).length).toBe(10);
  });

  it('placeWindow keeps the window inside the recording at its length', () => {
    expect(placeWindow(10, -5, 0, 100)).toEqual({ t0: 0, t1: 10 });
    expect(placeWindow(10, 99, 0, 100)).toEqual({ t0: 90, t1: 100 });
    expect(placeWindow(500, 3, 0, 100)).toEqual({ t0: 0, t1: 100 });
  });
});

describe('the speed lane default', () => {
  it('is ten times the moving threshold, or the fastest plausible speed without one', () => {
    expect(
      defaultSpeedMax({ preprocess: { speed: { min_cm_s: 2 } }, qc: { max_speed_cm_s: 100 } }),
    ).toBe(20);
    expect(
      defaultSpeedMax({ preprocess: { speed: { min_cm_s: 0 } }, qc: { max_speed_cm_s: 100 } }),
    ).toBe(100);
  });
});
