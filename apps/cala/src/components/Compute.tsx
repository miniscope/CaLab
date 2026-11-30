/**
 * The Compute block of the Run tab: where the run's machine time goes. Its header names where
 * motion correction runs and how many workers are busy; under it what the machine has (a block
 * per logical core against a block per cala worker, grouped; the GPU and what runs on it), the Speed control (the user-set
 * budget) and, once a run has started, the worker squares.
 */
import { createSignal, For, Index, onMount, Show, type JSX } from 'solid-js';
import { Icon } from '@calab/ui';
import type { CellStore } from '../lib/cell-store.ts';
import type { CompressStore } from '../lib/compress-store.ts';
import { poolForRun } from '../lib/compress-pool.ts';
import {
  coresSummary,
  coresText,
  gpuJobs,
  gpuName,
  plannedWorkers,
  readingWorkers,
  type GpuAdapterView,
} from '../lib/compute-summary.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { gpuAdapterInfo } from '../lib/run-provenance.ts';
import type { ThreadBudget } from '../lib/thread-budget.ts';
import { squareWork } from '../lib/work-meter.ts';
import { busyWorkers, displayState } from '../lib/work-display.ts';
import { SpeedControl } from './SpeedControl.tsx';
import { WorkerSquares } from './WorkDisplay.tsx';

/** Chip text and tooltip for where motion correction runs. */
const MOTION_BACKEND = {
  webgpu: ['GPU motion', 'Motion prefilter and warp run on the GPU (WebGPU).'],
  'wasm-off': ['CPU motion', 'WebGPU turned off with ?gpu=0.'],
  'wasm-unavailable': [
    'CPU motion',
    'WebGPU is not available in this browser (or cannot run these settings).',
  ],
  'wasm-failed': [
    'CPU motion',
    'WebGPU failed during the run; continued on the CPU. See the console.',
  ],
} as const;

export interface ComputeProps {
  pipeline: PipelineStore;
  cells: CellStore;
  live?: boolean;
  /** Frame rate of the recording or stream, Hz (0 when unknown). */
  fps: number;
  /** Show the worker squares (false before the first run of a recording). */
  workers: boolean;
  /** The page's thread budget (`lib/thread-budget.ts`): the workers a run starts, before a reading. */
  threads?: ThreadBudget;
  /** Logical cores as the browser reports them (`navigator.hardwareConcurrency`; undefined: not reported). */
  cores?: number;
  /** Present when the run compresses its frames: its pool width and GPU route. */
  compress?: CompressStore;
  /** The history review runs (one worker). */
  review?: boolean;
}

/** Tooltip of the cores line. */
const CORES_TITLE =
  'Logical cores as the browser reports them (navigator.hardwareConcurrency); cala sizes its worker pools from this number. ' +
  'Before a run the counts are what a run starts; during a run, the workers in the squares. Workers may outnumber cores: the system shares the cores out. ' +
  "The main thread and small one-job workers (flat field, file writer) are not counted. A browser cannot read the whole machine's CPU load: the busy figures are cala's own workers only.";

/** Tooltip of the GPU line. */
const GPU_TITLE =
  "The WebGPU adapter cala asks for (high-performance); the browser may hide its vendor and architecture. A browser cannot read the GPU's utilisation, so only which of cala's jobs run on it is shown.";

export function Compute(props: ComputeProps): JSX.Element {
  const s = () => props.pipeline;
  const backend = () => {
    if (s().fps() <= 0) return null;
    const b = s().motionBackend();
    if (!b) return null;
    return { key: b, text: MOTION_BACKEND[b][0], title: MOTION_BACKEND[b][1] };
  };
  /** Busy workers of the last reading, while a stage runs (after the run it is not a measurement). */
  const busy = () => {
    const r = s().work();
    if (!r) return null;
    const by = squareWork(r);
    return { busy: busyWorkers(by.totals, by.count), count: by.count };
  };
  /** Workers by group: the last reading's squares, else what a run of this page starts. */
  const workerCounts = () => {
    const r = s().work();
    if (r) return readingWorkers(squareWork(r));
    if (!props.threads) return [];
    const width = poolForRun(props.live === true, props.threads.compressPool)?.discover ?? 0;
    return plannedWorkers({
      budget: props.threads,
      compressWidth: props.compress ? (props.compress.status()?.workers ?? width) : 0,
      review: props.review === true,
    });
  };
  const cores = () => coresSummary(props.cores, workerCounts());
  const [gpu, setGpu] = createSignal<GpuAdapterView | null>(null);
  onMount(() => {
    void gpuAdapterInfo().then(setGpu);
  });
  /** cala's jobs on the GPU; null before the run says where motion runs. */
  const jobs = () => {
    const motion = s().motionBackend();
    if (!motion) return null;
    return gpuJobs({ motionBackend: motion, compressBackend: props.compress?.status()?.backend });
  };
  /** A stage runs (Discover, or the Final settle after it): the reading is a measurement. */
  const running = () => {
    const st = displayState({
      status: s().status(),
      live: props.live === true,
      settling: props.cells.status()?.lookback?.settling === true,
    });
    return st === 'running' || st === 'streaming' || st === 'final-settle' || st === 'paused';
  };
  return (
    <section class="cala-compute" aria-labelledby="run-compute" data-testid="compute">
      <div class="cala-compute__head">
        <h3 id="run-compute" class="cala-run__heading">
          Compute
        </h3>
        <span class="cala-compute__aside">
          <Show when={backend()}>
            {(b) => (
              <span
                class="cala-backend-badge"
                classList={{ 'cala-backend-badge--warning': b().key === 'wasm-failed' }}
                data-testid="motion-backend"
                data-backend={b().key}
                title={b().title}
              >
                <Show when={b().key === 'webgpu'}>
                  <Icon name="gpu" size={12} />
                </Show>
                <Show when={b().key === 'wasm-failed'}>
                  <Icon name="warning" size={12} />
                </Show>
                {b().text}
              </span>
            )}
          </Show>
          <Show when={props.workers && busy()}>
            {(w) => (
              <span
                class="num"
                data-testid="work-busy"
                title="cala's workers' busy shares over the last second, added up: 2.5 means two and a half workers' worth of time was in use. Only cala's own workers are measured: a browser cannot read the whole machine's CPU load or the GPU's utilisation."
              >
                {running() ? w().busy.toFixed(1) : '–'} of {w().count} workers busy
              </span>
            )}
          </Show>
        </span>
      </div>
      <dl class="cala-compute__machine" data-testid="compute-machine">
        <div class="cala-compute__line">
          <dt title={CORES_TITLE}>Cores</dt>
          <dd
            data-testid="compute-cores"
            role="img"
            title={CORES_TITLE}
            aria-label={coresText(props.cores, workerCounts())}
          >
            <Show when={cores().cores} fallback="not reported">
              {(n) => (
                <>
                  <span class="cala-compute__blocks">
                    <Index each={Array.from({ length: n() })}>
                      {() => <i class="cala-compute__core" />}
                    </Index>
                  </span>
                  <span class="cala-compute__count num">{n()}</span>
                </>
              )}
            </Show>
          </dd>
        </div>
        <Show when={cores().workers > 0}>
          <div class="cala-compute__line">
            <dt title={CORES_TITLE}>Workers</dt>
            <dd data-testid="compute-workers">
              <span class="cala-compute__blocks">
                <For each={cores().groups}>
                  {(g) => (
                    <span
                      class="cala-compute__wgroup"
                      role="img"
                      aria-label={g.title}
                      title={g.title}
                      data-group={g.group}
                    >
                      <Index each={Array.from({ length: g.count })}>
                        {() => <i class="cala-compute__worker" />}
                      </Index>
                    </span>
                  )}
                </For>
              </span>
              <span class="cala-compute__count num">{cores().workers}</span>
            </dd>
          </div>
        </Show>
        <div class="cala-compute__line">
          <dt title={GPU_TITLE}>GPU</dt>
          <dd data-testid="compute-gpu" title={GPU_TITLE}>
            <Show when={gpu()} fallback="–">
              {(a) => (
                <>
                  <span data-testid="compute-gpu-name">{gpuName(a())}</span>
                  <Show when={a().found}>
                    {' · '}
                    <span data-testid="compute-gpu-jobs">
                      <Show when={jobs()} fallback="cala's jobs on it show once a run starts">
                        {(j) =>
                          j().length > 0 ? `runs ${j().join(' and ')}` : 'cala runs nothing on it'
                        }
                      </Show>
                    </span>
                  </Show>
                </>
              )}
            </Show>
          </dd>
        </div>
      </dl>
      <SpeedControl pipeline={s()} cells={props.cells} live={props.live} fps={props.fps} />
      <Show when={props.workers}>
        <WorkerSquares pipeline={s()} cells={props.cells} live={props.live} />
      </Show>
    </section>
  );
}
