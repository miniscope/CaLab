import { describe, expect, it } from 'vitest';
import { cpuThreads, gpuJobs, gpuName, workersOnThreads } from '../lib/compute-summary.ts';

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
