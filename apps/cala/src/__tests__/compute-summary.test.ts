import { describe, expect, it } from 'vitest';
import {
  compressRow,
  cpuThreads,
  gpuJobs,
  gpuName,
  reviewRow,
  workersOnThreads,
  type JobRow,
} from '../lib/compute-summary.ts';
import type { CompressStatus } from '../workers/compress-types.ts';
import type { ReviewStatus } from '../workers/review-types.ts';

describe('cpuThreads', () => {
  it('is the reported count, or null when the browser reports none', () => {
    expect(cpuThreads(10)).toBe(10);
    expect(cpuThreads(undefined)).toBeNull();
    expect(cpuThreads(0)).toBeNull();
    expect(cpuThreads(Number.NaN)).toBeNull();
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
    expect(gpuName({ found: false, info: null })).toBe('none available to the browser');
  });
});

describe('the GPU jobs', () => {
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

describe('workersOnThreads', () => {
  it('puts the workers against the CPU threads', () => {
    expect(workersOnThreads(11, 10)).toBe('11 on your 10 CPU threads');
    expect(workersOnThreads(11, undefined)).toBe('11');
  });
});

/** A row's figures as the tab reads them: `6 windows`, `reviewing`. */
const words = (r: JobRow): string[] =>
  r.figures.map((f) => (f.value === '' ? f.unit : `${f.value} ${f.unit}`));

const compress = (over: Partial<CompressStatus>): CompressStatus =>
  ({
    windows: 6,
    frames: 1200,
    pending: 0,
    pendingFrames: 0,
    meanRank: 2.6,
    msPerFrame: 2.2,
    factorBytes: 181 * 1048576,
    workers: 4,
    fps: 453.6,
    ...over,
  }) as CompressStatus;

describe('the Compress row', () => {
  it('waits for the first window', () => {
    expect(compressRow(null).waiting).toBe('waiting for the first window');
    expect(compressRow(compress({ windows: 0 })).figures).toEqual([]);
  });

  it('shows windows, workers and fps, then the size; the finer figures go to the title', () => {
    const r = compressRow(compress({}));
    expect(words(r)).toEqual(['6 windows', '4 workers', '454 fps']);
    expect(r.size).toEqual({ value: '181', unit: 'MB' });
    expect(r.detail).toBe('Mean rank 2.6, 2.2 ms per frame.');
  });

  it('counts one worker, windows waiting and the backlog on disk', () => {
    const r = compressRow(
      compress({ workers: 1, fps: undefined, pending: 2, backlogBytes: 1.5 * 2 ** 30 }),
      { version: 1, frames: 1200, msPerFrame: 0.4 },
    );
    expect(words(r)).toEqual(['6 windows', '1 worker', '2 waiting']);
    expect(r.detail).toContain('1.5 GB waiting on disk');
    expect(r.detail).toContain('traces back-filled over 1,200 frames at 0.4 ms per frame');
  });
});

describe('the History review row', () => {
  const review = (over: Partial<ReviewStatus>): ReviewStatus => ({
    reviews: 3,
    skipped: 0,
    candidates: 14,
    running: false,
    windows: 8,
    seconds: 38.24,
    factorBytes: 0,
    heapBytes: 0,
    ...over,
  });

  it('says how often it runs and what it added before the first review', () => {
    const r = reviewRow(null, 0, 8);
    expect(words(r)).toEqual(['every 8 windows', '0 cells added']);
    expect(r.size).toBeNull();
  });

  it('gives the period in frames once the window length is known', () => {
    expect(words(reviewRow(null, 2, 8, 75))).toEqual(['every 600 frames', '2 cells added']);
  });

  it('counts reviews and cells added, and says when one runs', () => {
    expect(words(reviewRow(review({ running: true }), 1, 1))).toEqual([
      'every 1 window',
      '3 reviews',
      '1 cell added',
      'reviewing',
    ]);
    expect(reviewRow(review({ skipped: 2 }), 6, 8).detail).toBe(
      '14 candidates found; the last review took 38.2 s; 2 skipped while one ran.',
    );
  });
});
