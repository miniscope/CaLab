import { describe, expect, it } from 'vitest';
import { schemaFields } from '@calab/core';
import { PARAMS_SCHEMA } from '../lib/config-file.ts';
import { sheetShows } from '../lib/sheet-fields.ts';
import {
  FPS_MISSING,
  FPS_OVERRIDE_POINTER,
  fmtClock,
  runHold,
  runTitle,
  runScope,
  sectionOfBlock,
  stagePreview,
  stageWords,
  type RunHoldInput,
  type SetupRow,
} from '../lib/setup-view.ts';

const row = (stream: string, frames: number, width = 608, fps: number | null = 30): SetupRow => ({
  stream,
  info: { frameCount: frames, width, height: width, fps },
  error: null,
});

const base: RunHoldInput = {
  loading: false,
  starting: false,
  rows: [row('.', 600)],
  plan: null,
  planErrors: [],
  footprintIssue: () => null,
  layerIssue: () => null,
  invalid: {},
  fpsOverridden: () => false,
};

describe('settings sections', () => {
  it('puts every main field the sheet shows in exactly one section', () => {
    const main = schemaFields(PARAMS_SCHEMA).filter(
      (f) => f.level === 'main' && sheetShows(f, true),
    );
    expect(main.length).toBeGreaterThan(0);
    for (const f of main) expect(['scope', 'run']).toContain(sectionOfBlock(f.block));
    expect(main.some((f) => sectionOfBlock(f.block) === 'scope')).toBe(true);
    expect(main.some((f) => sectionOfBlock(f.block) === 'run')).toBe(true);
  });
});

describe('runScope', () => {
  it('is the one session of a single project', () => {
    expect(runScope([row('.', 600)], null)).toEqual({
      steps: 1,
      sessions: 1,
      frames: 600,
      seconds: 20,
      widths: [608],
    });
  });

  it('sums the sessions of the plan steps, and names each frame width once', () => {
    const rows = [row('a', 300), row('b', 300, 304), row('c', 900)];
    const s = runScope(rows, [{ streams: ['a', 'b'] }, { streams: ['a'] }]);
    expect(s).toMatchObject({ steps: 2, sessions: 3, frames: 900, widths: [304, 608] });
  });

  it('gives no length without a frame rate, and no frames while a session is unread', () => {
    expect(runScope([row('.', 600, 608, null)], null).seconds).toBeNull();
    expect(runScope([{ stream: '.', info: null, error: null }], null).frames).toBeNull();
    expect(runScope([row('a', 1)], []).frames).toBeNull();
  });
});

describe('stagePreview', () => {
  it('marks a stage that will not run as off', () => {
    const s = stagePreview({ finalSettle: false, extract: true, live: false });
    expect(s.map((x) => x.state)).toEqual(['waiting', 'off', 'waiting']);
    expect(stageWords({ finalSettle: true, extract: true, live: false })).toBe(
      'Discover → Final settle → Extract',
    );
    expect(stageWords({ finalSettle: false, extract: false, live: false })).toBe('Discover only');
    // A factor stream finishes both stages after the last frame.
    const live = { finalSettle: true, extract: true, live: true };
    expect(stagePreview(live).map((x) => x.state)).toEqual(['waiting', 'waiting', 'waiting']);
    expect(stageWords(live)).toBe('Discover live → Final settle → Extract');
    expect(stageWords({ ...live, extract: false, finalSettle: false })).toBe('Discover, live');
  });
});

describe('runHold', () => {
  it('lets a ready page run', () => {
    expect(runHold(base)).toBeNull();
    expect(fmtClock(3725)).toBe('1:02:05');
  });

  it('holds a recording without a frame rate until an override applies to it', () => {
    const unrated = { ...base, rows: [row('.', 600, 608, null)] };
    expect(runHold(unrated)).toEqual({
      kind: 'blocked',
      message: FPS_MISSING,
      pointer: FPS_OVERRIDE_POINTER,
    });
    expect(runHold({ ...unrated, fpsOverridden: () => true })).toBeNull();
    // A live stream (no info before it connects) reports its own rate: never held for it.
    expect(runHold({ ...base, rows: [{ stream: '.', info: null, error: null }] })).toBeNull();
  });

  it('holds a plan for the unrated session it runs, named, and not for one it leaves out', () => {
    const rows = [row('a', 300), row('b', 300, 608, null)];
    const plan = { ...base, rows, fpsOverridden: (ref: string) => ref === 'c' };
    expect(runHold({ ...plan, plan: [{ streams: ['a', 'b'] }] })?.message).toBe(
      `${FPS_MISSING} (b)`,
    );
    expect(runHold({ ...plan, plan: [{ streams: ['a'] }] })).toBeNull();
    expect(
      runHold({ ...plan, plan: [{ streams: ['b'] }], fpsOverridden: (ref) => ref === 'b' }),
    ).toBeNull();
  });

  it('waits while reading or opening', () => {
    expect(runHold({ ...base, loading: true })?.kind).toBe('wait');
    expect(runHold({ ...base, starting: true })?.kind).toBe('wait');
  });

  it('hints at an empty plan and holds a plan with errors', () => {
    // An empty plan (also after a finished plan, back on the setup page) is a hint, not an error.
    expect(runHold({ ...base, plan: [] })).toEqual({
      kind: 'hint',
      message: 'The plan has no steps: select sessions above and add a step.',
    });
    expect(runHold({ ...base, plan: [{ streams: ['.'] }], planErrors: ['sizes differ'] })).toEqual({
      kind: 'blocked',
      message: 'sizes differ',
    });
  });

  it('holds a footprint out of range on any frame width in the run, and points at the field', () => {
    const rows = [row('a', 10, 608), row('b', 10, 96)];
    const h = runHold({
      ...base,
      rows,
      plan: [{ streams: ['a', 'b'] }],
      footprintIssue: (w) => (w === 96 ? 'The footprint is 1.3 px; it must be 4–64 px.' : null),
    });
    expect(h?.kind).toBe('blocked');
    expect(h?.message).toContain('1.3 px');
    expect(h?.message).toContain('96 px wide');
    expect(h?.pointer).toBe('/scales/footprint_spread');
  });

  it('holds while a field has text that is not a valid value', () => {
    const h = runHold({ ...base, invalid: { '/optics/binning': 'Binning: Must be at least 1.' } });
    expect(h).toEqual({
      kind: 'blocked',
      message: 'Binning: Must be at least 1.',
      pointer: '/optics/binning',
    });
  });

  it('does not hold a live stream, which has no frames to check before Run', () => {
    expect(runHold({ ...base, rows: [{ stream: '.', info: null, error: null }] })).toBeNull();
  });
});

describe('runHold on the request', () => {
  it('holds Run on a request the engine would refuse, at the field to change', () => {
    const issue = { message: 'The optics need both.', pointer: '/optics/magnification' };
    expect(runHold({ ...base, layerIssue: () => issue })).toEqual({
      kind: 'blocked',
      message: issue.message,
      pointer: issue.pointer,
    });
  });

  it('names the frame width when the sessions differ', () => {
    const rows = [row('a', 600, 600), row('b', 600, 304)];
    const hold = runHold({
      ...base,
      rows,
      layerIssue: (w) => (w === 304 ? { message: 'Too small.', pointer: '/x' } : null),
    });
    expect(hold?.message).toBe('Too small. (frames 304 px wide)');
  });
});

describe('runTitle', () => {
  it('names the stages the run goes through', () => {
    const plan = { finalSettle: true, extract: true, live: false };
    expect(runTitle(plan)).toBe('Run Discover → Final settle → Extract with these settings');
    expect(runTitle({ ...plan, extract: false, finalSettle: false })).toBe(
      'Run Discover only with these settings',
    );
    expect(runTitle({ ...plan, live: true })).toBe(
      'Run Discover live → Final settle → Extract with these settings',
    );
  });
});
