import { describe, expect, it } from 'vitest';
import {
  DiscoverEta,
  ETA_STORAGE_KEY,
  etaBuild,
  etaSamples,
  fovKey,
  loadCostCurve,
  rememberCostCurve,
  rememberRun,
} from '../lib/discover-eta-run.ts';
import { createRunHistory } from '../lib/run-history.ts';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

/**
 * A run's history after `seconds` of a 20 Hz recording: `cells(t)` cells and `fps(t)` frames per
 * second at second t, and the pace `pace(t)` where it gives one.
 */
function historyOf(
  seconds: number,
  cells: (t: number) => number,
  fps: (t: number) => number,
  pace?: (t: number) => number | null,
) {
  const run = createRunHistory(() => 0);
  run.reset({ fps: 20, live: false, frameCount: 72000, workers: 1 });
  const h = run.history();
  for (let t = 0; t < seconds; t++) {
    h.push('proc_fps', t + 0.5, fps(t));
    if (t % 2 === 0) h.push('cells', t + 0.5, cells(t));
    const p = pace?.(t) ?? null;
    if (p !== null) h.push('target_fps', t + 0.5, p);
    h.advance(t + 1);
  }
  return h;
}

describe('etaBuild', () => {
  it('names a build by version and commit, and nothing tells unnamed builds apart', () => {
    expect(etaBuild('v2.22.0', 'abc1234', false)).toBe('v2.22.0@abc1234');
    expect(etaBuild(undefined, 'abc1234', true)).toBe('dev@abc1234+dirty');
    expect(etaBuild(undefined, '', false)).toBeNull();
    expect(etaBuild('v2.22.0', 'abc1234', false)).not.toBe(etaBuild('v2.23.0', 'def5678', false));
  });
});

describe('the remembered cost curves', () => {
  const curve = { binCells: 25, ms: [4, 5, null, 7] };

  it('come back for the same build and field-of-view size only', () => {
    const st = memoryStorage();
    rememberCostCurve('v1@a', fovKey(600, 600), curve, st);
    expect(loadCostCurve('v1@a', '600x600', st)).toEqual(curve);
    expect(loadCostCurve('v1@a', '200x200', st)).toBeNull();
    expect(loadCostCurve('v2@b', '600x600', st)).toBeNull();
    expect(loadCostCurve(null, '600x600', st)).toBeNull();
  });

  it('a write under another build drops what the old build left', () => {
    const st = memoryStorage();
    rememberCostCurve('v1@a', '600x600', curve, st);
    rememberCostCurve('v2@b', '200x200', curve, st);
    expect(loadCostCurve('v1@a', '600x600', st)).toBeNull();
    expect(JSON.parse(st.map.get(ETA_STORAGE_KEY)!)).toEqual({
      build: 'v2@b',
      curves: { '200x200': curve },
    });
  });

  it('a run that reached far fewer cells does not replace the curve; one that reached as many does', () => {
    const st = memoryStorage();
    rememberCostCurve('v1@a', '600x600', curve, st);
    rememberCostCurve('v1@a', '600x600', { binCells: 25, ms: [9, 9] }, st);
    expect(loadCostCurve('v1@a', '600x600', st)).toEqual(curve);
    const next = { binCells: 25, ms: [3, 4, 5, 6] };
    rememberCostCurve('v1@a', '600x600', next, st);
    expect(loadCostCurve('v1@a', '600x600', st)).toEqual(next);
  });

  it('nothing is kept without a build, and unreadable storage is no curve', () => {
    const st = memoryStorage();
    rememberCostCurve(null, '600x600', curve, st);
    expect(st.map.size).toBe(0);
    st.map.set(ETA_STORAGE_KEY, '{not json');
    expect(loadCostCurve('v1@a', '600x600', st)).toBeNull();
    st.map.set(
      ETA_STORAGE_KEY,
      JSON.stringify({ build: 'v1@a', curves: { '600x600': { ms: 3 } } }),
    );
    expect(loadCostCurve('v1@a', '600x600', st)).toBeNull();
  });
});

describe('etaSamples', () => {
  it("reads the run's speed, cells and pace per bin of stream time", () => {
    const h = historyOf(
      100,
      (t) => 10 * t,
      () => 200,
    );
    const s = etaSamples(h, { fps: 20, processed: 2000, target: 0 });
    expect(s).toHaveLength(100);
    expect(s[0]).toEqual({ frame: 20, cells: 0, fps: 200, target: 0 });
    // A second with no cell count carries the one before it.
    expect(s[51].cells).toBe(500);
    expect(s[99].frame).toBe(2000);
    expect(etaSamples(h, { fps: 0, processed: 2000, target: 0 })).toEqual([]);
  });

  it('keeps at most 240 readings of a long run, and the pace as the history has it', () => {
    const h = historyOf(
      1000,
      (t) => t,
      () => 100,
      (t) => (t === 400 ? 100 : null),
    );
    const s = etaSamples(h, { fps: 20, processed: 20000, target: 50 });
    expect(s.length).toBeLessThanOrEqual(240);
    expect(s.length).toBeGreaterThanOrEqual(120);
    expect(s[0].target).toBe(100);
    expect(s[s.length - 1].target).toBe(50);
    expect(s[s.length - 1].frame).toBe(20000);
  });
});

describe('DiscoverEta', () => {
  const state = (h: ReturnType<typeof historyOf>, processed: number) => ({
    history: h,
    fps: 20,
    processed,
    total: 72000,
    target: 0,
    fov: '600x600',
  });

  it('says nothing early, then a rounded time, refreshed as the run advances', () => {
    const eta = new DiscoverEta(null);
    const early = historyOf(
      60,
      () => 100,
      () => 100,
    );
    expect(eta.read(state(early, 1200))).toBeNull();
    const h = historyOf(
      600,
      () => 100,
      () => 100,
    );
    // 60,000 frames left at 100 frames/s: 10 min.
    expect(eta.read(state(h, 12000))).toBe(600);
    // Less than half a percent further on: the shown value stands, whatever the history says.
    const faster = historyOf(
      610,
      () => 100,
      () => 400,
    );
    expect(eta.read({ ...state(h, 12200), history: h })).toBe(600);
    // A new history is a new run: 59,800 frames left at 400 frames/s, about 2 min.
    expect(eta.read(state(faster, 12200))).toBe(120);
  });

  it('uses the curve a finished run of this build left', () => {
    const st = memoryStorage();
    // A finished run whose frames cost 5 ms at 100 cells and 20 ms at 400.
    const done = historyOf(
      400,
      (t) => t,
      (t) => 1000 / (5 + 0.05 * Math.max(0, t - 100)),
    );
    rememberRun('v1@a', { history: done, fps: 20, processed: 8000, target: 0, fov: '600x600' }, st);
    expect(loadCostCurve('v1@a', '600x600', st)).not.toBeNull();
    // A run still finding cells at a steady cost: its own readings show no slowdown yet.
    const h = historyOf(
      200,
      (t) => t,
      () => 200,
    );
    const own = new DiscoverEta('v2@b', st).read(state(h, 4000))!;
    const taught = new DiscoverEta('v1@a', st).read(state(h, 4000))!;
    expect(taught).toBeGreaterThan(own);
  });
});
