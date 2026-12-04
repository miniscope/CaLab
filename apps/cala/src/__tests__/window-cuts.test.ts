import { describe, expect, it } from 'vitest';
import { cutEnd, windowCuts, type WindowCut } from '../lib/window-cuts.ts';

const C = (start: number, frames: number): WindowCut => ({ start, frames });

/** A single recording's windows without session cuts: `window` frames from 0, a one-frame tail dropped. */
function fixedWindows(frameCount: number, window: number): WindowCut[] {
  const out: WindowCut[] = [];
  for (let s = 0; s < frameCount; s += window) {
    const frames = Math.min(window, frameCount - s);
    if (frames >= 2) out.push(C(s, frames));
  }
  return out;
}

/** Every frame once, in order, no window of one frame or above `window`, and every session start a window start. */
function expectWellCut(cuts: WindowCut[], starts: number[], frameCount: number, window: number) {
  let at = 0;
  for (const c of cuts) {
    expect(c.start).toBe(at);
    expect(c.frames).toBeGreaterThanOrEqual(2);
    expect(c.frames).toBeLessThanOrEqual(window);
    at += c.frames;
  }
  expect(at).toBe(frameCount);
  const windowStarts = new Set(cuts.map((c) => c.start));
  for (const s of starts) expect(windowStarts.has(s)).toBe(true);
}

describe('windowCuts', () => {
  it('a remainder of 0: whole windows only', () => {
    expect(windowCuts([], 1800, 600)).toEqual([C(0, 600), C(600, 600), C(1200, 600)]);
  });

  it('a remainder of 1: the last two windows are window - 1 and 2 frames', () => {
    expect(windowCuts([], 1801, 600)).toEqual([C(0, 600), C(600, 600), C(1200, 599), C(1799, 2)]);
    expect(windowCuts([], 601, 600)).toEqual([C(0, 599), C(599, 2)]);
  });

  it('a remainder of 2: a last window of 2 frames', () => {
    expect(windowCuts([], 1802, 600)).toEqual([C(0, 600), C(600, 600), C(1200, 600), C(1800, 2)]);
  });

  it('a session shorter than one window is one window', () => {
    expect(windowCuts([], 450, 600)).toEqual([C(0, 450)]);
    expect(windowCuts([450], 1050, 600)).toEqual([C(0, 450), C(450, 600)]);
  });

  it('a session of 2 frames is one window; a session of 1 frame cannot be cut', () => {
    expect(windowCuts([], 2, 600)).toEqual([C(0, 2)]);
    expect(windowCuts([600], 602, 600)).toEqual([C(0, 600), C(600, 2)]);
    expect(windowCuts([], 1, 600)).toBeNull();
    expect(windowCuts([600], 601, 600)).toBeNull();
    expect(windowCuts([300, 301], 900, 600)).toBeNull();
  });

  it('several sessions: each starts a window and keeps its own remainder rule', () => {
    // Sessions of 1,201, 1,250 and 601 frames.
    const starts = [1201, 2451];
    const cuts = windowCuts(starts, 3052, 600)!;
    expect(cuts).toEqual([
      C(0, 600),
      C(600, 599),
      C(1199, 2),
      C(1201, 600),
      C(1801, 600),
      C(2401, 50),
      C(2451, 599),
      C(3050, 2),
    ]);
    expectWellCut(cuts, starts, 3052, 600);
    // Session lengths as in a real Joint run of four (no one-frame tail).
    const lengths = [17878, 17879, 17875, 17876];
    const st = lengths.slice(0, -1).map((_, i) => lengths.slice(0, i + 1).reduce((a, b) => a + b));
    const total = lengths.reduce((a, b) => a + b);
    const joint = windowCuts(st, total, 600)!;
    expect(joint.length).toBe(120);
    expectWellCut(joint, st, total, 600);
  });

  it('ignores session starts outside the recording, repeated ones and their order', () => {
    expect(windowCuts([0, 900, 900, 5000, -3], 1500, 600)).toEqual(windowCuts([900], 1500, 600));
    expect(windowCuts([1200, 600], 1800, 600)).toEqual(windowCuts([600, 1200], 1800, 600));
  });

  it("a single recording's windows are the fixed windows unless its remainder is 1", () => {
    for (const window of [3, 7, 50, 600]) {
      for (let n = 2; n <= 3 * window + 3; n++) {
        const cuts = windowCuts([], n, window)!;
        expectWellCut(cuts, [], n, window);
        if (n % window === 1) {
          expect(cuts).not.toEqual(fixedWindows(n, window));
          // The fixed windows drop the last frame; the cuts move one frame into a 2-frame window.
          expect(cuts.slice(0, -2)).toEqual(fixedWindows(n, window).slice(0, -1));
        } else expect(cuts).toEqual(fixedWindows(n, window));
      }
    }
  });

  it('random sessions are always cut well, or refused only for a one-frame session', () => {
    let seed = 7;
    const rand = (k: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % k;
    };
    for (let t = 0; t < 300; t++) {
      const window = 3 + rand(40);
      const lengths = Array.from({ length: 1 + rand(5) }, () => 1 + rand(3 * window));
      const starts = lengths
        .slice(0, -1)
        .map((_, i) => lengths.slice(0, i + 1).reduce((a, b) => a + b));
      const total = lengths.reduce((a, b) => a + b);
      const cuts = windowCuts(starts, total, window);
      if (lengths.includes(1)) expect(cuts).toBeNull();
      else expectWellCut(cuts!, starts, total, window);
    }
  });

  it('window 2: a session of odd length cannot be cut', () => {
    expect(windowCuts([], 4, 2)).toEqual([C(0, 2), C(2, 2)]);
    expect(windowCuts([], 5, 2)).toBeNull();
  });

  it('a stream whose end is not known has no cuts; a window below 2 throws', () => {
    expect(windowCuts([], Infinity, 600)).toBeNull();
    expect(() => windowCuts([], 100, 1)).toThrow(RangeError);
  });
});

describe('cutEnd', () => {
  it('gives the end of the window holding a frame', () => {
    const cuts = windowCuts([1201], 1802, 600)!;
    expect(cutEnd(cuts, 0)).toBe(600);
    expect(cutEnd(cuts, 1198)).toBe(1199);
    expect(cutEnd(cuts, 1200)).toBe(1201);
    // The second session (601 frames): windows of 599 and 2.
    expect(cutEnd(cuts, 1201)).toBe(1800);
    expect(cutEnd(cuts, 1800)).toBe(1802);
    expect(cutEnd(cuts, 1801)).toBe(1802);
    expect(cutEnd(cuts, 1802)).toBeNull();
    expect(cutEnd(cuts, -1)).toBeNull();
  });
});
