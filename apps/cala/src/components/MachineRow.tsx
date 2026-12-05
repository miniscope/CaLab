/**
 * The run rail's machine block, two fixed lines: the CPU threads as squares filled with cala's
 * busy workers, and Memory; then the GPU and one chip per cala job that runs on it.
 */
import { createSignal, Index, onMount, Show, type JSX } from 'solid-js';
import { Icon, Meter, MeterRow } from '@calab/ui';
import type { CompressStore } from '../lib/compress-store.ts';
import { cpuThreads, gpuJobs, gpuName, type GpuAdapterView } from '../lib/compute-summary.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { formatBytes, RAIL_MEMORY_MAX } from '../lib/rail-view.ts';
import { gpuAdapterInfo } from '../lib/run-provenance.ts';

/** Above this many CPU threads the squares give way to one meter with the same figure. */
export const MAX_SQUARES = 32;

/** Chip text and tooltip for where motion correction runs. */
const MOTION_BACKEND = {
  webgpu: ['motion correction', 'Motion prefilter and warp run on the GPU (WebGPU).'],
  'wasm-off': ['motion on the CPU', 'WebGPU turned off with ?gpu=0.'],
  'wasm-faster': [
    'motion on the CPU',
    'Timed against WebGPU at the start of Discover, the CPU was faster in this browser (?gpu=1 keeps the GPU).',
  ],
  'wasm-unavailable': [
    'motion on the CPU',
    'WebGPU is not available in this browser (or cannot run these settings).',
  ],
  'wasm-failed': [
    'motion on the CPU',
    'WebGPU failed during the run; continued on the CPU. See the console.',
  ],
} as const;

/** Tooltip of the CPU line. */
const CPU_TITLE =
  'CPU threads: the logical processors the browser reports (navigator.hardwareConcurrency); cala sizes its worker pools from this number. ' +
  "Filled squares: cala's busy workers over the last second, their busy shares added up, against your CPU threads. " +
  "A browser cannot read other programs' load or the GPU's utilisation, so only cala's own workers are measured.";

/** Tooltip of the GPU line. */
const GPU_TITLE =
  'The WebGPU adapter cala asks for (high-performance); the browser may hide its vendor and architecture. ' +
  "Chips: cala's jobs on the GPU this run. Everything else runs on the CPU threads.";

/** Tooltip of the Memory meter. */
const MEMORY_TITLE =
  'WebAssembly memory summed over the page and its workers, sampled every 2 s. ' +
  'Its limits: it is not the tab’s whole footprint (worker JavaScript heaps, ' +
  'transferred buffers and GPU memory are not visible to the page), and WebAssembly ' +
  'memory never shrinks during a run, so it shows the high-water mark. ' +
  'Fixed range 0 to 4 GB (one WebAssembly instance can address at most 4 GB).';

/** The stage whose workers fill the squares: their hue. */
export type BusyStage = 'discover' | 'settle' | 'extract';

export interface CpuSquaresProps {
  /** CPU threads: one square each (whole count, at least 1). */
  threads: number;
  /** cala's busy workers; null when no stage runs. */
  busy: number | null;
  /** The stage whose workers are busy: the filled squares' hue (default Discover). */
  stage?: BusyStage;
}

/** Squares filled in the stage's hue: the first `round(busy)` of them, at most `threads`. */
export function CpuSquares(props: CpuSquaresProps): JSX.Element {
  const filled = () =>
    props.busy === null ? 0 : Math.min(props.threads, Math.max(0, Math.round(props.busy)));
  return (
    <span
      class="cala-machine__cores"
      aria-hidden="true"
      data-filled={filled()}
      data-stage={props.stage ?? 'discover'}
    >
      <Index each={Array.from({ length: props.threads })}>
        {(_, i) => <i class="cala-machine__core" classList={{ 'is-busy': i < filled() }} />}
      </Index>
    </span>
  );
}

export interface MachineRowProps {
  pipeline: PipelineStore;
  /** CPU threads as the browser reports them (undefined: not reported). */
  cores?: number;
  /** cala's busy workers, sampled with the rail (null: no stage runs). */
  busy: number | null;
  /** The running stage (its hue fills the squares); null: none. */
  stage: BusyStage | null;
  /** WebAssembly memory in bytes, sampled with the rail (0: not measured). */
  memory: number;
  /** Present when the run compresses its frames: its GPU route. */
  compress?: CompressStore;
}

/** The machine block (see the module comment). */
export function MachineRow(props: MachineRowProps): JSX.Element {
  const threads = () => cpuThreads(props.cores);
  const [gpu, setGpu] = createSignal<GpuAdapterView | null>(null);
  onMount(() => {
    void gpuAdapterInfo().then(setGpu);
  });
  const motion = () => {
    const b = props.pipeline.motionBackend();
    return b ? { key: b, text: MOTION_BACKEND[b][0], title: MOTION_BACKEND[b][1] } : null;
  };
  /** cala's jobs on the GPU besides motion (motion has its own chip, which says where it runs). */
  const others = () => {
    if (!props.pipeline.motionBackend()) return [];
    return gpuJobs({
      motionBackend: null,
      compressBackend: props.compress?.status()?.backend,
    });
  };
  const busyText = () => {
    const n = threads();
    const b = props.busy;
    if (b === null) return 'idle';
    return n === null ? `${b.toFixed(1)} busy` : `${b.toFixed(1)} of ${n} busy`;
  };
  return (
    <div class="cala-machine" data-testid="compute-machine">
      <div class="cala-machine__line">
        <span class="cala-machine__name" title={CPU_TITLE}>
          CPU
        </span>
        <span class="cala-machine__cpu" title={CPU_TITLE}>
          <Show
            when={threads()}
            fallback={<span class="cala-fig__dash">threads not reported</span>}
          >
            {(n) => (
              <span class="cala-machine__threads" data-testid="compute-cores" data-threads={n()}>
                <Show
                  when={n() <= MAX_SQUARES}
                  fallback={
                    <Meter
                      value={props.busy}
                      min={0}
                      max={n()}
                      tone={props.stage ?? 'discover'}
                      size="sm"
                      label="CPU threads busy"
                      format={(v) => `${v.toFixed(1)} of ${n()} threads busy`}
                    />
                  }
                >
                  <CpuSquares threads={n()} busy={props.busy} stage={props.stage ?? undefined} />
                </Show>
              </span>
            )}
          </Show>
          <span class="cala-machine__busy num" data-testid="work-busy">
            {busyText()}
          </span>
        </span>
        <div class="cala-machine__memory" title={MEMORY_TITLE} data-testid="run-rail-memory">
          <MeterRow
            label="Memory"
            value={props.memory > 0 ? props.memory : null}
            min={0}
            max={RAIL_MEMORY_MAX}
            format={formatBytes}
            size="sm"
          />
          <Icon name="info" size={14} class="cala-rail__info" />
        </div>
      </div>
      <div class="cala-machine__line" title={GPU_TITLE}>
        <span class="cala-machine__name">GPU</span>
        <span class="cala-machine__gpu">
          <Show when={gpu()} fallback={<span class="cala-fig__dash">–</span>}>
            {(a) => (
              <span class="cala-machine__gpu-name" data-testid="compute-gpu-name">
                {gpuName(a())}
              </span>
            )}
          </Show>
          <span class="cala-machine__jobs" data-testid="compute-gpu-jobs">
            <Show when={motion()}>
              {(m) => (
                <span
                  class="cala-machine__chip"
                  classList={{
                    'cala-machine__chip--cpu': m().key !== 'webgpu',
                    'cala-machine__chip--warning': m().key === 'wasm-failed',
                  }}
                  data-testid="motion-backend"
                  data-backend={m().key}
                  title={m().title}
                >
                  <Show when={m().key === 'wasm-failed'}>
                    <Icon name="warning" size={12} />
                  </Show>
                  {m().text}
                </span>
              )}
            </Show>
            <Index each={others()}>
              {(job) => <span class="cala-machine__chip">{job()}</span>}
            </Index>
          </span>
        </span>
      </div>
    </div>
  );
}
