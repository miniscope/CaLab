import { describe, expect, it } from 'vitest';
import {
  kernelLimits,
  limitNotes,
  riseFloor,
  LIMIT_MARGIN,
  RATIO_BOUND,
} from '../kernel-limits.ts';

/** A subset fit: slow pair plus an optional fast component (defaults: none). */
function fit(
  subsetIdx: number,
  tauRise: number,
  tauDecay: number,
  fast: { tauRiseFast: number; tauDecayFast: number; betaFast: number; beta?: number } = {
    tauRiseFast: 0,
    tauDecayFast: 0,
    betaFast: 0,
  },
  trustworthy = true,
) {
  return { subsetIdx, trustworthy, tauRise, tauDecay, beta: fast.beta ?? 1, ...fast };
}

const fs = 20; // dt = 50 ms, so the rise floor is one frame
const rects = [{ session: 0 }, { session: 0 }, { session: 0 }, { session: 0 }];

describe('kernelLimits', () => {
  it('reads a kernel clear of every limit as resolved', () => {
    const h = [{ subsets: rects.map((_, i) => fit(i, 0.15, 1.5)) }];
    const l = kernelLimits(0.15, 1.5, h, rects, [fs], 5)!;
    expect(l.rise_floor).toBeCloseTo(0.05, 12);
    expect(l.rise_over_floor).toBeCloseTo(3, 12);
    expect(l.decay_over_rise).toBeCloseTo(10, 12);
    expect(l.rise_not_resolved).toBe(false);
    expect(l.fast_at_limit).toBe(false);
    expect(l.fast_area_share).toBeNull();
    expect(l.subsets.fits).toBe(4);
    expect(l.subsets.rise_at_floor).toBe(0);
    expect(limitNotes(l)).toEqual({ rise: null, fast: null });
  });

  it('flags a rise on the one-frame floor, within the margin', () => {
    const tauR = 0.05 * LIMIT_MARGIN * 0.999;
    const h = [{ subsets: rects.map((_, i) => fit(i, tauR, 0.6)) }];
    const l = kernelLimits(tauR, 0.6, h, rects, [fs], 5)!;
    expect(l.rise_at_floor).toBe(true);
    expect(l.ratio_at_bound).toBe(false);
    expect(l.rise_not_resolved).toBe(true);
    expect(l.subsets.rise_at_floor).toBe(4);
    expect(limitNotes(l).rise?.label).toBe('Rise not resolved');
    expect(limitNotes(l).rise?.title).toMatch(/floor of 50\.0 ms/);

    const above = kernelLimits(0.05 * LIMIT_MARGIN * 1.001, 0.6, h, rects, [fs], 5)!;
    expect(above.rise_at_floor).toBe(false);
  });

  it('uses one frame as the floor, also above 200 Hz, and the slowest session over several', () => {
    expect(riseFloor(500)).toBe(1 / 500);
    const fast = kernelLimits(0.004, 0.5, [{ subsets: [] }], rects, [300], 5)!;
    expect(fast.rise_floor).toBeCloseTo(1 / 300, 15);
    expect(fast.rise_at_floor).toBe(false);
    expect(kernelLimits(0.0034, 0.5, [{ subsets: [] }], rects, [300], 5)!.rise_at_floor).toBe(true);
    expect(riseFloor(30)).toBeCloseTo(1 / 30, 15);
    const two = [{ session: 0 }, { session: 1 }];
    const l = kernelLimits(0.034, 0.5, [{ subsets: [] }], two, [60, 30], 5)!;
    expect(l.rise_floor).toBeCloseTo(1 / 30, 15);
    expect(l.rise_at_floor).toBe(true);
  });

  it('flags a decay that collapses onto the rise (the ratio bound)', () => {
    const l = kernelLimits(0.3, 0.3 * RATIO_BOUND * 1.04, [{ subsets: [] }], rects, [fs], 5)!;
    expect(l.ratio_at_bound).toBe(true);
    expect(l.rise_not_resolved).toBe(true);
    expect(limitNotes(l).rise?.title).toMatch(/could not tell the rise from the decay/);
  });

  it('counts fast components on their gate and ceilings, per subset and its own tau decay', () => {
    const dt = 1 / fs;
    const onGate = { tauRiseFast: 0.5 * dt, tauDecayFast: 2 * dt, betaFast: 1, beta: 1 };
    const onCeilings = { tauRiseFast: 2 * dt, tauDecayFast: 0.15 * 1.5, betaFast: 0.1, beta: 1 };
    const free = { tauRiseFast: 0.5 * dt, tauDecayFast: 2 * dt, betaFast: 0.1, beta: 1 };
    const h = [
      {
        subsets: [
          fit(0, 0.15, 1.5, onGate),
          fit(1, 0.15, 1.5, onCeilings),
          fit(2, 0.15, 1.5, free),
          fit(3, 0.15, 1.5, onGate, false), // untrusted: not counted
        ],
      },
    ];
    const l = kernelLimits(0.15, 1.5, h, rects, [fs], 5)!;
    expect(l.subsets.fits).toBe(3);
    expect(l.subsets.fast_fits).toBe(3);
    expect(l.subsets.fast_at_gate).toBe(1);
    expect(l.subsets.fast_rise_at_ceiling).toBe(1);
    expect(l.subsets.fast_decay_at_ceiling).toBe(1);
    expect(l.subsets.fast_at_limit).toBe(2);
    expect(l.fast_at_limit).toBe(true);
    expect(l.rise_not_resolved).toBe(false);
    // Area shares beta (td - tr) / total: the median of the three fits.
    const share = (bf: number, trf: number, tdf: number) =>
      (bf * (tdf - trf)) / (bf * (tdf - trf) + 1 * (1.5 - 0.15));
    const shares = [
      share(1, 0.5 * dt, 2 * dt),
      share(0.1, 2 * dt, 0.225),
      share(0.1, 0.5 * dt, 2 * dt),
    ].sort((a, b) => a - b);
    expect(l.fast_area_share).toBeCloseTo(shares[1], 12);
    const note = limitNotes(l);
    expect(note.rise).toBeNull();
    expect(note.fast?.title).toMatch(/In 2 of 3 subset fits/);
  });

  it('reads only the trailing window of iterations that hold fits', () => {
    const onFloor = { subsets: rects.map((_, i) => fit(i, 0.05, 1.5)) };
    const clear = { subsets: rects.map((_, i) => fit(i, 0.15, 1.5)) };
    const l = kernelLimits(0.15, 1.5, [onFloor, clear, { subsets: [] }], rects, [fs], 1)!;
    expect(l.subsets.fits).toBe(4);
    expect(l.subsets.rise_at_floor).toBe(0);
  });

  it('gives no readout without a usable kernel', () => {
    expect(kernelLimits(0, 1, [], rects, [fs], 5)).toBeNull();
    expect(kernelLimits(0.1, Number.NaN, [], rects, [fs], 5)).toBeNull();
    expect(kernelLimits(0.1, 1, [], rects, [], 5)).toBeNull();
  });
});
