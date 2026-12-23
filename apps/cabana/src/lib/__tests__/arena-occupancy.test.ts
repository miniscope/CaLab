import { describe, expect, it } from 'vitest';
import { binRect, framesPerBin } from '../arena-occupancy.ts';

describe('time in bin', () => {
  it('counts frames per bin and leaves out frames outside the arena', () => {
    expect([...framesPerBin(Int32Array.from([0, 1, 1, -1, 3, 1]), 4)]).toEqual([1, 3, 0, 1]);
  });

  it('places bin b = iy * binsX + ix over the extent', () => {
    expect(binRect(5, 4, 3, [0, 40, 0, 30])).toEqual({ x0: 10, y0: 10, w: 10, h: 10 });
  });
});
