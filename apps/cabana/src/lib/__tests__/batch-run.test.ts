import { describe, expect, it } from 'vitest';
import { runBatch, type BatchStep } from '../batch-run.ts';
import type { RunState } from '../run-slot.ts';

function step(id: string, log: string[], end: RunState['state'] = 'idle', onRun?: () => void) {
  let state: RunState = { state: 'idle' };
  const s: BatchStep = {
    id,
    start: async () => {
      log.push(id);
      onRun?.();
      state = end === 'failed' ? { state: 'failed', error: 'x' } : ({ state: end } as RunState);
    },
    state: () => state,
  };
  return s;
}

describe('runBatch', () => {
  it('runs the steps in order, one at a time', async () => {
    const log: string[] = [];
    const out = await runBatch([step('a', log), step('b', log), step('c', log)], () => false);
    expect(log).toEqual(['a', 'b', 'c']);
    expect(out).toEqual({ finished: ['a', 'b', 'c'], stoppedAt: null });
  });

  it('stops the rest when the running step is cancelled', async () => {
    const log: string[] = [];
    let cancelled = false;
    const out = await runBatch(
      [step('a', log), step('b', log, 'cancelled', () => (cancelled = true)), step('c', log)],
      () => cancelled,
    );
    expect(log).toEqual(['a', 'b']);
    expect(out).toEqual({ finished: ['a'], stoppedAt: 'b' });
  });

  it('goes on after a failed step', async () => {
    const log: string[] = [];
    const out = await runBatch([step('a', log, 'failed'), step('b', log)], () => false);
    expect(log).toEqual(['a', 'b']);
    expect(out.finished).toEqual(['b']);
  });
});
