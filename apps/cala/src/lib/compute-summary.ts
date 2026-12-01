/**
 * Words about the machine: the CPU threads the browser reports, the GPU and which of cala's
 * jobs run on it (the run rail's machine block), the worker squares' heading, and the figures
 * of the Compute tab's background-job rows. Pure, so they are tested without a DOM.
 */
import type { BackfillInfo } from './compress-store.ts';
import type { CompressStatus } from '../workers/compress-types.ts';
import type { ReviewStatus } from '../workers/review-types.ts';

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

/** One figure of a background-job row: a count and its unit (`4` `workers`), or a word alone. */
export interface JobFigure {
  /** The number as shown (thousands separated, `every 8` for a period), or '' for a state word alone. */
  value: string;
  unit: string;
}

/** A background job's row: its figures in reading order, the size at the row's end, and the details for the hover title. */
export interface JobRow {
  figures: JobFigure[];
  /** Disk the job's output takes (null: nothing written yet). */
  size: JobFigure | null;
  /** Shown in place of the figures before the first result. */
  waiting: string | null;
  /** The finer figures (rank, time per frame, backlog), one sentence for the title. */
  detail: string;
}

const count = (n: number, one: string, many = `${one}s`): JobFigure => ({
  value: n.toLocaleString('en-US'),
  unit: n === 1 ? one : many,
});

/** The Compress row: windows, workers, fps, windows waiting; the factor files' size at the end. */
export function compressRow(s: CompressStatus | null, b: BackfillInfo | null = null): JobRow {
  if (!s || s.windows === 0) {
    return { figures: [], size: null, waiting: 'waiting for the first window', detail: '' };
  }
  const figures = [count(s.windows, 'window'), count(s.workers ?? 1, 'worker')];
  if (s.fps !== undefined) figures.push({ value: String(Math.round(s.fps)), unit: 'fps' });
  if (s.pending > 0) figures.push({ value: s.pending.toLocaleString('en-US'), unit: 'waiting' });
  const detail = [`Mean rank ${s.meanRank.toFixed(1)}`, `${s.msPerFrame.toFixed(1)} ms per frame`];
  if (s.backlogBytes !== undefined && s.backlogBytes > 0) {
    detail.push(`${(s.backlogBytes / 2 ** 30).toFixed(1)} GB waiting on disk`);
  }
  if (b) {
    detail.push(
      `traces back-filled over ${b.frames.toLocaleString('en-US')} frames at ${b.msPerFrame.toFixed(1)} ms per frame`,
    );
  }
  return {
    figures,
    size: { value: (s.factorBytes / 1048576).toFixed(0), unit: 'MB' },
    waiting: null,
    detail: `${detail.join(', ')}.`,
  };
}

/**
 * The History review row: how often it runs, the reviews so far, the cells the slow loop took
 * from them (`added`), and "reviewing" while one runs. `every`: windows between two reviews;
 * `window`: frames per window (`CompressStatus.window`), which turns the period into frames
 * (undefined before the compressor reports it: the period stays in windows).
 */
export function reviewRow(
  s: ReviewStatus | null,
  added: number,
  every: number,
  window?: number,
): JobRow {
  const often: JobFigure =
    window !== undefined && window > 0
      ? { value: `every ${(every * window).toLocaleString('en-US')}`, unit: 'frames' }
      : { value: `every ${every}`, unit: every === 1 ? 'window' : 'windows' };
  const figures = [often];
  if (s && s.reviews > 0) figures.push(count(s.reviews, 'review'));
  figures.push({
    value: added.toLocaleString('en-US'),
    unit: added === 1 ? 'cell added' : 'cells added',
  });
  if (s?.running) figures.push({ value: '', unit: 'reviewing' });
  let detail = 'Cells the slow loop missed, looked for in the compressed history.';
  if (s && s.reviews > 0) {
    const found = count(s.candidates, 'candidate');
    const skipped = s.skipped > 0 ? `; ${s.skipped} skipped while one ran` : '';
    detail = `${found.value} ${found.unit} found; the last review took ${s.seconds.toFixed(1)} s${skipped}.`;
  }
  return { figures, size: null, waiting: null, detail };
}
