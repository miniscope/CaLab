/**
 * The worker squares of the Compute block: one 28 px square per worker (a browser thread), like
 * a CPU monitor. A square fills from the bottom with one colour per job, each as tall as that
 * job's share of the worker's last second; the busy percent sits under the square, not on the
 * fill. The squares follow the work readings (about once a second). The layout arithmetic is in
 * `lib/work-display.ts` (tested).
 */
import { createMemo, Index, Show, untrack, type JSX } from 'solid-js';
import { HelpTip, Icon, Legend, type LegendItem } from '@calab/ui';
import type { CellStore } from '../lib/cell-store.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { workersOnThreads } from '../lib/compute-summary.ts';
import {
  squareWork,
  WORK_KIND_LABELS,
  WORK_KINDS,
  type SquareKind,
  type WorkByKind,
} from '../lib/work-meter.ts';
import {
  BG_SETTLE_HATCH,
  displayState,
  gridGroups,
  IDLE_COLOR,
  KIND_COLOR,
  rowAriaLabel,
  rowBusy,
  sideKindsShown,
  squareStack,
  squareTitle,
  stoppedLookbackRows,
} from '../lib/work-display.ts';

/**
 * Fill of a work kind: its colour, except Background settle, which is hatched so it differs
 * from Final settle by more than lightness. In SVG the hatch is the `cala-work-hatch` pattern
 * the time strip defines.
 */
export function kindFill(k: SquareKind, target: 'html' | 'svg'): string {
  if (k !== 'bgSettle') return KIND_COLOR[k];
  return target === 'svg' ? 'url(#cala-work-hatch)' : BG_SETTLE_HATCH;
}

/** The legend of the work kinds (the squares and the time strip's work row share it). */
export const KIND_LEGEND: LegendItem[] = [
  ...WORK_KINDS.map((k): LegendItem => ({
    label: WORK_KIND_LABELS[k],
    color: KIND_COLOR[k],
    hatched: k === 'bgSettle',
  })),
  { label: WORK_KIND_LABELS.spare, color: IDLE_COLOR },
];

/** The squares' legend: Discover's kinds, then the side kinds that have squares in `by`, then Idle. */
export function squareLegend(by: WorkByKind | null): LegendItem[] {
  const side = sideKindsShown(by);
  if (side.length === 0) return KIND_LEGEND;
  return [
    ...KIND_LEGEND.slice(0, -1),
    ...side.map((k): LegendItem => ({ label: WORK_KIND_LABELS[k], color: KIND_COLOR[k] })),
    KIND_LEGEND[KIND_LEGEND.length - 1],
  ];
}

export interface WorkerSquaresProps {
  pipeline: PipelineStore;
  cells: CellStore;
  live?: boolean;
  /** CPU threads as the browser reports them, for the heading (undefined: not reported). */
  cores?: number;
}

/** The Compute tab's Workers section: heading with the worker and CPU thread counts, the squares, their legend. */
export function WorkerSquares(props: WorkerSquaresProps): JSX.Element {
  const s = () => props.pipeline;
  const lb = () => props.cells.status()?.lookback;
  const state = () =>
    displayState({
      status: s().status(),
      live: props.live === true,
      settling: lb()?.settling === true,
    });
  // Paused: the squares keep their last values (the workers go quiet, which is not a reading).
  let lastBy: WorkByKind | null = null;
  const by = createMemo(() => {
    const r = s().work();
    if (untrack(() => s().status()) === 'paused' && lastBy) return lastBy;
    lastBy = r ? squareWork(r) : null;
    return lastBy;
  });
  const groups = () => gridGroups(by());
  const wholeStopped = () => lb()?.error !== undefined;
  const stoppedFlags = createMemo(() =>
    stoppedLookbackRows(by()?.workers ?? [], s().work()?.lookback.capacity, wholeStopped()),
  );
  const dim = () => state() === 'paused' || state() === 'done';

  return (
    <section
      class="cala-work cala-run__section"
      classList={{ 'cala-work--dim': dim(), 'cala-work--idle': state() === 'idle' }}
      aria-labelledby="work-title"
      data-testid="work-display"
      data-state={state()}
    >
      <div class="cala-work__head">
        <h3 id="work-title" class="cala-run__heading">
          Workers
        </h3>
        <Show when={by()}>
          {(b) => (
            <span class="cala-work__count" data-testid="work-count">
              {workersOnThreads(b().count, props.cores)}
            </span>
          )}
        </Show>
        <HelpTip label="About the worker squares" testid="work-help" popClass="cala-work__help">
          <p>
            cala splits its work over workers (browser threads) that run side by side. There can be
            more workers than CPU threads: the system shares the threads out, and many workers wait
            for work most of the time.
          </p>
          <p data-testid="work-caption">
            Each square is one worker. It fills from the bottom with one colour per job, each as
            tall as that job's share of the last second; the figure under it is how busy the worker
            was over that second (100: the whole second). Hover a square for its split. The compress
            and review squares appear when the run compresses its frames or reviews its history.
            Extract is not shown: it runs after Discover, on its own.
          </p>
          <p>
            Only cala's own workers are measured: a browser cannot read the whole machine's CPU load
            or the GPU's utilisation, so other programs' load and GPU work do not show here.
          </p>
        </HelpTip>
      </div>
      <div class="cala-work__cores" data-testid="work-grid">
        <Index each={groups()}>
          {(g) => (
            <div class="cala-work__group">
              <span class="cala-work__group-label">{g().label}</span>
              <div class="cala-work__squares">
                <Index each={g().squares}>
                  {(sq) => {
                    const stopped = () => stoppedFlags()[sq().index] === true;
                    const busyPct = () => Math.round(100 * rowBusy(sq().row));
                    return (
                      <div
                        class="cala-work__cell"
                        role="img"
                        aria-label={
                          stopped() ? `${sq().label}: stopped` : rowAriaLabel(sq().label, sq().row)
                        }
                        title={
                          stopped()
                            ? `${sq().label}: stopped (see the console).`
                            : squareTitle(sq().label, sq().row)
                        }
                        data-testid="work-square"
                        data-state={stopped() ? 'stopped' : busyPct() > 0 ? 'busy' : 'idle'}
                      >
                        <span
                          class="cala-work__sq"
                          classList={{ 'cala-work__sq--stopped': stopped() }}
                        >
                          <Show when={!stopped()}>
                            <span class="cala-work__fill">
                              <Index each={squareStack(sq().row)}>
                                {(seg) => (
                                  <i
                                    data-kind={seg().kind}
                                    style={{
                                      height: `${seg().pct}%`,
                                      background: kindFill(seg().kind, 'html'),
                                    }}
                                  />
                                )}
                              </Index>
                            </span>
                          </Show>
                        </span>
                        <span class="cala-work__pct num" data-testid="work-square-pct">
                          <Show when={!stopped()} fallback={<Icon name="cross" size={11} />}>
                            {busyPct()}
                          </Show>
                        </span>
                      </div>
                    );
                  }}
                </Index>
              </div>
            </div>
          )}
        </Index>
        <Show when={groups().length === 0}>
          <p class="cala-work__empty">The workers show once a run starts.</p>
        </Show>
      </div>
      <Legend
        items={squareLegend(by())}
        label="Jobs"
        class="cala-work__legend"
        testid="work-legend"
      />
    </section>
  );
}
