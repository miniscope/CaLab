import { describe, expect, it } from 'vitest';
import {
  cpuThreads,
  gpuJobs,
  gpuJobsText,
  gpuName,
  workersOnThreads,
} from '../lib/compute-summary.ts';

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
      'GPU apple · metal-3',
    );
    expect(gpuName({ found: true, info: { vendor: 'intel', architecture: '' } })).toBe(
      'GPU intel · architecture not exposed',
    );
    expect(gpuName({ found: true, info: { vendor: '', architecture: '' } })).toBe(
      'GPU (vendor and architecture not exposed)',
    );
    expect(gpuName({ found: true, info: null })).toBe('GPU (vendor and architecture not exposed)');
    expect(gpuName({ found: false, info: null })).toBe('no GPU available to the browser');
  });
});

describe('the GPU jobs', () => {
  it('lists motion and the window compressor where they run on the GPU', () => {
    expect(gpuJobs({ motionBackend: 'webgpu', compressBackend: 'gpu' })).toEqual([
      'motion correction',
      'the window compressor',
    ]);
    expect(gpuJobs({ motionBackend: 'wasm-failed', compressBackend: 'gpu' })).toEqual([
      'the window compressor',
    ]);
    expect(gpuJobs({ motionBackend: 'wasm-off', compressBackend: undefined })).toEqual([]);
  });

  it('says them in one line, before a run and with nothing on the GPU', () => {
    expect(gpuJobsText(['motion correction', 'the window compressor'])).toBe(
      'motion correction and the window compressor',
    );
    expect(gpuJobsText([])).toBe("nothing of cala's (all on the CPU)");
    expect(gpuJobsText(null)).toBe('shows once a run starts');
  });
});

describe('workersOnThreads', () => {
  it('puts the workers against the CPU threads', () => {
    expect(workersOnThreads(11, 10)).toBe('11 on your 10 CPU threads');
    expect(workersOnThreads(11, undefined)).toBe('11');
  });
});
