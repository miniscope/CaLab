/**
 * A Joint run on the factor route falls back as a whole: when its factors cannot be used, at its
 * start (`skip`), mid-run (a compressor error such as a GPU give-up) or at Discover's end (a
 * window across a session start), the Final settle's answer (`FileSettleChoice`) reads the file
 * with the reason, which stays the first cause; when they can, it reads the factors over windows
 * of unequal length cut at the session start. Extract replays the files in every case
 * (`pass2-store.test.ts`).
 */
import { describe, expect, it } from 'vitest';
import { createCompressStore } from '../lib/compress-store.ts';
import { STOPPED_TEXT } from '../lib/compress-runner.ts';
import { FACTOR_CUTS_FILE } from '../lib/factor-run.ts';
import { FileSettleChoice } from '../lib/factor-settle.ts';
import { windowCuts } from '../lib/window-cuts.ts';
import type { CompressStatus } from '../workers/compress-types.ts';

/** Two sessions of 650 and 601 frames: windows 600 + 50, then 599 + 2 (no one-frame window). */
const STARTS = [650];
const FRAMES = 1251;
const CUTS = windowCuts(STARTS, FRAMES, 600)!;

function status(o: Partial<CompressStatus> = {}): CompressStatus {
  return {
    windows: CUTS.length,
    frames: FRAMES,
    pending: 0,
    pendingFrames: 0,
    meanRank: 5,
    msPerFrame: 1,
    factorBytes: 10,
    final: true,
    tiling: 'offset',
    source: 'discover',
    folder: 'run-a',
    compressed: CUTS.map((c, index) => ({ index, ...c })),
    ...o,
  };
}

function jointRun() {
  const store = createCompressStore(undefined, () => STARTS);
  store.reset(4);
  const settle = () =>
    new FileSettleChoice().act({
      session: 4,
      factorFile: true,
      waiting: true,
      state: store.fileFactors(true, FRAMES),
      reason: store.fileBlocked(true, FRAMES),
      info: store.factorInfo(),
      behind: store.behind(FRAMES),
      window: 600,
      msPerFrame: 1,
      wait: true,
      width: 8,
      height: 8,
    });
  const blocked = () => store.fileBlocked(true, FRAMES);
  return { store, blocked, settle };
}

describe("a Joint run's factor route, as a whole", () => {
  it('the windows are cut at the session start, with unequal lengths', () => {
    expect(CUTS).toEqual([
      { start: 0, frames: 600 },
      { start: 600, frames: 50 },
      { start: 650, frames: 599 },
      { start: 1249, frames: 2 },
    ]);
  });

  it('settles on the factors when they cover every session', () => {
    const { store, blocked, settle } = jointRun();
    store.onMessage({ type: 'status', session: 4, status: status() });
    const s = settle();
    expect(s).toMatchObject({ kind: 'factors', session: 4, frames: FRAMES });
    expect(s.kind === 'factors' && s.factors.windows.map((w) => w.frames)).toEqual([
      600, 50, 599, 2,
    ]);
    expect(store.fileFactors(true, FRAMES)).toBe('ready');
    expect(blocked()).toBe(null);
  });

  it('refused at its start: the settle reads the file with the reason as it is', () => {
    const { store, blocked, settle } = jointRun();
    store.skip(FACTOR_CUTS_FILE);
    expect(settle()).toEqual({ kind: 'file', session: 4, reason: FACTOR_CUTS_FILE });
    expect(store.fileFactors(true, FRAMES)).toBe('unusable');
    // The settle's file answer stops the compressor (`STOPPED_TEXT`): the reason stays.
    store.fail(STOPPED_TEXT);
    expect(blocked()).toBe(FACTOR_CUTS_FILE);
    // The next run starts clean.
    store.reset(5);
    expect(store.fileBlocked(true, FRAMES)).not.toBe(FACTOR_CUTS_FILE);
  });

  it("a compressor error mid-run (a GPU give-up) sends every session's settle to the file", () => {
    const { store, blocked, settle } = jointRun();
    // The first session's windows were written, then the compressor gave up.
    store.onMessage({
      type: 'status',
      session: 4,
      status: status({ compressed: [], final: false, frames: 700 }),
    });
    store.onMessage({ type: 'error', session: 4, message: 'the GPU was lost' });
    const s = settle();
    expect(s).toEqual({
      kind: 'file',
      session: 4,
      reason: 'The factors cannot be read: the GPU was lost',
    });
    expect(store.fileFactors(true, FRAMES)).toBe('unusable');
    // The settle's file answer stops the compressor: the first cause stays.
    store.fail(STOPPED_TEXT);
    expect(blocked()).toBe('The factors cannot be read: the GPU was lost');
  });

  it('a window across the session start (fixed windows) sends the settle to the file', () => {
    const { store, blocked, settle } = jointRun();
    const fixed = [
      { index: 0, start: 0, frames: 600 },
      { index: 1, start: 600, frames: 600 },
      { index: 2, start: 1200, frames: 51 },
    ];
    store.onMessage({ type: 'status', session: 4, status: status({ compressed: fixed }) });
    const s = settle();
    expect(s.kind).toBe('file');
    expect(store.fileFactors(true, FRAMES)).toBe('unusable');
    expect(blocked()).toBe(s.kind === 'file' ? s.reason : '');
  });
});
