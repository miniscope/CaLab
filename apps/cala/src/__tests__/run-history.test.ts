import { createRoot } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { MOTION_FLAGGED, MOTION_HELD } from '../lib/motion-flags.ts';
import { createRunHistory } from '../lib/run-history.ts';

/** The run history's stream times follow the run's rate in force once its params resolve. */
describe('run history frame rate', () => {
  const lastT = (h: ReturnType<typeof createRunHistory>) =>
    (JSON.parse(h.events().toJSON()) as { t: number }[]).at(-1)!.t;

  it('a recording with no rate gets one from the override', () =>
    createRoot((dispose) => {
      const h = createRunHistory(() => 0);
      h.reset({ fps: 0, live: false, frameCount: 100, workers: 1 });
      expect(h.runEnd()).toBeNull();
      h.setFps(25);
      expect(h.fps()).toBe(25);
      expect(h.runEnd()).toBe(4);
      h.log({ frame: 50, kind: 'warning', detail: 'x' });
      expect(lastT(h)).toBe(2);
      dispose();
    }));

  it('an override replaces the detected rate', () =>
    createRoot((dispose) => {
      const h = createRunHistory(() => 0);
      h.reset({ fps: 20, live: false, frameCount: 600, workers: 1 });
      expect(h.runEnd()).toBe(30);
      h.setFps(30);
      expect(h.runEnd()).toBe(20);
      h.setFps(0);
      expect(h.fps()).toBe(30);
      dispose();
    }));
});

/** Held frames (no reliable motion signal) are their own series, apart from flagged ones. */
describe('run history motion flags', () => {
  const batch = (flags: number[]) => {
    const n = flags.length;
    const z = new Float32Array(n);
    return {
      start: 0,
      count: n,
      dy: z,
      dx: z,
      quality: z,
      flags,
      flickerOffset: z,
      flickerGain: z,
    };
  };
  const mean = (h: ReturnType<typeof createRunHistory>, key: string) =>
    h.history().at(key, 0)!.mean;

  it('a recording with nothing to register reads as held, not flagged', () =>
    createRoot((dispose) => {
      const h = createRunHistory(() => 0);
      h.reset({ fps: 20, live: false, frameCount: 100, workers: 1 });
      h.batch(batch(Array(8).fill(MOTION_HELD)), 20, 1, null);
      expect(mean(h, 'motion_held')).toBe(100);
      expect(mean(h, 'motion_flagged')).toBe(0);
      dispose();
    }));

  it('a frame both held and flagged (a blank frame) counts in both', () =>
    createRoot((dispose) => {
      const h = createRunHistory(() => 0);
      h.reset({ fps: 20, live: false, frameCount: 100, workers: 1 });
      h.batch(batch([MOTION_HELD | MOTION_FLAGGED, 0, MOTION_FLAGGED, 0]), 20, 1, null);
      expect(mean(h, 'motion_held')).toBe(25);
      expect(mean(h, 'motion_flagged')).toBe(50);
      dispose();
    }));
});
