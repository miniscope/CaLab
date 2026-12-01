import { createRoot } from 'solid-js';
import { describe, expect, it } from 'vitest';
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
