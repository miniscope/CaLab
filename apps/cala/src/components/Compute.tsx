/**
 * The Compute tab: where the run's machine time goes. The Speed control (the user-set budget),
 * the worker squares, the compress and history-review lines, and, folded, the time per frame.
 * The machine itself (CPU threads, GPU, Memory) is on the run rail (`MachineRow`).
 */
import { createSignal, Show, type JSX } from 'solid-js';
import type { CellStore } from '../lib/cell-store.ts';
import { compressReadout, type CompressStore } from '../lib/compress-store.ts';
import { parsePageFlags } from '../lib/page-flags.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { reviewReadout, type ReviewStore } from '../lib/review-store.ts';
import { workText } from '../lib/work-meter.ts';
import { SpeedControl } from './SpeedControl.tsx';
import { TimingPanel } from './TimingPanel.tsx';
import { WorkerSquares } from './WorkDisplay.tsx';

/** `?debug` is in the URL (read once). */
const DEBUG = typeof window !== 'undefined' && parsePageFlags(window.location.search).debug;

export interface ComputeProps {
  pipeline: PipelineStore;
  cells: CellStore;
  live?: boolean;
  /** Frame rate of the recording or stream, Hz (0 when unknown). */
  fps: number;
  /** CPU threads as the browser reports them (`navigator.hardwareConcurrency`; undefined: not reported). */
  cores?: number;
  /** Present when the run compresses its frames. */
  compress?: CompressStore;
  /** Present when the run reviews its compressed history. */
  review?: ReviewStore;
}

/** The Compute tab (see the module comment). Mounted for the whole run: the Speed control's pin acts on the pipeline. */
export function Compute(props: ComputeProps): JSX.Element {
  const s = () => props.pipeline;
  const c = () => props.cells;
  /** The time-per-frame fold: its rows are drawn only while it is open. */
  const [timing, setTiming] = createSignal(false);
  return (
    <section class="cala-compute" aria-label="Compute" data-testid="compute">
      <SpeedControl pipeline={s()} cells={c()} live={props.live} fps={props.fps} />
      <WorkerSquares pipeline={s()} cells={c()} live={props.live} cores={props.cores} />
      <div class="cala-run__footer">
        <Show when={props.compress}>
          {(compress) => (
            <span class="cala-muted" data-testid="compress-readout">
              {compress().error() ?? compressReadout(compress().status(), compress().backfill())}
            </span>
          )}
        </Show>
        <Show when={props.review}>
          {(review) => (
            <span
              class="cala-muted"
              data-testid="review-readout"
              title="History review: cells the slow loop missed, looked for in the compressed history."
            >
              {review().error() ??
                reviewReadout(
                  review().status(),
                  c().status()?.counters.reviewAdds ?? 0,
                  review().every,
                )}
            </span>
          )}
        </Show>
      </div>
      {/* `?debug`: who is doing what, once a second, as plain text (the worker squares show it as a grid). */}
      <Show when={DEBUG}>
        <pre class="cala-readout cala-run__line" data-testid="work-debug">
          {workText(s().work(), s().workFastMaxFps(), c().status()?.lookback?.csettle?.governor)}
          {'\n'}
          {s().floorLine() || 'floor: waiting for a status'}
        </pre>
      </Show>
      <details
        class="cala-compute__timing"
        data-testid="compute-timing"
        onToggle={(e) => setTiming(e.currentTarget.open)}
      >
        <summary>Time per frame</summary>
        <Show when={timing()}>
          <TimingPanel store={s()} cells={c()} />
        </Show>
      </details>
    </section>
  );
}
