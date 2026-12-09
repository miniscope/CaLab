import { describe, expect, it } from 'vitest';
import {
  achievedSpeed,
  belowFloorNote,
  DONE_TEXT,
  fpsToPos,
  fpsToStep,
  floorWords,
  nudgeFps,
  parseSpeedSettings,
  posToFps,
  roundFps,
  snapFps,
  SPEED_DEFAULTS,
  speedStatusText,
  stepToFps,
  TRACK_STEPS,
} from '../lib/speed-track.ts';

describe('track mapping', () => {
  it('maps the ends and is logarithmic', () => {
    expect(fpsToPos(10)).toBe(0);
    expect(fpsToPos(500)).toBe(1);
    // The geometric middle of 10 and 500 is the middle of the track.
    expect(fpsToPos(Math.sqrt(10 * 500))).toBeCloseTo(0.5, 12);
  });

  it('clamps to the fixed scale', () => {
    expect(fpsToPos(1)).toBe(0);
    expect(fpsToPos(5000)).toBe(1);
    expect(posToFps(-1)).toBeCloseTo(10, 9);
    expect(posToFps(2)).toBeCloseTo(500, 9);
    expect(posToFps(Number.NaN)).toBeCloseTo(10, 9);
  });

  it('round-trips', () => {
    for (const f of [10, 20, 33, 60, 120, 240, 500])
      expect(posToFps(fpsToPos(f))).toBeCloseTo(f, 9);
    expect(fpsToStep(10)).toBe(0);
    expect(fpsToStep(500)).toBe(TRACK_STEPS);
  });
});

describe('snapping', () => {
  it('rounds to readable numbers', () => {
    expect(roundFps(47.4)).toBe(47);
    expect(roundFps(132)).toBe(130);
    expect(roundFps(333)).toBe(330);
    expect(roundFps(2)).toBe(10);
    expect(roundFps(900)).toBe(500);
  });

  it('pulls onto a mark within a hair of it, not beyond', () => {
    expect(snapFps(61)).toBe(60);
    expect(snapFps(29.5)).toBe(30);
    expect(snapFps(70)).toBe(70);
    expect(snapFps(41, [20, 30, 60, 41])).toBe(41);
  });

  it('takes the floor as a mark too', () => {
    expect(snapFps(37.5, [20, 30, 60, 38])).toBe(38);
  });

  it('steps convert to snapped speeds', () => {
    expect(stepToFps(0)).toBe(10);
    expect(stepToFps(TRACK_STEPS)).toBe(500);
    expect(stepToFps(fpsToStep(60))).toBe(60);
  });
});

describe('persisted settings', () => {
  it('falls back to the defaults on nothing or junk', () => {
    expect(parseSpeedSettings(null)).toEqual(SPEED_DEFAULTS);
    expect(parseSpeedSettings('not json')).toEqual(SPEED_DEFAULTS);
    expect(parseSpeedSettings('7')).toEqual(SPEED_DEFAULTS);
  });

  it('keeps valid fields and replaces invalid ones one by one', () => {
    expect(parseSpeedSettings(JSON.stringify({ mode: 'fixed', fixedFps: 80 }))).toEqual({
      ...SPEED_DEFAULTS,
      mode: 'fixed',
      fixedFps: 80,
    });
    expect(parseSpeedSettings(JSON.stringify({ mode: 'turbo', fixedFps: 9999 }))).toEqual(
      SPEED_DEFAULTS,
    );
    expect(parseSpeedSettings(JSON.stringify({ mode: 'curve', preset: 'step-down' }))).toEqual({
      ...SPEED_DEFAULTS,
      mode: 'curve',
      preset: 'step-down',
    });
    expect(parseSpeedSettings(JSON.stringify({ mode: 'curve', preset: 'nope' }))).toEqual({
      ...SPEED_DEFAULTS,
      mode: 'curve',
    });
    expect(parseSpeedSettings(JSON.stringify({ mode: 'fixed', fixedFps: 9999 }))).toEqual({
      ...SPEED_DEFAULTS,
      mode: 'fixed',
    });
  });

  it('defaults to Max', () => {
    expect(SPEED_DEFAULTS.mode).toBe('max');
  });
});

describe('status text', () => {
  const base = { running: true, target: 80, floor: 60 };

  it('has no line while running paced', () => {
    expect(speedStatusText(base)).toBe('');
  });

  it('has a line for Max and for a run that has not started', () => {
    expect(speedStatusText({ ...base, target: 0 })).toContain('Max');
    expect(speedStatusText({ ...base, running: false })).toContain('once it starts');
  });

  it('does not promise a run that already happened once Discover is done', () => {
    for (const target of [0, 60]) {
      const t = speedStatusText({ ...base, target, running: false, done: true });
      expect(t).toBe(DONE_TEXT);
      expect(t).not.toContain('once it starts');
    }
  });

  it('never calls below-Max settings experimental or warns about weak cells', () => {
    const all = [
      speedStatusText(base),
      speedStatusText({ ...base, running: false }),
      belowFloorNote(20, 60) ?? '',
    ].join(' ');
    expect(all).not.toMatch(/experimental|weak|warning/i);
  });
});

describe('below the floor', () => {
  it('notes only a target under the floor', () => {
    expect(belowFloorNote(40, 60)).toContain('No gain below 60');
    expect(belowFloorNote(60, 60)).toBeNull();
    expect(belowFloorNote(0, 60)).toBeNull();
    expect(belowFloorNote(40, null)).toBeNull();
  });
});

describe('floor words', () => {
  const est = (o: object) =>
    ({ limiting: 'look-back', confidence: 'paced', ...o }) as Parameters<
      typeof floorWords
    >[0]['estimate'];
  it('says about, and not measured, for the prior', () => {
    const w = floorWords({ fps: 20, published: null, prior: true, estimate: est({}) });
    expect(w.mark).toBe('about 20');
    expect(w.line).toBe('Slowest useful speed: about 20 fps');
    expect(w.detail).toContain('not measured yet');
  });
  it('names the limiting kind when measured', () => {
    const w = floorWords({ fps: 60, published: 60, prior: false, estimate: est({}) });
    expect(w.mark).toBe('floor 60');
    expect(w.line).toBe('Slowest useful speed: about 60 fps');
    expect(w.detail).toBe('Floor 60 fps: set by look-back (measured)');
  });
  it('is only "about" when measured at Max', () => {
    const w = floorWords({
      fps: 30,
      published: 30,
      prior: false,
      estimate: est({ confidence: 'unpaced', limiting: 'slow-worker' }),
    });
    expect(w.mark).toBe('about 30');
    expect(w.detail).toContain('slow worker');
    expect(w.detail).toContain('measured at Max');
  });
});

describe('keyboard steps', () => {
  it('moves one display unit', () => {
    expect(nudgeFps(47, 1)).toBe(48);
    expect(nudgeFps(47, -1)).toBe(46);
    expect(nudgeFps(99, 1)).toBe(100);
    expect(nudgeFps(100, 1)).toBe(105);
    expect(nudgeFps(250, 1)).toBe(260);
    expect(nudgeFps(100, -1)).toBe(99);
    expect(nudgeFps(103, -1)).toBe(100);
    expect(nudgeFps(250, -1)).toBe(245);
  });
  it('stops at the ends of the scale', () => {
    expect(nudgeFps(10, -1)).toBe(10);
    expect(nudgeFps(500, 1)).toBe(500);
  });
  it('jumps to the next mark with big', () => {
    expect(nudgeFps(47, 1, true)).toBe(60);
    expect(nudgeFps(47, -1, true)).toBe(30);
    expect(nudgeFps(60, 1, true, [20, 30, 60, 75])).toBe(75);
    expect(nudgeFps(300, 1, true)).toBe(500);
    expect(nudgeFps(12, -1, true)).toBe(10);
  });
});

describe('achieved speed', () => {
  it('shows the live top speed at Max and nothing while paced', () => {
    expect(achievedSpeed({ running: true, target: 0, maxFps: 140 })).toBe(140);
    expect(achievedSpeed({ running: true, target: 60, maxFps: 140 })).toBeNull();
  });

  it('is null at Max before the top speed is measured', () => {
    expect(achievedSpeed({ running: true, target: 0, maxFps: 0 })).toBeNull();
  });

  it('is null before Discover starts and after it has read its last frame', () => {
    expect(achievedSpeed({ running: false, target: 0, maxFps: 140 })).toBeNull();
  });
});
