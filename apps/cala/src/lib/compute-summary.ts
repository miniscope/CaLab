/**
 * Words about the machine: the CPU threads the browser reports, the GPU and which of cala's
 * jobs run on it (the run rail's machine block), and the worker squares' heading. Pure, so they
 * are tested without a DOM.
 */

/** CPU threads (`navigator.hardwareConcurrency`, logical processors) as a whole count; null: not reported. */
export function cpuThreads(cores: number | undefined): number | null {
  return cores !== undefined && Number.isFinite(cores) && cores > 0 ? Math.floor(cores) : null;
}

/** What a browser may hide: the adapter's vendor and architecture (`GPUAdapter.info`). */
export interface GpuAdapterView {
  /** WebGPU gave an adapter. */
  found: boolean;
  /** Its class (null: no info; blank strings: hidden). */
  info: { vendor: string; architecture: string } | null;
}

/** The GPU after the machine block's "GPU" label, "not exposed" for what the browser hides. */
export function gpuName(a: GpuAdapterView): string {
  if (!a.found) return 'none available to the browser';
  const vendor = a.info?.vendor.trim() ?? '';
  const arch = a.info?.architecture.trim() ?? '';
  if (!vendor && !arch) return 'vendor and architecture not exposed';
  return `${vendor || 'vendor not exposed'} · ${arch || 'architecture not exposed'}`;
}

/** The cala jobs that ran on the GPU this run, in pipeline order (motion first): one chip each. */
export function gpuJobs(o: {
  motionBackend: string | null;
  compressBackend: 'cpu' | 'gpu' | undefined;
}): string[] {
  const jobs: string[] = [];
  if (o.motionBackend === 'webgpu') jobs.push('motion correction');
  if (o.compressBackend === 'gpu') jobs.push('window compressor');
  return jobs;
}

/** The worker squares' heading beside "Workers": `11 on your 10 CPU threads`. */
export function workersOnThreads(workers: number, cores: number | undefined): string {
  const threads = cpuThreads(cores);
  return threads === null ? `${workers}` : `${workers} on your ${threads} CPU threads`;
}
