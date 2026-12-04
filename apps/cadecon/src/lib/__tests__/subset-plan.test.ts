import { describe, expect, it } from 'vitest';
import { planSubsets, MIN_SUBSETS_PER_SESSION, type SubsetPlanInput } from '../subset-store.ts';

const base: Omit<SubsetPlanInput, 'sessions' | 'cells'> = {
  numSubsets: 4,
  subsetsPerSession: 8,
  coverage: 0.25,
  aspect: 1,
  seed: 42,
};

describe('planSubsets with one session', () => {
  // Rectangles [tStart, tEnd, cellStart, cellEnd] the tiling gave before sessions existed, for
  // (K, T, N, coverage, aspect, seed): one session must tile exactly as it did.
  const golden: [number[], number[][]][] = [
    [
      [4, 600, 4, 0.25, 1, 42],
      [
        [300, 450, 2, 3],
        [150, 300, 3, 4],
        [450, 600, 0, 1],
        [150, 300, 2, 3],
      ],
    ],
    [
      [8, 17878, 395, 0.25, 1, 42],
      [
        [3967, 7127, 325, 394],
        [10789, 13949, 9, 78],
        [3769, 6929, 237, 306],
        [14309, 17469, 84, 153],
        [7495, 10655, 246, 315],
        [283, 3443, 83, 152],
        [3818, 6978, 165, 234],
        [295, 3455, 323, 392],
      ],
    ],
  ];

  it.each(golden)(
    'matches the one-matrix tiling for %j',
    ([K, T, N, coverage, aspect, seed], want) => {
      const plan = planSubsets({
        ...base,
        numSubsets: K,
        coverage,
        aspect,
        seed,
        cells: N,
        sessions: [{ start: 0, frames: T }],
      });
      expect(plan.rects.map((r) => [r.tStart, r.tEnd, r.cellStart, r.cellEnd])).toEqual(want);
      expect(plan.rects.every((r, i) => r.idx === i && r.session === 0)).toBe(true);
      expect(plan.perSession).toEqual([K]);
    },
  );

  it('keeps K below the per-session minimum: the minimum applies to several sessions only', () => {
    const plan = planSubsets({
      ...base,
      numSubsets: 1,
      cells: 10,
      sessions: [{ start: 0, frames: 100 }],
    });
    expect(plan.rects).toHaveLength(1);
  });
});

describe('planSubsets with several sessions', () => {
  const sessions = [
    { start: 0, frames: 17878 },
    { start: 17878, frames: 17879 },
    { start: 35757, frames: 17875 },
    { start: 53632, frames: 17876 },
  ];

  it('never crosses a session boundary, and gives every subset one size', () => {
    for (const seed of [42, 1, 2, 7]) {
      const plan = planSubsets({
        ...base,
        coverage: 0.5,
        aspect: 7.5,
        seed,
        cells: 395,
        sessions,
      });
      for (const r of plan.rects) {
        const s = sessions[r.session];
        expect(r.tStart).toBeGreaterThanOrEqual(s.start);
        expect(r.tEnd).toBeLessThanOrEqual(s.start + s.frames);
        expect(r.tEnd - r.tStart).toBe(plan.tSub);
        expect(r.cellEnd - r.cellStart).toBe(plan.nSub);
      }
      expect(plan.rects.every((r, i) => r.idx === i)).toBe(true);
    }
  });

  it('sizes subsets from the mean session length: 8 per session, coverage 0.5, aspect 7.5', () => {
    const plan = planSubsets({ ...base, coverage: 0.5, aspect: 7.5, cells: 395, sessions });
    const meanT = (17878 + 17879 + 17875 + 17876) / 4;
    const scale = Math.sqrt(0.5 / 8);
    expect(plan.tSub).toBe(Math.floor(meanT * scale * Math.sqrt(7.5)));
    expect(plan.nSub).toBe(Math.floor((395 * scale) / Math.sqrt(7.5)));
    expect(plan.perSession).toEqual([8, 8, 8, 8]);
    expect(plan.rects).toHaveLength(32);
  });

  it('gives each session round(K * T_s / mean T) subsets, at least the minimum', () => {
    const uneven = [
      { start: 0, frames: 1000 },
      { start: 1000, frames: 2000 },
      { start: 3000, frames: 200 },
    ];
    // mean T = 1066.7: 8 * 1000 / mean = 7.49 -> 7; 8 * 2000 / mean = 15; 8 * 200 / mean = 1.5
    // -> 2, raised to the minimum.
    const plan = planSubsets({ ...base, cells: 40, sessions: uneven });
    expect(plan.perSession).toEqual([7, 15, MIN_SUBSETS_PER_SESSION]);
    expect(plan.rects.filter((r) => r.session === 2)).toHaveLength(MIN_SUBSETS_PER_SESSION);
    // No subset is longer than the shortest session.
    expect(plan.tSub).toBeLessThanOrEqual(200);
  });

  it('depends only on the settings and the sessions', () => {
    const a = planSubsets({ ...base, cells: 50, sessions });
    const b = planSubsets({ ...base, cells: 50, sessions });
    expect(a).toEqual(b);
  });
});
