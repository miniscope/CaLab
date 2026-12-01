/**
 * The Compute block of the Run tab: where the run's machine time goes. Its header names where
 * motion correction runs and how many workers are busy; under it what the computer has (its CPU
 * threads and GPU) and which of cala's jobs run on the GPU, the Speed control (the user-set
 * budget) and, once a run has started, the worker squares.
 */
import { createSignal, Index, onMount, Show, type JSX } from 'solid-js';
import { Icon } from '@calab/ui';
import type { CellStore } from '../lib/cell-store.ts';
import type { CompressStore } from '../lib/compress-store.ts';
import {
  cpuThreads,
  gpuJobs,
  gpuJobsText,
  gpuName,
  type GpuAdapterView,
} from '../lib/compute-summary.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { gpuAdapterInfo } from '../lib/run-provenance.ts';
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
  /** CPU threads as the browser reports them (`navigator.hardwareConcurrency`; undefined: not reported). */
  cores?: number;
  /** Present when the run compresses its frames: its GPU route. */
  compress?: CompressStore;
}

/** Tooltip of the "Your computer" line. */
const COMPUTER_TITLE =
  'CPU threads: the logical processors the browser reports (navigator.hardwareConcurrency); cala sizes its worker pools from this number. ' +
  'GPU: the WebGPU adapter cala asks for (high-performance); the browser may hide its vendor and architecture. ' +
  "Filled squares: cala's busy workers, shown against your CPU threads. A browser cannot read other programs' load or the GPU's utilisation, so only cala's own workers are measured.";

/** Tooltip of the "On the GPU" line. */
const GPU_JOBS_TITLE =
  "Which of cala's jobs run on the GPU this run. Everything else runs on the CPU threads, in the workers below.";

export interface CpuSquaresProps {
  /** CPU threads: one square each (whole count, at least 1). */
  threads: number;
  /** cala's busy workers (the header's figure); null when no stage runs. */
  busy: number | null;
  /** The stage whose workers are busy: sets the filled squares' hue (Discover blue, Final settle plum). */
  stage?: 'discover' | 'settle';
}

/** Squares filled in the stage's hue: the first `round(busy)` of them, at most `threads`. */
export function CpuSquares(props: CpuSquaresProps): JSX.Element {
  const filled = () =>
    props.busy === null ? 0 : Math.min(props.threads, Math.max(0, Math.round(props.busy)));
  return (
    <span
      class="cala-compute__blocks"
      aria-hidden="true"
      data-filled={filled()}
      data-stage={props.stage ?? 'discover'}
    >
      <Index each={Array.from({ length: props.threads })}>
        {(_, i) => <i class="cala-compute__core" classList={{ 'is-busy': i < filled() }} />}
      </Index>
    </span>
  );
}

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
  const threads = () => cpuThreads(props.cores);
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
  const settling = () => props.cells.status()?.lookback?.settling === true;
  const running = () => {
    const st = displayState({
      status: s().status(),
      live: props.live === true,
      settling: settling(),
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
          <dt title={COMPUTER_TITLE}>Your computer</dt>
          <dd data-testid="compute-computer" title={COMPUTER_TITLE}>
            <Show when={threads()} fallback={<span>CPU threads not reported</span>}>
              {(n) => (
                <span class="cala-compute__threads" data-testid="compute-cores">
                  <CpuSquares
                    threads={n()}
                    busy={running() ? (busy()?.busy ?? null) : null}
                    stage={settling() ? 'settle' : 'discover'}
                  />
                  <span>
                    <span class="num">{n()}</span> CPU threads
                  </span>
                </span>
              )}
            </Show>
            <Show when={gpu()}>
              {(a) => (
                <>
                  {' · '}
                  <span data-testid="compute-gpu-name">{gpuName(a())}</span>
                </>
              )}
            </Show>
          </dd>
        </div>
        <Show when={gpu()?.found}>
          <div class="cala-compute__line">
            <dt title={GPU_JOBS_TITLE}>On the GPU</dt>
            <dd data-testid="compute-gpu-jobs" title={GPU_JOBS_TITLE}>
              {gpuJobsText(jobs())}
            </dd>
          </div>
        </Show>
      </dl>
      <SpeedControl pipeline={s()} cells={props.cells} live={props.live} fps={props.fps} />
      <Show when={props.workers}>
        <WorkerSquares pipeline={s()} cells={props.cells} live={props.live} cores={props.cores} />
      </Show>
    </section>
  );
}
