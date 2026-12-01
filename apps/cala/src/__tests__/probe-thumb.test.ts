import { describe, expect, it } from 'vitest';
import { PROBE_THUMB_MAX_SIDE, probeThumb } from '../lib/probe-thumb.ts';

describe('probe thumbnail', () => {
  it('keeps a small 8-bit frame as is, rows in stored order', () => {
    const px = new Uint8Array([0, 10, 20, 30, 40, 50]);
    const t = probeThumb(px, 3, 2, 8);
    expect(t).toMatchObject({ width: 3, height: 2, factor: 1 });
    expect(Array.from(t.gray)).toEqual([0, 10, 20, 30, 40, 50]);
  });

  it('picks the smallest factor that fits the longest side and drops remainders', () => {
    const w = PROBE_THUMB_MAX_SIDE * 2 + 1; // needs factor 3
    const h = 100;
    const t = probeThumb(new Uint8Array(w * h), w, h, 8);
    expect(t.factor).toBe(3);
    expect(t.width).toBe(Math.floor(w / 3));
    expect(t.height).toBe(Math.floor(h / 3));
    expect(t.gray.length).toBe(t.width * t.height);
    expect(probeThumb(new Uint8Array(640 * 480), 640, 480, 8)).toMatchObject({
      factor: 2,
      width: 320,
      height: 240,
    });
  });

  it('averages each factor x factor block', () => {
    // 640x2 needs factor 2: one thumbnail row of 2x2 blocks.
    const w = 640;
    const px = new Uint8Array(w * 2);
    px.set([0, 4, 200, 200], 0);
    px.set([8, 13, 200, 200], w);
    const t = probeThumb(px, w, 2, 8);
    expect(t).toMatchObject({ factor: 2, width: 320, height: 1 });
    expect(t.gray[0]).toBe(Math.round((0 + 4 + 8 + 13) / 4));
    expect(t.gray[1]).toBe(200);
    expect(t.gray[2]).toBe(0);
  });

  it('scales 16-bit samples over the full range', () => {
    const px = new Uint16Array([0, 65535, 32768, 257]);
    const t = probeThumb(px, 4, 1, 16);
    expect(Array.from(t.gray)).toEqual([0, 255, 128, 1]);
  });

  it('rejects a bad frame size or a short buffer', () => {
    expect(() => probeThumb(new Uint8Array(4), 0, 4, 8)).toThrow(RangeError);
    expect(() => probeThumb(new Uint8Array(3), 2, 2, 8)).toThrow(RangeError);
  });
});
