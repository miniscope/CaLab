/**
 * The Compute block's machine lines: the logical cores against cala's workers by group, and the
 * GPU with the jobs cala runs on it. Pure, so the counts and the words are tested without a DOM.
 */
import type { ThreadBudget } from './thread-budget.ts';
import { GRID_GROUP_LABEL } from './work-display.ts';
import { FAST_STAGE_NAMES, type WorkByKind, type WorkerGroup } from './work-meter.ts';

/** Workers of one square group. */
export interface WorkerCount {
  group: WorkerGroup;
  count: number;
}

/** Square groups in display order (the order the worker squares use). */
const GROUP_ORDER: readonly WorkerGroup[] = [
  'fast',
  'slow',
  'visit',
  'lookback',
  'compress',
  'review',
];

/**
 * The workers a run of this page starts, before it has a reading: the frame loop's three stage
 * workers, the slow worker, the visit workers, look-back worker 0 and the settle pool (started
 * when a run first goes below Max), `compressWidth` compress workers (0: the run does not
 * compress) and the review worker. Groups with no worker are left out.
 */
export function plannedWorkers(o: {
  budget: ThreadBudget;
  compressWidth: number;
  review: boolean;
}): WorkerCount[] {
  const counts: Record<WorkerGroup, number> = {
    fast: FAST_STAGE_NAMES.length,
    slow: 1,
    visit: o.budget.visitWorkers,
    lookback: 1 + o.budget.settlePool,
    compress: Math.max(0, Math.floor(o.compressWidth)),
    review: o.review ? 1 : 0,
  };
  return GROUP_ORDER.filter((g) => counts[g] > 0).map((group) => ({ group, count: counts[group] }));
}

/** The workers of a reading (`squareWork`): one per square, by group. */
export function readingWorkers(by: WorkByKind): WorkerCount[] {
  const counts = new Map<WorkerGroup, number>();
  for (const w of by.workers) counts.set(w.group, (counts.get(w.group) ?? 0) + 1);
  return GROUP_ORDER.filter((g) => (counts.get(g) ?? 0) > 0).map((group) => ({
    group,
    count: counts.get(group)!,
  }));
}

/**
 * The Cores and Workers rows: the core count (null: not reported), the worker total, and each
 * group with its block count and hover title.
 */
export function coresSummary(
  cores: number | undefined,
  counts: readonly WorkerCount[],
): {
  cores: number | null;
  workers: number;
  groups: { group: WorkerGroup; label: string; count: number; title: string }[];
} {
  const known = cores !== undefined && Number.isFinite(cores) && cores > 0;
  return {
    cores: known ? Math.floor(cores) : null,
    workers: counts.reduce((s, c) => s + c.count, 0),
    groups: counts.map((c) => ({
      group: c.group,
      label: GRID_GROUP_LABEL[c.group].toLowerCase(),
      count: c.count,
      title: `${GRID_GROUP_LABEL[c.group]}: ${c.count} ${c.count === 1 ? 'worker' : 'workers'}`,
    })),
  };
}

/** The two rows as one sentence (their accessible name): `10 logical cores · 13 workers: frame loop 3, …`. */
export function coresText(cores: number | undefined, counts: readonly WorkerCount[]): string {
  const s = coresSummary(cores, counts);
  const head = s.cores === null ? 'Logical cores not reported' : `${s.cores} logical cores`;
  if (s.workers === 0) return head;
  const parts = s.groups.map((g) => `${g.label} ${g.count}`).join(', ');
  return `${head} · ${s.workers} workers: ${parts}`;
}

/** What a browser may hide: the adapter's vendor and architecture (`GPUAdapter.info`). */
export interface GpuAdapterView {
  /** WebGPU gave an adapter. */
  found: boolean;
  /** Its class (null: no info; blank strings: hidden). */
  info: { vendor: string; architecture: string } | null;
}

/** The GPU's name for the GPU line: vendor and architecture, "not exposed" for what is hidden. */
export function gpuName(a: GpuAdapterView): string {
  if (!a.found) return 'none available (no WebGPU adapter)';
  const vendor = a.info?.vendor.trim() ?? '';
  const arch = a.info?.architecture.trim() ?? '';
  if (!vendor && !arch) return 'vendor and architecture not exposed';
  return `${vendor || 'vendor not exposed'} · ${arch || 'architecture not exposed'}`;
}

/** The cala jobs that ran on the GPU this run, in pipeline order (motion first). */
export function gpuJobs(o: {
  motionBackend: string | null;
  compressBackend: 'cpu' | 'gpu' | undefined;
}): string[] {
  const jobs: string[] = [];
  if (o.motionBackend === 'webgpu') jobs.push('motion correction');
  if (o.compressBackend === 'gpu') jobs.push('window compressor');
  return jobs;
}
