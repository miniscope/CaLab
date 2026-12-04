/**
 * Tau decay by session start: each session's median over its subsets (a dot, hollow when the
 * session is flagged) with its subsets' spread, against the pooled kernel and the spread of all
 * subsets. The y axis is fixed at 0.5x to 1.5x the pooled value and labelled in those units; x is
 * the true start time when every start is known.
 */
import { createMemo, For, Show, type JSX } from 'solid-js';
import type { SessionsSummary } from '../../lib/session-display.ts';
import {
  TAU_RELATIVE_RANGE,
  sessionAxisPositions,
  sessionStartLabels,
} from '../../lib/session-view.ts';

const W = 560;
const H = 132;
const M = { left: 46, right: 16, top: 10, bottom: 26 };
const PLOT_W = W - M.left - M.right;
const PLOT_H = H - M.top - M.bottom;
const Y_TICKS = [0.5, 0.75, 1, 1.25, 1.5];

const ms = (s: number) => `${Math.round(s * 1000)}`;

/** Tau decay of each session of `summary` by its start. */
export function TauBySessionPlot(p: { summary: SessionsSummary }): JSX.Element {
  const pooled = () => p.summary.pooledTauDecay;
  const x = createMemo(() => {
    const starts = p.summary.rows.map((r) => r.start);
    const { pos, byTime } = sessionAxisPositions(starts);
    const labels = byTime ? sessionStartLabels(starts) : p.summary.rows.map((r) => r.label);
    // Inset so the first and last dots and labels do not touch the frame.
    return pos.map((t, k) => ({ x: M.left + 24 + t * (PLOT_W - 48), label: labels[k] ?? '' }));
  });
  /** y of a tau decay `v` (seconds), clamped to the axis. */
  const y = (v: number) => {
    const r = (v / pooled()!) as number;
    const t = (r - TAU_RELATIVE_RANGE.min) / (TAU_RELATIVE_RANGE.max - TAU_RELATIVE_RANGE.min);
    return M.top + (1 - Math.min(1, Math.max(0, t))) * PLOT_H;
  };
  return (
    <div class="sessions__drift">
      <div class="sessions__drift-head">
        <span class="sessions__drift-title">Tau decay by session start</span>
        <Show when={pooled()}>
          {(pd) => (
            <span class="sessions__stats" data-testid="sessions-stats">
              <span>
                pooled <strong>{ms(pd())}</strong> ms
              </span>
              <Show when={p.summary.spread !== null}>
                <span title="1.4826 × MAD of every subset's tau decay">
                  spread <strong>{ms(p.summary.spread!)}</strong> ms
                </span>
              </Show>
              <Show when={p.summary.se !== null}>
                <span title="Standard error of the pooled median">
                  SE <strong>{ms(p.summary.se!)}</strong> ms
                </span>
              </Show>
              <span>
                <strong>{p.summary.subsets}</strong> subsets
              </span>
            </span>
          )}
        </Show>
      </div>
      <Show
        when={pooled()}
        fallback={
          <p class="sessions__empty">
            Each session's tau decay appears once the run fits a kernel.
          </p>
        }
      >
        <svg
          class="sessions__drift-plot"
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="Tau decay of each session by its start, against the pooled kernel"
        >
          <Show when={p.summary.spread !== null}>
            <rect
              class="sessions__drift-band"
              x={M.left}
              width={PLOT_W}
              y={y(pooled()! + p.summary.spread!)}
              height={Math.max(
                0,
                y(pooled()! - p.summary.spread!) - y(pooled()! + p.summary.spread!),
              )}
            />
          </Show>
          <For each={Y_TICKS}>
            {(r) => (
              <g>
                <line
                  class={r === 1 ? 'sessions__drift-pooled' : 'sessions__drift-grid'}
                  x1={M.left}
                  x2={M.left + PLOT_W}
                  y1={y(r * pooled()!)}
                  y2={y(r * pooled()!)}
                />
                <text
                  class="sessions__drift-tick"
                  x={M.left - 6}
                  y={y(r * pooled()!) + 3}
                  text-anchor="end"
                >
                  {r === 0.75 || r === 1.25 ? '' : `${r}×`}
                </text>
              </g>
            )}
          </For>
          <text
            class="sessions__drift-tick"
            x={10}
            y={M.top + PLOT_H / 2}
            transform={`rotate(-90 10 ${M.top + PLOT_H / 2})`}
            text-anchor="middle"
          >
            × pooled
          </text>
          <For each={p.summary.rows}>
            {(row, k) => (
              <g data-testid="drift-point">
                <text class="sessions__drift-tick" x={x()[k()].x} y={H - 8} text-anchor="middle">
                  {x()[k()].label}
                </text>
                <Show when={row.tau.median !== null}>
                  <Show when={row.tau.spread !== null}>
                    <line
                      class="sessions__drift-whisker"
                      x1={x()[k()].x}
                      x2={x()[k()].x}
                      y1={y(row.tau.median! - row.tau.spread!)}
                      y2={y(row.tau.median! + row.tau.spread!)}
                    />
                  </Show>
                  <circle
                    cx={x()[k()].x}
                    cy={y(row.tau.median!)}
                    r={4.5}
                    fill={row.flagged ? 'var(--surface)' : row.color}
                    stroke={row.color}
                    stroke-width={2}
                  >
                    <title>
                      {row.label}: {ms(row.tau.median!)} ms over {row.tau.subsets} subsets
                    </title>
                  </circle>
                </Show>
              </g>
            )}
          </For>
        </svg>
      </Show>
    </div>
  );
}
