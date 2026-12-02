import { beforeEach, describe, expect, it } from 'vitest';
import { resolveSession } from '../resolve-inputs.ts';
import {
  flaggedChecks,
  nextStep,
  setupStatus,
  stepStatus,
  type ReadinessFacts,
} from '../readiness.ts';
import { listChanges, revertChange } from '../changes.ts';
import { emptyLayers, resolveLayers, setValue, type Layers } from '../param-layers.ts';
import { worstWindow, withDraft } from '../prep-preview.ts';
import { footprintMap, nearestCell, qcCounts, qcLabel } from '../footprint-map.ts';
import { focusCell, picked, resetWindow, togglePicked, MAX_PICKED } from '../viz-window.ts';
import { clearReviewed, markReviewed, reviewKey, reviewed } from '../review-marks.ts';
import { schemaDefaults } from '../../params/schema.ts';
import type { PositionQcReport } from '../../workers/cabana-types.ts';
import { exampleOpened } from './example-folder.ts';
import { SESSION_A, SESSION_B } from '../examples/example-project.ts';

const facts = (over: Partial<ReadinessFacts>): ReadinessFacts => ({
  session: null,
  qc: null,
  reviewed: 0,
  reviewTotal: 4,
  analysesReady: 0,
  analysisTotal: 3,
  ...over,
});

const report = (flagged: number): PositionQcReport =>
  ({
    lost_status: flagged > 0 ? 'flagged' : 'ok',
    gap_status: flagged > 1 ? 'flagged' : 'ok',
    dropped_status: 'not_measured',
    jump_status: flagged > 2 ? 'flagged' : 'ok',
    fast_status: 'ok',
  }) as PositionQcReport;

describe('step status lines', () => {
  it('every step is closed without a session', () => {
    const s = stepStatus(facts({}));
    expect(s.setup).toBe('Open a session first');
    expect(s.results).toBe('Open a session first');
    expect(nextStep('project')).toBe('setup');
    expect(nextStep('results')).toBeNull();
  });

  it('session A is complete, counts reviews and flags, and has no results', async () => {
    const o = await exampleOpened();
    const a = resolveSession(o.project, o.index, SESSION_A);
    const s = stepStatus(facts({ session: a, qc: report(3), reviewed: 2, analysesReady: 3 }));
    expect(s.project).toBe(a.label ?? a.session);
    expect(s.setup).toBe('Complete');
    expect(s.viz).toBe('2 of 4 reviewed · 3 flagged');
    expect(s.analysis).toBe('3 of 3 ready');
    expect(s.results).toBe('No results yet');
    expect(stepStatus(facts({ session: a, qc: report(0) })).viz).toBe('0 of 4 reviewed');
  });

  it('session B: behaviour to import or missing; runs read as available or as needing a rerun', async () => {
    const o = await exampleOpened();
    const b = resolveSession(o.project, o.index, SESSION_B);
    expect(setupStatus({ ...b, behavior: { ...b.behavior, status: 'importable' } })).toBe(
      'Behaviour to import',
    );
    const withRuns = { ...b, cabana: { ...b.cabana, runs: 2, state: 'current' as const } };
    expect(stepStatus(facts({ session: withRuns })).results).toBe('Results available');
    const stale = { ...withRuns, cabana: { ...withRuns.cabana, state: 'stale' as const } };
    expect(stepStatus(facts({ session: stale })).results).toBe('Results need a rerun');
    // The latest run of each analysis (shown or saved) decides once the app passes it.
    const latest = (runs: number, needRerun: number) =>
      stepStatus(facts({ session: b, latest: { runs, needRerun } })).results;
    expect(latest(0, 0)).toBe('No results yet');
    expect(latest(2, 0)).toBe('Results available');
    expect(latest(3, 1)).toBe('1 of 3 need a rerun');
    expect(setupStatus({ ...b, behavior: { ...b.behavior, status: 'missing' } })).toBe(
      'Behaviour missing',
    );
    expect(setupStatus({ ...b, activity: { ...b.activity, status: 'missing' } })).toBe(
      'Neural activity missing',
    );
    expect(setupStatus({ ...b, footprints: { ...b.footprints, status: 'blocked' } })).toBe(
      'Footprints missing',
    );
    const ok = { ...b, behavior: { ...b.behavior, status: 'ok' as const } };
    expect(setupStatus({ ...ok, activity: { ...ok.activity, status: 'stale' } })).toBe(
      'Inputs out of date',
    );
    expect(flaggedChecks(null)).toBe(0);
  });
});

describe('the Changes list', () => {
  const WIN = '/preprocess/tracking/smoothing_window_s';
  const GAP = '/preprocess/tracking/max_gap_s';
  it('lists page and config-file values over the project with the value they replace', () => {
    let l: Layers = {
      ...emptyLayers(),
      project: { preprocess: { tracking: { max_gap_s: 1 } } },
      file: { name: 'c.json', layer: { preprocess: { tracking: { max_gap_s: 2 } } } },
    };
    l = setValue(l, WIN, 0.5);
    const c = listChanges(l);
    expect(c).toEqual([
      { pointer: GAP, value: 2, base: 1, source: 'file:c.json' },
      { pointer: WIN, value: 0.5, base: 0.25, source: 'ui' },
    ]);
    const r = revertChange(revertChange(l, WIN), GAP);
    expect(listChanges(r)).toEqual([]);
    expect(resolveLayers(r).preprocess.tracking.max_gap_s).toBe(1);
    expect(revertChange(emptyLayers(), WIN)).toEqual(emptyLayers());
  });
});

describe('the preprocessing preview', () => {
  it('finds the window with the most untracked frames', () => {
    const t = Float64Array.from({ length: 100 }, (_, i) => i * 0.5);
    const tracked = new Uint8Array(100).fill(1);
    for (let i = 60; i < 70; i++) tracked[i] = 0;
    const [i0, i1] = worstWindow(tracked, t, 10);
    expect(i0).toBeLessThanOrEqual(60);
    expect(i1).toBeGreaterThanOrEqual(70);
    expect(t[i1 - 1] - t[i0]).toBeLessThan(10);
    expect(worstWindow(tracked, t.slice(0, 10), 10)).toEqual([0, 10]);
    expect(worstWindow(tracked, new Float64Array(0), 10)).toEqual([0, 0]);
  });

  it('a draft sets only its pointers', () => {
    const base = schemaDefaults();
    const d = withDraft(base, new Map([['/preprocess/speed/window_s', 1]]));
    expect(d.preprocess.speed.window_s).toBe(1);
    expect(d.preprocess.tracking).toEqual(base.preprocess.tracking);
    expect(base.preprocess.speed.window_s).toBe(0.25);
  });
});

describe('the footprint map', () => {
  const m = footprintMap({
    width: 4,
    height: 3,
    ids: Uint32Array.from([7, 9]),
    centroidsYx: Float32Array.from([1, 1, 2, 3]),
    footprints: {
      starts: Uint32Array.from([0, 2, 3]),
      pixels: Uint32Array.from([5, 6, 11]),
      values: Float32Array.from([0.5, 2, 1]),
    },
    qc: { peakSnr: new Float32Array(2), pass: Int8Array.from([1, -1]), flags: new Uint32Array(2) },
  });
  it('keeps one range for all cells, cala labels and the nearest cell', () => {
    expect(m.maxWeight).toBe(2);
    expect(m.centres).toEqual([
      { x: 1, y: 1 },
      { x: 3, y: 2 },
    ]);
    expect(m.qc).toEqual(['pass', 'not measured']);
    expect(qcLabel(0)).toBe('fail');
    expect(qcCounts(m)).toEqual({ pass: 1, fail: 0, 'not measured': 1 });
    expect(nearestCell(m, 2.6, 2, 1)).toBe(1);
    expect(nearestCell(m, 0, 0, 0.5)).toBe(-1);
  });
});

describe('the shared view window', () => {
  it('toggles and focuses picked cells up to the limit', () => {
    resetWindow();
    expect(picked()).toEqual([0, 1, 2]);
    focusCell(5);
    expect(picked()).toEqual([5, 0, 1, 2]);
    const full = Array.from({ length: MAX_PICKED }, (_, i) => i);
    expect(togglePicked(full, 99)).toEqual([...full.slice(1), 99]);
    expect(togglePicked([1, 2], 2)).toEqual([1]);
    expect(togglePicked([1], 2)).toEqual([1, 2]);
    resetWindow();
  });
});

describe('review marks', () => {
  beforeEach(() => localStorage.clear());
  it('are kept per project and session in page order', () => {
    markReviewed('mouse1', 's1', 'arena');
    markReviewed('mouse1', 's1', 'footprints');
    markReviewed('mouse1', 's1', 'arena');
    expect(reviewed('mouse1', 's1')).toEqual(['footprints', 'arena']);
    expect(reviewed('mouse1', 's2')).toEqual([]);
    expect(localStorage.getItem(reviewKey('mouse1', 's1'))).toBe('["footprints","arena"]');
    localStorage.setItem(reviewKey('mouse1', 's3'), '["arena","bogus"]');
    expect(reviewed('mouse1', 's3')).toEqual(['arena']);
    localStorage.setItem(reviewKey('mouse1', 's4'), 'not json');
    expect(reviewed('mouse1', 's4')).toEqual([]);
    clearReviewed('mouse1', 's1');
    expect(reviewed('mouse1', 's1')).toEqual([]);
  });
});
