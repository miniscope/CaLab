import { describe, expect, it } from 'vitest';
import type { StageActivity, StageName } from '../lib/run-stages.ts';
import {
  autoStatusText,
  nextAutoAction,
  type AutoInput,
  type LibraryMode,
} from '../lib/session-run.ts';

function input(over: Partial<AutoInput> & { mode?: LibraryMode } = {}): AutoInput {
  const { mode, ...rest } = over;
  const availability: Record<StageName, string | null> = {
    discover: null,
    extract: null,
  };
  return {
    mode: mode ?? 'separate',
    discover: 'done',
    extract: 'idle',
    availability,
    exported: false,
    exporting: false,
    session: 0,
    sessions: 3,
    ...rest,
  };
}

const act = (s: StageActivity) => s;

describe('nextAutoAction', () => {
  it('a live stream without Extract writes its live traces once they are gathered', () => {
    const noExtract = { discover: null, extract: 'A live stream runs Discover only.' };
    const live = (state: 'ready' | 'empty' | 'waiting', exported = false) =>
      nextAutoAction(input({ sessions: 1, live: state, availability: noExtract, exported }));
    expect(live('waiting')).toEqual({ kind: 'wait' });
    expect(live('ready')).toEqual({ kind: 'export' });
    expect(live('ready', true)).toEqual({ kind: 'finished' });
    expect(live('empty')).toEqual({ kind: 'finished', skipped: 'no cells were found' });
    // A stream whose Extract runs on its factors goes the recording's way.
    expect(nextAutoAction(input({ sessions: 1, live: 'waiting' }))).toEqual({ kind: 'extract' });
  });

  it('waits while any stage runs', () => {
    for (const stage of ['discover', 'extract'] as const) {
      expect(nextAutoAction(input({ [stage]: act('running') }))).toEqual({ kind: 'wait' });
    }
  });

  it('waits while exporting', () => {
    expect(nextAutoAction(input({ extract: 'done', exporting: true }))).toEqual({ kind: 'wait' });
  });

  it('running takes priority over an error elsewhere', () => {
    expect(nextAutoAction(input({ discover: 'error', extract: 'running' }))).toEqual({
      kind: 'wait',
    });
  });

  it.each([
    ['discover', 'error', 'Discover stopped with an error.'],
    ['extract', 'error', 'Extract stopped with an error.'],
    ['discover', 'cancelled', 'Discover was cancelled.'],
    ['extract', 'cancelled', 'Extract was cancelled.'],
  ] as const)('stops when %s is %s', (stage, st, reason) => {
    expect(nextAutoAction(input({ [stage]: st }))).toEqual({ kind: 'stopped', reason });
  });

  it("a stopped stage's reason carries its error message", () => {
    const errors = { discover: 'Cell discovery failed: out of memory', extract: null };
    expect(nextAutoAction(input({ discover: 'error', errors }))).toEqual({
      kind: 'stopped',
      reason: 'Discover stopped with an error: Cell discovery failed: out of memory',
    });
    expect(nextAutoAction(input({ extract: 'error', errors }))).toEqual({
      kind: 'stopped',
      reason: 'Extract stopped with an error.',
    });
  });

  it('stops in apply mode', () => {
    expect(nextAutoAction(input({ mode: 'apply' }))).toEqual({
      kind: 'stopped',
      reason: 'Apply is not available yet.',
    });
  });

  it('waits until discover is done', () => {
    expect(nextAutoAction(input({ discover: 'idle' }))).toEqual({ kind: 'wait' });
  });

  it('extracts straight after discover when it is available', () => {
    expect(nextAutoAction(input())).toEqual({ kind: 'extract' });
  });

  it('waits when the wanted stage is unavailable for another reason', () => {
    const availability = {
      discover: null,
      extract: 'Waiting for the final library.',
    };
    expect(nextAutoAction(input({ availability }))).toEqual({ kind: 'wait' });
  });

  it('exports when extract is done and not yet exported', () => {
    for (const mode of ['separate', 'joint'] as const)
      expect(nextAutoAction(input({ mode, extract: 'done' }))).toEqual({ kind: 'export' });
  });

  it('separate: next-session after export unless last', () => {
    expect(nextAutoAction(input({ extract: 'done', exported: true, session: 0 }))).toEqual({
      kind: 'next-session',
    });
    expect(nextAutoAction(input({ extract: 'done', exported: true, session: 1 }))).toEqual({
      kind: 'next-session',
    });
    expect(nextAutoAction(input({ extract: 'done', exported: true, session: 2 }))).toEqual({
      kind: 'finished',
    });
  });

  it('joint: finished after export regardless of session index', () => {
    for (const session of [0, 1, 2])
      expect(
        nextAutoAction(input({ mode: 'joint', extract: 'done', exported: true, session })),
      ).toEqual({ kind: 'finished' });
  });

  describe('no cells', () => {
    const availability = {
      discover: null,
      extract: 'No cells were found.',
    };
    const skipped = 'no cells were found';

    it('separate, not last: next-session with skipped', () => {
      expect(nextAutoAction(input({ availability, session: 0 }))).toEqual({
        kind: 'next-session',
        skipped,
      });
    });
    it('separate, last: finished with skipped', () => {
      expect(nextAutoAction(input({ availability, session: 2 }))).toEqual({
        kind: 'finished',
        skipped,
      });
    });
    it('joint: finished with skipped', () => {
      expect(nextAutoAction(input({ availability, mode: 'joint', session: 0 }))).toEqual({
        kind: 'finished',
        skipped,
      });
    });
    it('skips on the next session as the extract stage has nothing to do', () => {
      expect(nextAutoAction(input({ availability }))).toEqual({
        kind: 'next-session',
        skipped,
      });
    });
  });
});

describe('autoStatusText', () => {
  const pos = { session: 1, sessions: 4 };
  it('describes each action', () => {
    expect(autoStatusText({ kind: 'wait' }, pos)).toBe('Running session 2 of 4');
    expect(autoStatusText({ kind: 'extract' }, pos)).toBe('Starting Extract on session 2 of 4');
    expect(autoStatusText({ kind: 'export' }, pos)).toBe('Writing results');
    expect(autoStatusText({ kind: 'next-session' }, pos)).toBe('Opening the next session');
    expect(autoStatusText({ kind: 'finished' }, pos)).toBe('All sessions done');
  });
  it('names the whole Joint run, not the first session, while a Joint run reads any session', () => {
    const joint = { session: 0, sessions: 2, joint: true };
    expect(autoStatusText({ kind: 'wait' }, joint)).toBe('Running all 2 sessions (Joint)');
    expect(autoStatusText({ kind: 'extract' }, joint)).toBe(
      'Starting Extract on all 2 sessions (Joint)',
    );
  });
  it('mentions skips and stops', () => {
    expect(autoStatusText({ kind: 'next-session', skipped: 'no cells were found' }, pos)).toBe(
      'Skipping session 2 of 4: no cells were found',
    );
    expect(autoStatusText({ kind: 'stopped', reason: 'Extract was cancelled.' }, pos)).toBe(
      'Stopped: Extract was cancelled.',
    );
  });
});

describe('nextAutoAction of a Discover-only run', () => {
  const only = (over: Partial<AutoInput> = {}) =>
    nextAutoAction(input({ discoverOnly: true, live: 'waiting', ...over }));

  it('never starts Extract, though Extract could run', () => {
    expect(only()).toEqual({ kind: 'wait' });
    expect(only({ live: null })).toEqual({ kind: 'wait' });
    expect(only({ discover: 'running' })).toEqual({ kind: 'wait' });
  });

  it("writes Discover's traces, then goes on", () => {
    expect(only({ live: 'ready' })).toEqual({ kind: 'export' });
    // Separate, not the last session: the next one.
    expect(only({ live: 'ready', exported: true })).toEqual({ kind: 'next-session' });
    expect(only({ live: 'ready', exported: true, session: 2 })).toEqual({ kind: 'finished' });
    // One session (a single recording), and Joint.
    expect(only({ live: 'ready', exported: true, sessions: 1 })).toEqual({ kind: 'finished' });
    expect(only({ mode: 'joint', live: 'ready' })).toEqual({ kind: 'export' });
    expect(only({ mode: 'joint', live: 'ready', exported: true })).toEqual({ kind: 'finished' });
  });

  it('skips a session without cells and stops when the traces cannot be gathered', () => {
    expect(only({ live: 'empty' })).toEqual({
      kind: 'next-session',
      skipped: 'no cells were found',
    });
    expect(only({ live: 'empty', session: 2 })).toEqual({
      kind: 'finished',
      skipped: 'no cells were found',
    });
    expect(only({ live: 'failed', liveError: 'too large' })).toEqual({
      kind: 'stopped',
      reason: "Discover's traces could not be gathered: too large",
    });
  });
});
