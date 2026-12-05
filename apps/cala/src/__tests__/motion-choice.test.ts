import { describe, expect, it } from 'vitest';
import { CPU_MARGIN, MotionTrial, pickMotion } from '../lib/motion-choice.ts';

describe('pickMotion', () => {
  it('keeps the GPU unless the CPU is clearly faster', () => {
    expect(pickMotion([12.8, 12.9, 12.7], [10.3, 10.4, 10.2])).toBe('cpu');
    expect(pickMotion([4.8, 4.9], [9.2, 9.1])).toBe('gpu');
    expect(pickMotion([10], [10 * CPU_MARGIN + 0.01])).toBe('gpu');
    expect(pickMotion([10], [10 * CPU_MARGIN - 0.01])).toBe('cpu');
  });

  it('compares medians, so one slow batch does not decide', () => {
    expect(pickMotion([5, 5, 60], [7, 7, 7])).toBe('gpu');
    expect(pickMotion([9, 9, 9], [6, 6, 80])).toBe('cpu');
  });

  it('keeps the GPU without times on either side', () => {
    expect(pickMotion([], [1])).toBe('gpu');
    expect(pickMotion([1], [])).toBe('gpu');
  });
});

describe('MotionTrial', () => {
  it('runs untimed GPU batches, timed GPU batches, timed CPU batches, then ends', () => {
    const t = new MotionTrial({ skip: 2, batches: 3 });
    const turns = Array.from({ length: 9 }, () => t.next());
    expect(turns).toEqual([
      { on: 'gpu', timed: false },
      { on: 'gpu', timed: false },
      { on: 'gpu', timed: true },
      { on: 'gpu', timed: true },
      { on: 'gpu', timed: true },
      { on: 'cpu', timed: true },
      { on: 'cpu', timed: true },
      { on: 'cpu', timed: true },
      null,
    ]);
  });

  it('records finite times and picks from them', () => {
    const t = new MotionTrial({ skip: 0, batches: 2 });
    t.record('gpu', 12);
    t.record('gpu', Number.NaN);
    t.record('cpu', 8);
    expect(t.gpuMs).toEqual([12]);
    expect(t.pick()).toBe('cpu');
  });
});
