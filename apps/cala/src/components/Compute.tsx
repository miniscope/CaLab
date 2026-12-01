/**
 * The Compute tab: where the run's machine time goes, as four sections with one heading style.
 * Speed (the user-set budget, the tab's one control), Workers (the worker squares), Background
 * jobs (compress and history review, one row of figures each) and, folded, Time per frame. The
 * machine itself (CPU threads, GPU, Memory) is on the run rail (`MachineRow`), so the CPU thread
 * count appears here once, in the Workers heading.
 */
import { createSignal, For, Show, type JSX } from 'solid-js';
import { Icon } from '@calab/ui';
import type { CellStore } from '../lib/cell-store.ts';
import type { CompressStore } from '../lib/compress-store.ts';
import { compressRow, reviewRow, type JobFigure, type JobRow } from '../lib/compute-summary.ts';
import { parsePageFlags } from '../lib/page-flags.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import type { ReviewStore } from '../lib/review-store.ts';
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

/** A figure: the number in tabular ink, its unit in the secondary ink, a space between (so text reads "4 workers"). */
function Figure(p: { f: JobFigure }): JSX.Element {
  return (
    <span class="cala-jobs__fig">
      <Show when={p.f.value !== ''}>
        <span class="num">{p.f.value}</span>{' '}
      </Show>
      <span class="cala-jobs__unit">{p.f.unit}</span>
    </span>
  );
}

/** One background job: its name, then its figures (or its error, or what it waits for), its size at the end. */
function JobLine(p: {
  label: string;
  row: JobRow;
  error: string | null;
  testid: string;
}): JSX.Element {
  /** The error without a leading "<label>: ", which the row's name already says. */
  const error = () =>
    p.error !== null && p.error.startsWith(`${p.label}: `)
      ? p.error.slice(p.label.length + 2)
      : p.error;
  return (
    <div
      class="cala-jobs__row"
      classList={{ 'cala-jobs__row--error': p.error !== null }}
      data-testid={p.testid}
      title={p.error ?? (p.row.detail || undefined)}
    >
      <span class="cala-jobs__label">{p.label}</span>
      <Show
        when={p.error === null}
        fallback={
          <span class="cala-jobs__error">
            <Icon name="warning" size={12} />
            {error()}
          </span>
        }
      >
        <span class="cala-jobs__figs">
          <Show when={p.row.waiting}>{(w) => <span class="cala-jobs__unit">{w()}</span>}</Show>
          <For each={p.row.figures}>{(f) => <Figure f={f} />}</For>
        </span>
        <Show when={p.row.size}>{(size) => <Figure f={size()} />}</Show>
      </Show>
    </div>
  );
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
      <Show when={props.compress || props.review}>
        <section class="cala-run__section" aria-labelledby="compute-jobs">
          <h3 id="compute-jobs" class="cala-run__heading">
            Background jobs
          </h3>
          <div class="cala-jobs">
            <Show when={props.compress}>
              {(compress) => (
                <JobLine
                  label="Compress"
                  row={compressRow(compress().status(), compress().backfill())}
                  error={compress().error()}
                  testid="compress-readout"
                />
              )}
            </Show>
            <Show when={props.review}>
              {(review) => (
                <JobLine
                  label="History review"
                  row={reviewRow(
                    review().status(),
                    c().status()?.counters.reviewAdds ?? 0,
                    review().every,
                    props.compress?.status()?.window,
                  )}
                  error={review().error()}
                  testid="review-readout"
                />
              )}
            </Show>
          </div>
        </section>
      </Show>
      {/* `?debug`: who is doing what, once a second, as plain text (the worker squares show it as a grid). */}
      <Show when={DEBUG}>
        <pre class="cala-readout cala-run__line" data-testid="work-debug">
          {workText(s().work(), s().workFastMaxFps(), c().status()?.lookback?.csettle?.governor)}
          {'\n'}
          {s().floorLine() || 'floor: waiting for a status'}
        </pre>
      </Show>
      <details
        class="cala-run__section cala-compute__timing"
        data-testid="compute-timing"
        onToggle={(e) => setTiming(e.currentTarget.open)}
      >
        <summary class="cala-run__heading">Time per frame</summary>
        <Show when={timing()}>
          <TimingPanel store={s()} cells={c()} />
        </Show>
      </details>
    </section>
  );
}
