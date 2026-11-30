import { describe, expect, it } from 'vitest';
import { SideBusyMeter } from '../lib/side-busy.ts';

describe('SideBusyMeter', () => {
  it('gives each worker its share of the interval between readings', () => {
    const m = new SideBusyMeter();
    m.start(0);
    m.push('compress', { ms: [0, 0], open: [false, false] }, 0);
    m.push('compress', { ms: [500, 1000], open: [false, false] }, 1000);
    expect(m.take(1000)).toEqual({ compress: [0.5, 1], review: [] });
    m.push('compress', { ms: [500, 1250], open: [false, false] }, 1900);
    expect(m.take(2000)).toEqual({ compress: [0, 0.25], review: [] });
  });

  it('counts an open span as busy until the next snapshot, never going backwards', () => {
    const m = new SideBusyMeter();
    m.start(0);
    // A review starts at 0 and runs: its worker is busy the whole of each reading.
    m.push('review', { ms: [0], open: [true] }, 0);
    expect(m.take(1000)?.review).toEqual([1]);
    expect(m.take(2000)?.review).toEqual([1]);
    // It ended at 1.5 s: the 2 s already shown are not taken back, the next intervals pay them.
    m.push('review', { ms: [1500], open: [false] }, 2100);
    expect(m.take(3000)?.review).toEqual([0]);
    m.push('review', { ms: [1500], open: [true] }, 3000);
    expect(m.take(4000)?.review).toEqual([0.5]);
    expect(m.take(5000)?.review).toEqual([1]);
  });

  it('starts a worker seen for the first time at its current total', () => {
    const m = new SideBusyMeter();
    m.start(0);
    m.push('compress', { ms: [9000], open: [false] }, 900);
    expect(m.take(1000)?.compress).toEqual([0]);
    // A helper joins (the pool widens after Discover's last frame).
    m.push('compress', { ms: [9800, 4000], open: [false, false] }, 1900);
    expect(m.take(2000)?.compress).toEqual([0.8, 0]);
    m.push('compress', { ms: [9800, 4600], open: [false, false] }, 2900);
    expect(m.take(3000)?.compress).toEqual([0, 0.6]);
  });

  it('takes a snapshot that went backwards as a new run of that worker', () => {
    const m = new SideBusyMeter();
    m.start(0);
    m.push('compress', { ms: [800], open: [false] }, 900);
    m.take(1000);
    m.push('compress', { ms: [100], open: [false] }, 1500);
    expect(m.take(2000)?.compress).toEqual([0]);
    m.push('compress', { ms: [400], open: [false] }, 2900);
    expect(m.take(3000)?.compress).toEqual([0.3]);
  });

  it('gives null before the interval is opened, and forgets everything on reset', () => {
    const m = new SideBusyMeter();
    m.push('review', { ms: [0], open: [true] }, 0);
    expect(m.take(1000)).toBeNull();
    expect(m.take(2000)?.review).toEqual([1]);
    m.reset();
    expect(m.take(3000)).toBeNull();
    expect(m.take(4000)).toEqual({ compress: [], review: [] });
  });
});
