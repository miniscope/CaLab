import { describe, expect, it } from 'vitest';
import {
  COST_BIN_CELLS,
  curveCost,
  curveTopCells,
  discoverSecondsLeft,
  formatRough,
  holdRough,
  learnCostCurve,
  roundRough,
  type EtaSample,
} from '../lib/discover-eta.ts';
import { ETA_RUN_A, ETA_RUN_B, fixtureSamples } from './eta-fixtures.ts';

/** `count` readings of 120 frames each, with the cell count and speed a function of the reading. */
function readings(
  count: number,
  of: (i: number) => { cells: number; fps: number; target?: number },
): EtaSample[] {
  return Array.from({ length: count }, (_, i) => {
    const r = of(i);
    return { frame: (i + 1) * 120, cells: r.cells, fps: r.fps, target: r.target ?? 0 };
  });
}

describe('discoverSecondsLeft on real runs', () => {
  const ratio = (run: typeof ETA_RUN_A, percent: number, prior: typeof ETA_RUN_A | null) => {
    const sec = discoverSecondsLeft({
      samples: fixtureSamples(run, percent),
      total: run.frames,
      prior: prior ? learnCostCurve(fixtureSamples(prior, 100)) : null,
    });
    expect(sec).not.toBeNull();
    return sec! / run.at[percent].left;
  };

  it('frames left over the current speed is far too short early in a run', () => {
    for (const run of [ETA_RUN_A, ETA_RUN_B]) {
      expect(run.at[10].naive / run.at[10].left).toBeLessThan(0.6);
      expect(run.at[25].naive / run.at[25].left).toBeLessThan(0.7);
    }
  });

  it("from the run's own readings it is closer early on and within 20 % from a quarter in", () => {
    for (const run of [ETA_RUN_A, ETA_RUN_B]) {
      for (const p of [10, 25]) {
        const own = ratio(run, p, null);
        expect(own).toBeGreaterThan(run.at[p].naive / run.at[p].left + 0.1);
        expect(own).toBeLessThan(1.2);
      }
      for (const p of [25, 50, 75]) expect(Math.abs(ratio(run, p, null) - 1)).toBeLessThan(0.2);
    }
  });

  it('with the curve of another run it is within 15 % from a tenth in', () => {
    for (const [run, other] of [
      [ETA_RUN_A, ETA_RUN_B],
      [ETA_RUN_B, ETA_RUN_A],
    ])
      for (const p of [10, 25, 50, 75])
        expect(Math.abs(ratio(run, p, other) - 1)).toBeLessThan(0.15);
  });
});

describe('discoverSecondsLeft', () => {
  it('has no estimate before enough of the run, or for a run with no end', () => {
    const flat = readings(30, () => ({ cells: 100, fps: 100 }));
    expect(discoverSecondsLeft({ samples: flat.slice(0, 19), total: 72000 })).toBeNull();
    expect(discoverSecondsLeft({ samples: flat, total: Infinity })).toBeNull();
    const short = flat.map((s) => ({ ...s, frame: s.frame / 10 }));
    expect(discoverSecondsLeft({ samples: short, total: 72000 })).toBeNull();
    expect(discoverSecondsLeft({ samples: flat, total: 3600 })).toBe(0);
  });

  it('is frames left over the speed when neither the speed nor the cell count moves', () => {
    const flat = readings(30, () => ({ cells: 100, fps: 100 }));
    expect(discoverSecondsLeft({ samples: flat, total: 13600 })).toBeCloseTo(100, 6);
  });

  it('is longer than that when frames cost more as cells are still being found', () => {
    const slowing = readings(60, (i) => ({
      cells: 100 + 5 * i,
      fps: 1000 / (5 + 0.01 * (100 + 5 * i)),
    }));
    const sec = discoverSecondsLeft({ samples: slowing, total: 72000 })!;
    const naive = (72000 - 7200) / slowing[59].fps;
    expect(sec).toBeGreaterThan(1.05 * naive);
  });

  it('a paced run finishes at the slower of its target and what it can achieve', () => {
    // Held by the target the whole run: the cost is not known, the target sets the time.
    const held = readings(30, () => ({ cells: 100, fps: 50, target: 50 }));
    expect(discoverSecondsLeft({ samples: held, total: 13600 })).toBeCloseTo(200, 6);
    // Measured at Max, then paced below it: the target sets the time.
    const paced = readings(30, (i) => ({
      cells: 100,
      fps: i < 20 ? 200 : 50,
      target: i < 20 ? 0 : 50,
    }));
    expect(discoverSecondsLeft({ samples: paced, total: 13600 })).toBeCloseTo(200, 6);
    // A target above what the run achieves does not shorten it.
    const slow = readings(30, () => ({ cells: 100, fps: 40, target: 100 }));
    expect(discoverSecondsLeft({ samples: slow, total: 13600 })).toBeCloseTo(250, 6);
    // Held by the target, but the prior says a frame takes 25 ms at these cells, longer than the target's 20.
    const prior = { binCells: 100, ms: [10, 40] };
    expect(discoverSecondsLeft({ samples: held, total: 13600, prior })).toBeCloseTo(250, 6);
  });
});

describe('cost curves', () => {
  it('bins the cost of the readings the target did not hold, by cell count', () => {
    const s = readings(40, (i) => ({ cells: i < 20 ? 10 : 30, fps: i < 20 ? 200 : 100 }));
    s.push({ frame: 5000, cells: 60, fps: 30, target: 30 });
    const curve = learnCostCurve(s)!;
    expect(curve.binCells).toBe(COST_BIN_CELLS);
    expect(curve.ms).toEqual([5, 10]);
    expect(curveTopCells(curve)).toBe(50);
    expect(learnCostCurve(s.slice(0, 10))).toBeNull();
    expect(learnCostCurve(readings(40, () => ({ cells: 10, fps: 100 })))).toBeNull();
  });

  it('is linear between bins, flat below the first and never falls above the last', () => {
    const cost = curveCost({ binCells: 100, ms: [4, null, 8, 6] })!;
    expect(cost(0)).toBe(4);
    expect(cost(50)).toBe(4);
    expect(cost(150)).toBeCloseTo(6, 10);
    expect(cost(250)).toBeCloseTo(8, 10);
    expect(cost(350)).toBeCloseTo(6, 10);
    expect(cost(1000)).toBeCloseTo(6, 10);
    const rising = curveCost({ binCells: 100, ms: [4, 6, 8] })!;
    expect(rising(350)).toBeCloseTo(10, 10);
    expect(curveCost({ binCells: 100, ms: [4] })).toBeNull();
  });
});

describe('the rounded time left', () => {
  it('rounds to what the words can say', () => {
    expect(formatRough(20)).toBe('under a minute');
    expect(formatRough(59)).toBe('under a minute');
    expect(formatRough(70)).toBe('about 1 min');
    expect(formatRough(7.4 * 60)).toBe('about 7 min');
    expect(formatRough(9.7 * 60)).toBe('about 10 min');
    expect(formatRough(14 * 60)).toBe('about 15 min');
    expect(formatRough(51 * 60)).toBe('about 50 min');
    expect(formatRough(56 * 60)).toBe('about 1 h');
    expect(formatRough(85 * 60)).toBe('about 1½ h');
    expect(formatRough(3 * 3600 + 100)).toBe('about 3 h');
    expect(formatRough(11.4 * 3600)).toBe('about 11 h');
    expect(formatRough(-5)).toBe('under a minute');
  });

  it('rounding a rounded value changes nothing', () => {
    for (const sec of [0, 59, 61, 569, 571, 3140, 3160, 35000, 35200, 80000])
      expect(roundRough(roundRough(sec))).toBe(roundRough(sec));
  });

  it('holds the shown value while the estimate hovers at an edge', () => {
    // The edge between 10 and 15 min is 12.5 min.
    expect(holdRough(null, 12.6 * 60)).toBe(15 * 60);
    expect(holdRough(15 * 60, 12.4 * 60)).toBe(15 * 60);
    expect(holdRough(10 * 60, 12.6 * 60)).toBe(10 * 60);
    expect(holdRough(15 * 60, 11.5 * 60)).toBe(10 * 60);
    expect(holdRough(10 * 60, 13.5 * 60)).toBe(15 * 60);
    expect(holdRough(60, 58)).toBe(60);
    expect(holdRough(60, 40)).toBe(0);
  });
});
