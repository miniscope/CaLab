import { describe, expect, it } from 'vitest';
import { compressPoolSize } from '../lib/compress-pool.ts';
import { settlePoolSize } from '../lib/settle.ts';
import { visitWorkerCount } from '../lib/slow-client.ts';
import { threadBudget, type ThreadOverrides } from '../lib/thread-budget.ts';

const none: ThreadOverrides = { visits: null, review: false, lbpool: null, cpool: null };

describe('threadBudget', () => {
  it('matches the three pool rules on one core count', () => {
    for (const cores of [undefined, 1, 4, 6, 8, 11, 12, 16, 24, 64]) {
      for (const review of [false, true]) {
        const b = threadBudget(cores, { ...none, review });
        const visits = visitWorkerCount((cores ?? NaN) - (review ? 1 : 0));
        const settle = settlePoolSize(cores, null);
        expect(b).toEqual({
          visitWorkers: visits,
          settlePool: settle,
          compressPool: compressPoolSize(cores, visits, settle),
        });
      }
    }
  });

  it('applies each override', () => {
    const cpool = { discover: 2, after: 3, extract: 4 };
    const b = threadBudget(16, { visits: 2, review: true, lbpool: 3, cpool });
    expect(b.visitWorkers).toBe(2);
    expect(b.settlePool).toBe(settlePoolSize(16, 3));
    expect(b.compressPool).toEqual(cpool);
    const v = threadBudget(16, { ...none, visits: 0 });
    expect(v.visitWorkers).toBe(0);
    expect(v.compressPool).toEqual(compressPoolSize(16, 0, settlePoolSize(16, null)));
    expect(threadBudget(16, { ...none, visits: 9 }).visitWorkers).toBe(4);
  });

  it('starts one visit worker on small machines, the history review on or off', () => {
    for (const cores of [1, 2, 4, 6]) {
      expect(threadBudget(cores, none).visitWorkers).toBe(1);
      expect(threadBudget(cores, { ...none, review: true }).visitWorkers).toBe(1);
    }
  });
});
