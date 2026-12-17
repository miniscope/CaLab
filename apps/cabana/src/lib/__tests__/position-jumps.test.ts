import { describe, expect, it } from 'vitest';
import { applyChoices, clock, jumpFrames, jumpRows, savedChoice } from '../position-jumps.ts';
import type { QcEvent } from '../../workers/cabana-types.ts';

const jump = (first: number, last: number): QcEvent => ({
  kind: 'jump',
  start_s: first / 30,
  stop_s: last / 30,
  first_sample: first,
  last_sample: last,
  value: 90,
});

describe('position jumps', () => {
  it('replaces the rows between the good rows around a jump; a single step has none', () => {
    expect(jumpRows(jump(10, 13))).toEqual([11, 12]);
    expect(jumpRows(jump(10, 11))).toEqual([]);
    expect(jumpRows({ ...jump(10, 13), kind: 'lost' })).toEqual([]);
  });

  it('names rows by the camera frame numbers of the file', () => {
    const frames = Int32Array.from({ length: 20 }, (_, i) => 100 + i);
    expect(jumpFrames(jump(10, 13), frames)).toEqual([111, 112]);
    expect(jumpFrames(jump(10, 13), null)).toEqual([]);
  });

  it('reads a saved choice from the first frame', () => {
    expect(savedChoice([111, 112], new Set([111]), new Set())).toBe('leave_out');
    expect(savedChoice([111, 112], new Set(), new Set([111]))).toBe('keep');
    expect(savedChoice([111, 112], new Set(), new Set())).toBeUndefined();
  });

  it('applies choices and leaves other frames as they were', () => {
    const jumps = [[111, 112], [205], [300, 301]];
    const next = applyChoices(
      jumps,
      new Map([
        [0, 'leave_out'],
        [1, 'keep'],
        [2, undefined],
      ]),
      [50, 300, 301],
      [],
    );
    expect(next).toEqual({ excluded: [50, 111, 112], kept: [205] });
  });

  it('writes times as m:ss.s', () => {
    expect(clock(134.3)).toBe('2:14.3');
    expect(clock(5)).toBe('0:05.0');
  });
});
