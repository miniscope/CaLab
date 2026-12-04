import { describe, expect, it } from 'vitest';
import {
  createCompressStore,
  FACTOR_STALL_MS,
  factorCoverage,
  factorState,
  factorsBlocked,
  FACTOR_SESSION_SPAN,
  FactorWatchdog,
  fileFactorsBlocked,
} from '../lib/compress-store.ts';
import { FACTOR_TAIL_FILE } from '../lib/factor-run.ts';
import type { CompressStatus } from '../workers/compress-types.ts';

const W = (index: number, start: number, frames: number) => ({ index, start, frames });
function st(o: Partial<CompressStatus> = {}): CompressStatus {
  return {
    windows: 2,
    frames: 1200,
    pending: 0,
    pendingFrames: 0,
    meanRank: 5,
    msPerFrame: 1,
    factorBytes: 10,
    final: true,
    tiling: 'offset',
    source: 'discover',
    folder: 'run-a',
    compressed: [W(0, 0, 600), W(1, 600, 600)],
    ...o,
  };
}

describe('factorCoverage', () => {
  it('counts the frames covered from 0 and finds the first gap', () => {
    expect(factorCoverage([W(1, 600, 600), W(0, 0, 600)])).toEqual({ frames: 1200, gap: null });
    expect(factorCoverage([W(0, 0, 600), W(1, 700, 600)])).toEqual({ frames: 600, gap: 600 });
    expect(factorCoverage([])).toEqual({ frames: 0, gap: null });
  });
});

describe('factorState (a live run with ?factors)', () => {
  it('ready once the stream ended and every window of the offset grids is compressed', () => {
    expect(factorState(st(), null, true, 1200)).toBe('ready');
  });
  it('ready with a last window of one frame left out (it cannot be compressed)', () => {
    expect(factorState(st(), null, true, 1201)).toBe('ready');
  });
  it('compressing before the end, while windows wait, or before the first status', () => {
    expect(factorState(st(), null, false, 1200)).toBe('compressing');
    expect(factorState(st({ pending: 1, final: false }), null, true, 1800)).toBe('compressing');
    expect(factorState(null, null, true, 1200)).toBe('compressing');
  });
  it('unusable after an error, with a gap, with more than one frame missing, or on plain tiles', () => {
    expect(factorState(st(), 'quota', true, 1200)).toBe('unusable');
    expect(factorState(st({ compressed: [W(0, 0, 600), W(2, 700, 600)] }), null, true, 1300)).toBe(
      'unusable',
    );
    expect(factorState(st(), null, true, 1202)).toBe('unusable');
    expect(factorState(st({ tiling: 'plain' }), null, true, 1200)).toBe('unusable');
    expect(factorState(st({ compressed: [], windows: 0, frames: 0 }), null, true, 1)).toBe(
      'unusable',
    );
  });
  it('says why', () => {
    expect(factorsBlocked('ready', st(), null)).toBeNull();
    expect(factorsBlocked('compressing', st({ pending: 2 }), null)).toBe(
      'Waiting for the last windows to be compressed (2 waiting).',
    );
    expect(factorsBlocked('unusable', st(), 'quota exceeded')).toBe(
      'The factors cannot be read: quota exceeded',
    );
    expect(factorsBlocked('unusable', st(), null)).toBe('The factors do not cover the stream.');
  });
});

describe('FactorWatchdog', () => {
  it('fires after FACTOR_STALL_MS without a change in the compressor, and not before', () => {
    const w = new FactorWatchdog();
    w.note(st({ pending: 2, final: false }), 0);
    expect(w.stalled(FACTOR_STALL_MS - 1)).toBe(false);
    w.note(st({ pending: 1, final: false }), 60_000);
    expect(w.stalled(60_000 + FACTOR_STALL_MS - 1)).toBe(false);
    expect(w.stalled(60_000 + FACTOR_STALL_MS)).toBe(true);
    w.reset();
    expect(w.stalled(10 * FACTOR_STALL_MS)).toBe(false);
  });
});

describe('the store', () => {
  it('changed() resolves at the next status, error or reset', async () => {
    const s = createCompressStore();
    s.reset(3);
    const a = s.changed();
    s.onMessage({ type: 'status', session: 3, status: st() });
    await a;
    const b = s.changed();
    s.onMessage({ type: 'error', session: -1, message: 'crashed' });
    await b;
    const c = s.changed();
    s.reset(4);
    await c;
  });
  it('fail() makes the factors unusable with the reason', () => {
    const s = createCompressStore();
    s.reset(3);
    s.onMessage({ type: 'status', session: 3, status: st() });
    s.fail('The compressor made no progress for 120 s.');
    expect(s.factors(true, 1200)).toBe('unusable');
    expect(s.factorInfo()).toEqual({
      folder: 'run-a',
      tiling: 'offset',
      windows: st().compressed,
      frames: 1200,
      meanRank: 5,
    });
  });
});

describe('factorState for a recording (no tail)', () => {
  it('is ready only when the windows cover every frame', () => {
    expect(factorState(st(), null, true, 1200, false)).toBe('ready');
    expect(factorState(st(), null, true, 1201, false)).toBe('unusable');
    expect(factorState(st(), null, true, 1201)).toBe('ready'); // a stream keeps its tail rule
  });

  it('ragged windows (windowCuts at session starts and a one-frame remainder) are ready', () => {
    const ragged = st({
      compressed: [W(0, 0, 600), W(1, 600, 599), W(2, 1199, 2), W(3, 1201, 450), W(4, 1651, 2)],
      windows: 5,
      frames: 1653,
    });
    expect(factorState(ragged, null, true, 1653, false, [1201, 1651])).toBe('ready');
    expect(factorState(ragged, null, true, 1653, false)).toBe('ready');
  });

  it('a window across a session start is unusable, with its own reason', () => {
    // Fixed 600-frame windows over sessions that start at 0 and 900.
    const fixed = st({ compressed: [W(0, 0, 600), W(1, 600, 600)], windows: 2, frames: 1200 });
    expect(factorState(fixed, null, true, 1200, false, [900])).toBe('unusable');
    expect(fileFactorsBlocked('unusable', fixed, null, 1200)).toBe(FACTOR_SESSION_SPAN);
    expect(factorState(fixed, null, true, 1200, false, [600])).toBe('ready');
  });

  it('a session start beyond the frames read (Discover finished early) is not checked', () => {
    expect(factorState(st(), null, true, 1200, false, [1500])).toBe('ready');
  });

  it("keeps the last compressing run's factor bytes across resets (they stay on disk until the next run's start)", () => {
    const s = createCompressStore();
    s.reset(3);
    expect(s.heldBytes()).toBe(0);
    s.onMessage({ type: 'status', session: 3, status: st({ factorBytes: 5000 }) });
    s.reset(4);
    s.skip('no room');
    s.reset(5);
    expect(s.heldBytes()).toBe(5000);
    s.onMessage({ type: 'status', session: 5, status: st({ factorBytes: 70 }) });
    expect(s.heldBytes()).toBe(70);
  });

  it("the store checks the run's session starts", () => {
    let starts: number[] = [900];
    const s = createCompressStore(undefined, () => starts);
    s.reset(3);
    s.onMessage({ type: 'status', session: 3, status: st() });
    expect(s.fileFactors(true, 1200)).toBe('unusable');
    starts = [600];
    expect(s.fileFactors(true, 1200)).toBe('ready');
  });

  it('a missing last frame and a gap keep their reasons', () => {
    expect(fileFactorsBlocked('unusable', st(), null, 1201)).toBe(FACTOR_TAIL_FILE);
    const gap = st({ compressed: [W(0, 0, 600), W(2, 700, 500)] });
    expect(fileFactorsBlocked('unusable', gap, null, 1200)).toBe(
      'The factors do not cover the recording.',
    );
  });
});
