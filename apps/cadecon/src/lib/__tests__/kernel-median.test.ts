import { describe, expect, it } from 'vitest';
import { tauToShape } from '@calab/compute';
import { frameNoiseStat, medianKernel3, type Kernel } from '../kernel-median.ts';

const k = (tauRise: number, tauDecay: number): Kernel => ({ tauRise, tauDecay });

describe('medianKernel3', () => {
  it('returns the agreeing pair when one route is far off', () => {
    // Two routes agree, the third has run to the 5 s ceiling.
    const med = medianKernel3([k(0.31, 0.44), k(0.32, 4.36), k(0.3, 0.45)]);
    expect(med).not.toBeNull();
    const s = tauToShape(med!.kernel.tauRise, med!.kernel.tauDecay)!;
    const a = tauToShape(0.31, 0.44)!;
    expect(Math.abs(Math.log(s.fwhm / a.fwhm))).toBeLessThan(0.1);
  });

  it('returns a route unchanged when the median falls on it', () => {
    const routes: [Kernel, Kernel, Kernel] = [k(0.044, 0.931), k(0.04, 0.04), k(0.033, 1.363)];
    const med = medianKernel3(routes)!;
    expect(med.vertex).toBe(0);
    expect(med.kernel).toEqual(routes[0]);
  });

  it('lies between three routes that all disagree, and does not depend on their order', () => {
    const a = medianKernel3([k(0.05, 0.4), k(0.1, 0.8), k(0.2, 1.6)])!;
    const b = medianKernel3([k(0.2, 1.6), k(0.05, 0.4), k(0.1, 0.8)])!;
    expect(a.kernel.tauRise).toBeCloseTo(b.kernel.tauRise, 6);
    expect(a.kernel.tauDecay).toBeCloseTo(b.kernel.tauDecay, 6);
    const w = tauToShape(a.kernel.tauRise, a.kernel.tauDecay)!.fwhm;
    expect(w).toBeGreaterThan(tauToShape(0.05, 0.4)!.fwhm);
    expect(w).toBeLessThan(tauToShape(0.2, 1.6)!.fwhm);
  });

  it('reads a collapsed kernel (rise = decay) without failing', () => {
    expect(medianKernel3([k(0.04, 0.04), k(0.1, 0.6), k(0.1, 0.7)])).not.toBeNull();
  });
});

describe('frameNoiseStat', () => {
  // Deterministic pseudo-random noise.
  const noise = (n: number, seed: number) => {
    let x = seed;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      x = (x * 1664525 + 1013904223) % 4294967296;
      const u1 = (x + 1) / 4294967297;
      x = (x * 1664525 + 1013904223) % 4294967296;
      const u2 = (x + 1) / 4294967297;
      out[i] = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    }
    return out;
  };

  it('is near -2/3 for independent frame noise', () => {
    const v = frameNoiseStat([noise(20000, 1), noise(20000, 2), noise(20000, 3)])!;
    expect(v).toBeGreaterThan(-0.7);
    expect(v).toBeLessThan(-0.63);
  });

  it('turns positive when neighbouring frames share noise', () => {
    // Binomial smoothing over five frames, as resampling or interpolation leaves behind.
    const smooth = (y: Float32Array) => {
      const out = new Float32Array(y.length - 4);
      for (let i = 0; i < out.length; i++) {
        out[i] = y[i] + 4 * y[i + 1] + 6 * y[i + 2] + 4 * y[i + 3] + y[i + 4];
      }
      return out;
    };
    const v = frameNoiseStat([
      smooth(noise(20000, 4)),
      smooth(noise(20000, 5)),
      smooth(noise(20000, 6)),
    ])!;
    expect(v).toBeGreaterThan(0.2);
  });

  it('skips cells with non-finite samples and returns null when none can be read', () => {
    const bad = new Float32Array(100).fill(NaN);
    expect(frameNoiseStat([bad])).toBeNull();
    expect(frameNoiseStat([bad, noise(5000, 7)])).not.toBeNull();
  });
});
