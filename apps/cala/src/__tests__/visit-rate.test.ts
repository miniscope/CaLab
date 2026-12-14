import { describe, expect, it } from 'vitest';
import {
  VISIT_RATE,
  VisitRateTracker,
  visitRateCap,
  visitRateSetting,
  visitRateText,
} from '../lib/visit-rate.ts';

/** Feed `steps` statuses 250 ms apart: `fps` frames read per second, `perFrame` visits per frame. */
function feed(
  t: VisitRateTracker,
  o: { steps: number; fps: number; perFrame: number; target: number },
  st: { t: number; read: number; visits: number },
): void {
  for (let i = 0; i < o.steps; i++) {
    st.t += 250;
    const d = o.fps / 4;
    st.read += d;
    st.visits += d * o.perFrame;
    t.update({
      now: st.t,
      framesRead: st.read,
      observed: st.read,
      visits: Math.floor(st.visits),
      cappedFrames: 0,
      target: o.target,
      yieldSlow: o.target / 1.5,
      newCells: 0,
      scheduleParams: [1, 0.15, 4, 0.2, 64, 24, 2, 4 / 3, 0.0375],
    });
  }
}

describe('VisitRateTracker', () => {
  it('reads the newest window of visits per frame read for the gauge', () => {
    const t = new VisitRateTracker('on');
    const st = { t: 0, read: 0, visits: 0 };
    feed(t, { steps: 3, fps: 100, perFrame: 0.15, target: 0.15 }, st);
    expect(t.achieved).toBeNull();
    feed(t, { steps: 8, fps: 100, perFrame: 0.15, target: 0.15 }, st);
    expect(t.achieved).toBeCloseTo(0.15, 1);
    expect(t.target).toBe(0.15);
  });

  it('closes a window only once enough frames are read', () => {
    const t = new VisitRateTracker('on');
    const st = { t: 0, read: 0, visits: 0 };
    // 2 frames per status: 8 statuses (2 s) read 16 frames.
    feed(t, { steps: 7, fps: 8, perFrame: 0.15, target: 0.15 }, st);
    expect(t.achieved).toBeNull();
    feed(t, { steps: 2, fps: 8, perFrame: 0.15, target: 0.15 }, st);
    expect(t.achieved).not.toBeNull();
  });

  it('reports a small field short of the target as it is', () => {
    // One zone: one visit out at a time, applied 32 frames after hand-out.
    const t = new VisitRateTracker('on');
    const st = { t: 0, read: 0, visits: 0 };
    feed(t, { steps: 400, fps: 200, perFrame: 1 / 32, target: 0.15 }, st);
    expect(t.achieved!).toBeCloseTo(1 / 32, 2);
    const s = t.summary();
    expect(s.achieved_visits_per_frame!).toBeCloseTo(1 / 32, 2);
    expect(s.achieved_visits_per_frame!).toBeLessThan(s.target);
  });

  it('logs the target, its frames and its lowest value in the summary', () => {
    const t = new VisitRateTracker('on', 'auto');
    const st = { t: 0, read: 0, visits: 0 };
    feed(t, { steps: 40, fps: 100, perFrame: 0.2, target: 0.15 }, st);
    feed(t, { steps: 40, fps: 100, perFrame: 0.1, target: 0.075 }, st);
    feed(t, { steps: 40, fps: 100, perFrame: 0.2, target: 0.15 }, st);
    const s = t.summary();
    expect(s.schedule).toBe('auto');
    expect(s.schedule_params?.floor).toBe(0.0375);
    expect(s.schedule_params?.cap_ratio).toBeCloseTo(4 / 3, 12);
    expect(s.target_changes.map((c) => c.target)).toEqual([0.15, 0.075, 0.15]);
    expect(s.target_now).toBe(0.15);
    expect(s.target_min).toBe(0.075);
    const frames = Object.fromEntries(s.target_frames.map((e) => [e.target, e.frames]));
    expect(frames[0.075]).toBeCloseTo(1000, 0);
    expect(frames[0.15]).toBeCloseTo(1975, 0);
    expect(s.frames_read).toBe(3000);
    expect(s.achieved_visits_per_frame).toBeCloseTo(0.1667, 3);
    expect(s.achieved_visits_per_observed_frame).toBeCloseTo(0.1667, 3);
  });

  it("reports the engine's area factor and a full field's factor of 1", () => {
    const sample = (scheduleParams: number[]) => {
      const t = new VisitRateTracker('on');
      t.update({
        now: 1000,
        framesRead: 100,
        observed: 100,
        visits: 4,
        cappedFrames: 0,
        target: scheduleParams[1],
        scheduleParams,
      });
      return t.summary();
    };
    // A 300 x 300 native-px field: the engine scaled 0.15 to 0.0375.
    const crop = sample([0, 0.0375, 4, 0.2, 64, 24, 2, 1, 0.0375, 0.25]);
    expect(crop.area_factor).toBe(0.25);
    expect(crop.schedule_params?.target).toBe(0.0375);
    expect(crop.schedule_params?.floor).toBe(0.0375);
    // A schedule vector without the factor (9 entries) reads as a full field.
    expect(sample([0, 0.15, 4, 0.2, 64, 24, 2, 1, 0.15]).area_factor).toBe(1);
    expect(new VisitRateTracker('on').summary().area_factor).toBeNull();
  });

  it('says Auto is at its top against the area-scaled target, not the unscaled 0.15', () => {
    const t = new VisitRateTracker('on', 'auto');
    expect(t.top).toBeNull();
    t.update({
      now: 1000,
      framesRead: 100,
      observed: 100,
      visits: 4,
      cappedFrames: 0,
      target: 0.0375,
      scheduleParams: [1, 0.0375, 4, 0.2, 64, 24, 2, 4 / 3, 0.0094, 0.25],
    });
    expect(t.top).toBe(0.0375);
    // A 300 x 300 field at its top: 0.0375 is the top, not "fewer new cells lately".
    expect(visitRateText('on', 'auto', 0.0375, 0.4, t.top!)).toContain('still turning up');
    expect(visitRateText('on', 'auto', 0.0265, 0.01, t.top!)).toContain('fewer new cells');
  });

  it('has no schedule with the visit rate off', () => {
    const s = new VisitRateTracker('off').summary();
    expect(s.mode).toBe('off');
    expect(s.schedule).toBeNull();
    expect(s.target).toBe(VISIT_RATE.target);
  });

  it('says the rate in force', () => {
    expect(visitRateText('off', null, null, null)).toBeNull();
    expect(visitRateText(null, 'auto', 0.15, null)).toBeNull();
    expect(visitRateText('on', 'auto', 0.15, 0.4)).toBe(
      'Visit rate 0.15 visits/frame (Auto: new cells still turning up, 40 new cells per 100 visits)',
    );
    expect(visitRateText('on', 'auto', 0.0375, 0.012)).toBe(
      'Visit rate 0.0375 visits/frame (Auto: fewer new cells lately, 1.2 new cells per 100 visits; back up when they turn up)',
    );
    expect(visitRateText('on', 'fixed', 0.15, 0.1)).toBe('Visit rate 0.15 visits/frame (fixed)');
  });

  it('reads the URL setting and the cap it starts the slow loop with', () => {
    expect(visitRateSetting(null)).toBe('fixed');
    expect(visitRateSetting('auto')).toBe('auto');
    expect(visitRateSetting('fixed')).toBe('fixed');
    expect(visitRateSetting('off')).toBe('off');
    expect(visitRateSetting('bogus')).toBe('fixed');
    expect(visitRateCap('off')).toBe(0);
    expect(visitRateCap('fixed')).toBe(VISIT_RATE.cap);
    expect(visitRateCap('auto')).toBe(VISIT_RATE.cap);
  });
});
