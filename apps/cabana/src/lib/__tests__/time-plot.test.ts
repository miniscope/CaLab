import { describe, expect, it } from 'vitest';
import { AXIS_H, GUTTER, PAD_R, splitLanes, ticks } from '../time-plot.ts';
import { sessionWindow, setLenS, setStart } from '../viz-window.ts';

describe('splitLanes', () => {
  it('stacks lanes inside the height and ends above the axis', () => {
    const { lanes, axis } = splitLanes(400, [{ weight: 3 }, { weight: 2 }, { px: 14 }]);
    expect(lanes[2][1] - lanes[2][0]).toBe(14);
    for (let i = 1; i < lanes.length; i++) expect(lanes[i][0]).toBeGreaterThan(lanes[i - 1][1]);
    expect(axis + AXIS_H).toBeLessThanOrEqual(400);
  });

  it('shares the free height by weight', () => {
    const { lanes } = splitLanes(500, [{ weight: 3 }, { weight: 1 }]);
    const [a, b] = lanes.map(([y0, y1]) => y1 - y0);
    expect(a / b).toBeCloseTo(3, 5);
  });

  it('keeps each weighted lane at least 12 px when the box is tiny', () => {
    const { lanes } = splitLanes(60, [{ weight: 1 }, { weight: 1 }]);
    for (const [y0, y1] of lanes) expect(y1 - y0).toBe(12);
  });
});

describe('shared plot layout', () => {
  it('uses one gutter and padding for both plots', () => {
    expect(GUTTER + PAD_R).toBe(128);
  });

  it('ticks at a round step inside the range', () => {
    expect(ticks(0, 60, 6)).toEqual([0, 10, 20, 30, 40, 50, 60]);
  });

  it('gives both plots the same window (one shared state)', () => {
    setLenS(30);
    setStart(10);
    const first = sessionWindow(0, 100);
    const second = sessionWindow(0, 100);
    expect(first).toEqual(second);
    expect(first.t1 - first.t0).toBe(30);
    setLenS(60);
    setStart(0);
  });
});
