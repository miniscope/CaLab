import { describe, expect, it } from 'vitest';
import { sessionKernelCheck, SESSION_FLAG_Z } from '../session-check.ts';

/** One iteration's subset fits: tau decay per subset (rise = decay / 10). */
function iteration(decays: number[], untrusted: number[] = []) {
  return {
    subsets: decays.map((d, subsetIdx) => ({
      subsetIdx,
      trustworthy: !untrusted.includes(subsetIdx),
      tauRise: d / 10,
      tauDecay: d,
    })),
  };
}

describe('sessionKernelCheck', () => {
  // Three sessions of 4 subsets each; session 2 reads a much shorter decay.
  const rects = Array.from({ length: 12 }, (_, i) => ({ session: Math.floor(i / 4) }));
  const decays = [0.58, 0.6, 0.57, 0.59, 0.6, 0.58, 0.61, 0.59, 0.4, 0.41, 0.39, 0.42];

  it('flags a session whose subsets read another kernel than the others', () => {
    const c = sessionKernelCheck([iteration(decays)], rects, 3, 3);
    expect(c.sessions.map((s) => s.subsets)).toEqual([4, 4, 4]);
    expect(c.sessions[2].tau_decay).toBeCloseTo(0.405, 9);
    expect(c.sessions[2].z_tau_decay!).toBeLessThan(-SESSION_FLAG_Z);
    expect(c.sessions.map((s) => s.flagged)).toEqual([false, false, true]);
    expect(c.sessions[0].flag_z).toBe(SESSION_FLAG_Z);
    expect(c.spread.subsets).toBe(12);
    expect(c.spread.tau_decay_se).toBeGreaterThan(0);
  });

  it('computes z as the median difference over its standard error', () => {
    const c = sessionKernelCheck([iteration(decays)], rects, 3, 1);
    const others = decays.slice(0, 8);
    const sorted = [...others].sort((a, b) => a - b);
    const m = (sorted[3] + sorted[4]) / 2;
    const dev = others.map((x) => Math.abs(x - m)).sort((a, b) => a - b);
    const spread = 1.4826 * ((dev[3] + dev[4]) / 2);
    const se = 1.25 * spread * Math.sqrt(1 / 4 + 1 / 8);
    expect(c.sessions[2].z_tau_decay!).toBeCloseTo((0.405 - m) / se, 9);
  });

  it('uses the trailing window and only trustworthy fits, per subset median over iterations', () => {
    const early = iteration(decays.map(() => 5));
    const h = [early, iteration(decays, [8, 9]), iteration(decays, [8, 9])];
    const c = sessionKernelCheck(h, rects, 3, 2);
    expect(c.sessions[2].subsets).toBe(2);
    expect(c.sessions[0].tau_decay).toBeCloseTo(0.585, 9);
  });

  it('reports no z for one session or for others that do not spread', () => {
    const one = sessionKernelCheck(
      [iteration(decays)],
      rects.map(() => ({ session: 0 })),
      1,
      1,
    );
    expect(one.sessions[0].z_tau_decay).toBeNull();
    expect(one.sessions[0].flagged).toBe(false);
    const flat = sessionKernelCheck([iteration(decays.map(() => 0.5))], rects, 3, 1);
    expect(flat.sessions.every((s) => s.z_tau_decay === null && !s.flagged)).toBe(true);
  });

  it('skips iterations without subset fits (the seed snapshot)', () => {
    const c = sessionKernelCheck([iteration(decays), { subsets: [] }], rects, 3, 1);
    expect(c.sessions[2].flagged).toBe(true);
  });
});
