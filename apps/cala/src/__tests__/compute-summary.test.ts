import { describe, expect, it } from 'vitest';
import {
  coresSummary,
  coresText,
  gpuJobs,
  gpuName,
  plannedWorkers,
  readingWorkers,
} from '../lib/compute-summary.ts';
import { threadBudget } from '../lib/thread-budget.ts';
import { emptyWork, squareWork, workRates, type WorkRates } from '../lib/work-meter.ts';

const overrides = { visits: null, review: false, lbpool: null, cpool: null };

/** A reading with `visit` visit workers, look-back workers 0..lb-1, and the side shares. */
function reading(visit: number, lb: number, side?: WorkRates['side']): WorkRates {
  const a = emptyWork(visit);
  const b = emptyWork(visit);
  b.wallMs = 1000;
  a.lookbackWorkerBusyMs = new Array<number>(lb).fill(0);
  b.lookbackWorkerBusyMs = new Array<number>(lb).fill(0);
  const r = workRates(a, b)!;
  r.fast = { stages: [0.5, 0.2, 0.4] };
  if (side) r.side = side;
  return r;
}

describe('plannedWorkers', () => {
  it('counts what a run of this page starts, from the thread budget', () => {
    const budget = threadBudget(10, overrides);
    expect(plannedWorkers({ budget, compressWidth: 0, review: false })).toEqual([
      { group: 'fast', count: 3 },
      { group: 'slow', count: 1 },
      { group: 'visit', count: budget.visitWorkers },
      { group: 'lookback', count: 1 + budget.settlePool },
    ]);
    // On 8 cores the review takes one core from the visit workers.
    const plain = threadBudget(8, overrides);
    const withReview = threadBudget(8, { ...overrides, review: true });
    const rows = plannedWorkers({ budget: withReview, compressWidth: 2, review: true });
    expect(rows).toContainEqual({ group: 'visit', count: plain.visitWorkers - 1 });
    expect(rows.slice(-2)).toEqual([
      { group: 'compress', count: 2 },
      { group: 'review', count: 1 },
    ]);
  });

  it('leaves out a group with no worker (no visit workers on a small machine)', () => {
    const budget = threadBudget(4, overrides);
    expect(budget.visitWorkers).toBe(0);
    expect(
      plannedWorkers({ budget, compressWidth: 0, review: false }).map((c) => c.group),
    ).not.toContain('visit');
  });
});

describe('readingWorkers', () => {
  it('counts one worker per square, by group, side workers included', () => {
    const by = squareWork(reading(4, 3, { compress: [0.9, 0.1], review: [1] }));
    expect(readingWorkers(by)).toEqual([
      { group: 'fast', count: 3 },
      { group: 'slow', count: 1 },
      { group: 'visit', count: 4 },
      { group: 'lookback', count: 3 },
      { group: 'compress', count: 2 },
      { group: 'review', count: 1 },
    ]);
    expect(by.count).toBe(14);
  });
});

describe('coresText', () => {
  const counts = [
    { group: 'fast' as const, count: 3 },
    { group: 'slow' as const, count: 1 },
    { group: 'visit' as const, count: 4 },
    { group: 'compress' as const, count: 2 },
  ];

  it('puts the cores against the workers by group', () => {
    expect(coresText(10, counts)).toBe(
      '10 logical cores · 10 workers: frame loop 3, cell model 1, footprint helpers 4, compress 2',
    );
    const s = coresSummary(10, counts);
    expect(s.cores).toBe(10);
    expect(s.workers).toBe(10);
    // One block per worker, a hover title per group.
    expect(s.groups.map((g) => [g.group, g.count, g.title])).toEqual([
      ['fast', 3, 'Frame loop: 3 workers'],
      ['slow', 1, 'Cell model: 1 worker'],
      ['visit', 4, 'Footprint helpers: 4 workers'],
      ['compress', 2, 'Compress: 2 workers'],
    ]);
  });

  it('says when the browser reports no core count', () => {
    expect(coresText(undefined, counts)).toMatch(/^Logical cores not reported · 10 workers/);
    expect(coresSummary(0, []).cores).toBeNull();
    expect(coresText(8, [])).toBe('8 logical cores');
  });
});

describe('gpuName', () => {
  it('names the vendor and architecture, and what the browser hides', () => {
    expect(gpuName({ found: true, info: { vendor: 'apple', architecture: 'metal-3' } })).toBe(
      'apple · metal-3',
    );
    expect(gpuName({ found: true, info: { vendor: 'intel', architecture: '' } })).toBe(
      'intel · architecture not exposed',
    );
    expect(gpuName({ found: true, info: { vendor: '', architecture: '' } })).toBe(
      'vendor and architecture not exposed',
    );
    expect(gpuName({ found: true, info: null })).toBe('vendor and architecture not exposed');
    expect(gpuName({ found: false, info: null })).toMatch(/^none available/);
  });
});

describe('gpuJobs', () => {
  it('lists motion and the window compressor where they run on the GPU', () => {
    expect(gpuJobs({ motionBackend: 'webgpu', compressBackend: 'gpu' })).toEqual([
      'motion correction',
      'window compressor',
    ]);
    expect(gpuJobs({ motionBackend: 'wasm-failed', compressBackend: 'gpu' })).toEqual([
      'window compressor',
    ]);
    expect(gpuJobs({ motionBackend: 'wasm-off', compressBackend: undefined })).toEqual([]);
  });
});
