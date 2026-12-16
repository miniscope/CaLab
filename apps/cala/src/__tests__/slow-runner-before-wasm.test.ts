// @vitest-environment node
/**
 * The slow worker builds its `SlowRunner` before the WASM module is ready and may abort its
 * barrier before then (an `init` or `reset` message): neither may touch the engine.
 */
import { describe, expect, it } from 'vitest';
import { ApplyBarrier } from '../lib/apply-barrier.ts';
import { SlowRunner } from '../lib/slow-runner.ts';
import { stubSlowLoop } from './slow-fixtures.ts';

describe('SlowRunner before the WASM module is ready', () => {
  it('is built and aborts its barrier without the engine', () => {
    const r = new SlowRunner({
      create: () => stubSlowLoop(),
      toFast: { postMessage: () => {} },
      toMain: { postMessage: () => {} },
      visits: [{ postMessage: () => {} }, { postMessage: () => {} }],
    });
    expect(() => r.abortBarrier(1)).not.toThrow();
  });

  it('keeps an empty, aborted barrier ready without a ledger', async () => {
    const bar = new ApplyBarrier<number>();
    expect(bar.size).toBe(0);
    expect(bar.ready(Infinity)).toBe(true);
    expect(bar.holds('visit', 0)).toBe(false);
    expect(bar.nextDue()).toBe(Infinity);
    bar.abort();
    expect(bar.aborted).toBe(true);
    await bar.wait(Infinity);
  });
});
