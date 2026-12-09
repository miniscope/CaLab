import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRateTracker,
  formatEta,
  formatRate,
  throttle,
  transferStatsText,
} from '../transfer-stats.ts';

const MiB = 1024 * 1024;

describe('createRateTracker', () => {
  it('reports nothing until a few seconds of data', () => {
    const r = createRateTracker(20_000, 3_000);
    expect(r.rate()).toBeNull();
    r.add(0, 0);
    r.add(1_000, MiB);
    expect(r.rate()).toBeNull();
    expect(r.eta(10 * MiB)).toBeNull();
    r.add(3_000, 3 * MiB);
    expect(r.rate()).toBeCloseTo(MiB);
    expect(r.eta(10 * MiB)).toBeCloseTo(10);
  });

  it('averages over the last 20 s only', () => {
    const r = createRateTracker(20_000, 3_000);
    // 1 MiB/s for 30 s, then 4 MiB/s for 20 s.
    let bytes = 0;
    for (let t = 0; t <= 30_000; t += 1_000) {
      r.add(t, bytes);
      bytes += MiB;
    }
    bytes -= MiB;
    for (let t = 31_000; t <= 50_000; t += 1_000) {
      bytes += 4 * MiB;
      r.add(t, bytes);
    }
    expect(r.rate()).toBeCloseTo(4 * MiB);
  });

  it('keeps the speed when the done bytes drop (a retried part)', () => {
    const r = createRateTracker(20_000, 3_000);
    r.add(0, 0);
    r.add(2_000, 2 * MiB);
    r.add(4_000, 4 * MiB);
    r.add(5_000, 2 * MiB); // a part failed: its 2 MiB start again
    // The earlier samples shift down by the drop: 4 MiB over 5 s, never negative.
    expect(r.rate()).toBeCloseTo(0.8 * MiB);
    r.add(6_000, 3 * MiB);
    expect(r.rate()).toBeCloseTo((5 / 6) * MiB);
  });

  it('starts over when the clock goes back, and on reset', () => {
    const r = createRateTracker(20_000, 3_000);
    r.add(10_000, 0);
    r.add(14_000, 4 * MiB);
    expect(r.rate()).not.toBeNull();
    r.add(5_000, 5 * MiB);
    expect(r.rate()).toBeNull();
    r.add(9_000, 9 * MiB);
    expect(r.rate()).toBeCloseTo(MiB);
    r.reset();
    expect(r.rate()).toBeNull();
  });

  it('gives no ETA when nothing moves', () => {
    const r = createRateTracker(20_000, 3_000);
    r.add(0, 5);
    r.add(5_000, 5);
    expect(r.rate()).toBe(0);
    expect(r.eta(100)).toBeNull();
  });
});

describe('formatEta', () => {
  it('says how long is left in rough words', () => {
    expect(formatEta(null)).toBe('');
    expect(formatEta(-1)).toBe('');
    expect(formatEta(Infinity)).toBe('');
    expect(formatEta(0)).toBe('less than a minute');
    expect(formatEta(59)).toBe('less than a minute');
    expect(formatEta(5 * 60 + 10)).toBe('about 5 min');
    expect(formatEta(59 * 60 + 40)).toBe('about 1 h');
    expect(formatEta(2 * 3600 + 10 * 60)).toBe('about 2 h 10 min');
    expect(formatEta(3 * 3600)).toBe('about 3 h');
    expect(formatEta(3 * 24 * 3600)).toBe('about 3 days');
  });
});

describe('formatRate', () => {
  it('uses kB/s below 1 MB/s, one decimal below 10 MB/s', () => {
    expect(formatRate(null)).toBe('');
    expect(formatRate(850 * 1024)).toBe('850 kB/s');
    expect(formatRate(4.2 * MiB)).toBe('4.2 MB/s');
    expect(formatRate(38.4 * MiB)).toBe('38 MB/s');
  });

  it('joins speed and time left, or says it is estimating', () => {
    expect(transferStatsText(null, null)).toBe('estimating…');
    expect(transferStatsText(4.2 * MiB, 300)).toBe('4.2 MB/s, about 5 min left');
    expect(transferStatsText(0, null)).toBe('0 kB/s');
  });
});

describe('throttle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs the first call at once and collapses the rest into one trailing call', () => {
    const fn = vi.fn();
    const t = throttle(fn, 250, () => Date.now());
    t(1);
    expect(fn).toHaveBeenCalledTimes(1);
    t(2);
    t(3);
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(249);
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenLastCalledWith(3);
    // 100 calls over one second reach fn about four times.
    for (let i = 0; i < 100; i++) {
      t(i);
      vi.advanceTimersByTime(10);
    }
    vi.advanceTimersByTime(250);
    expect(fn.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(fn.mock.calls.length).toBeLessThanOrEqual(7);
    expect(fn).toHaveBeenLastCalledWith(99);
  });

  it('flush runs a pending call now; cancel drops it', () => {
    const fn = vi.fn();
    const t = throttle(fn, 250, () => Date.now());
    t('a');
    t('b');
    t.flush();
    expect(fn).toHaveBeenLastCalledWith('b');
    t('c');
    t.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(2);
    t.flush(); // nothing pending: no call
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
