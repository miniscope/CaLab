/**
 * The Sessions tab of a run over several sessions: per session, its activity, its own reading of
 * tau decay against the pooled kernel, the per-session check, its alpha ratio and its QC count;
 * below, tau decay by session start. Every axis is fixed (or fixed relative to the pooled kernel),
 * so a change between sessions or runs stays visible.
 */
import { For, Show, type JSX } from 'solid-js';
import { Meter, RangeBar } from '@calab/ui';
import type { SessionRow, SessionsSummary } from '../../lib/session-display.ts';
import { ACTIVITY_RANGE, ALPHA_RATIO_RANGE, TAU_RELATIVE_RANGE } from '../../lib/session-view.ts';
import { TauBySessionPlot } from './TauBySessionPlot.tsx';
import '../../styles/sessions.css';

const ms = (s: number) => `${Math.round(s * 1000)} ms`;

function flagTitle(r: SessionRow, flagZ: number | null): string {
  return (
    `Tau decay here differs from the other sessions' by more than ${flagZ ?? 3} standard errors ` +
    `(z ${r.z?.toFixed(1)}).`
  );
}

function SessionLine(p: { row: SessionRow; summary: SessionsSummary }): JSX.Element {
  const pooled = () => p.summary.pooledTauDecay;
  const rel = (v: number | null) => (v === null || !pooled() ? null : v / pooled()!);
  const band = (): [number, number] | null => {
    const s = p.summary.spread;
    const pd = pooled();
    return s === null || !pd ? null : [1 - s / pd, 1 + s / pd];
  };
  const whisker = () => {
    const t = p.row.tau;
    return t.median === null || t.spread === null
      ? { lo: null, hi: null }
      : { lo: rel(t.median - t.spread), hi: rel(t.median + t.spread) };
  };
  return (
    <div
      class="sessions__row"
      role="row"
      data-testid="session-row"
      data-flagged={p.row.flagged ? 'true' : undefined}
    >
      <span class="sessions__name" role="cell">
        <span class="sessions__swatch" style={{ background: p.row.color }} />
        <span title={p.row.ref}>{p.row.label}</span>
        <Show when={p.row.flagged}>
          <span
            class="sessions__flag"
            data-testid="session-flag"
            title={flagTitle(p.row, p.summary.flagZ)}
          >
            ⚑
          </span>
        </Show>
      </span>
      <span class="sessions__cell" role="cell">
        <Meter
          value={p.row.activity}
          {...ACTIVITY_RANGE}
          label={`Activity of ${p.row.label}, events per cell per minute`}
          format={(v) => v.toFixed(0)}
        />
        <span class="sessions__figure">{p.row.activity?.toFixed(0) ?? '–'}</span>
      </span>
      <span class="sessions__cell" role="cell">
        <RangeBar
          lo={whisker().lo}
          hi={whisker().hi}
          band={band()}
          reference={pooled() ? 1 : undefined}
          dots={[
            {
              value: rel(p.row.tau.median),
              color: p.row.color,
              hollow: p.row.flagged,
              title:
                p.row.tau.median === null
                  ? undefined
                  : `${ms(p.row.tau.median)} over ${p.row.tau.subsets} subsets`,
            },
          ]}
          {...TAU_RELATIVE_RANGE}
          label={`Tau decay of ${p.row.label} relative to the pooled kernel`}
          format={(v) => `${v.toFixed(2)}x`}
          testid="session-tau"
        />
        <span class="sessions__figure">
          {p.row.tau.median === null ? '–' : ms(p.row.tau.median)}
        </span>
        <span
          class="sessions__z"
          classList={{ 'sessions__z--flagged': p.row.flagged }}
          title="z of this session's tau decay against the other sessions'"
        >
          {p.row.z === null ? '' : `z ${p.row.z.toFixed(1)}`}
        </span>
      </span>
      <span class="sessions__cell" role="cell">
        <RangeBar
          lo={undefined}
          hi={undefined}
          reference={1}
          dots={[{ value: p.row.alphaRatio, color: p.row.color }]}
          {...ALPHA_RATIO_RANGE}
          label={`Alpha ratio of ${p.row.label}`}
          format={(v) => `x${v.toFixed(2)}`}
        />
        <span class="sessions__figure">
          {p.row.alphaRatio === null ? '–' : `×${p.row.alphaRatio.toFixed(2)}`}
        </span>
      </span>
      <span class="sessions__cell" role="cell">
        <Meter
          value={p.row.qcPass}
          min={0}
          max={Math.max(1, p.row.cells)}
          label={`Cells passing QC in ${p.row.label}`}
          format={(v) => `${v} of ${p.row.cells}`}
          size="sm"
        />
        <span class="sessions__figure">{p.row.qcPass}</span>
      </span>
    </div>
  );
}

/** The Sessions tab of readout `summary`; an empty state for a load of one session (null). */
export function SessionsPanel(p: { summary: SessionsSummary | null }): JSX.Element {
  return (
    <Show
      when={p.summary}
      fallback={<p class="sessions__empty">Load the sessions of a cala Joint run together.</p>}
    >
      {(s) => (
        <div class="sessions" data-testid="sessions-panel">
          <div class="sessions__table" role="table" aria-label="Sessions">
            <div class="sessions__row sessions__row--head" role="row">
              <span role="columnheader">Session</span>
              <span role="columnheader" title="Events per cell per minute, log axis 1 to 1000">
                Activity <span class="sessions__unit">/cell/min</span>
              </span>
              <span
                role="columnheader"
                title="Dot: the median of the session's subsets; bar: their spread. Dashed line and grey band: the pooled kernel and the spread of all subsets. Axis 0.5x to 1.5x the pooled value."
              >
                Tau decay <span class="sessions__unit">0.5× · pooled · 1.5×</span>
              </span>
              <span
                role="columnheader"
                title="Median over cells of the cell's alpha in this session over its own median alpha. Log axis x0.5 to x2."
              >
                Alpha ratio <span class="sessions__unit">×0.5 – ×2</span>
              </span>
              <span role="columnheader" title="Cells that pass cala's QC in this session">
                QC pass
              </span>
            </div>
            <For each={s().rows}>{(row) => <SessionLine row={row} summary={s()} />}</For>
          </div>
          <TauBySessionPlot summary={s()} />
        </div>
      )}
    </Show>
  );
}
