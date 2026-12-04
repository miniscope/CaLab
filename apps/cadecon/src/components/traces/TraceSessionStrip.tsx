/**
 * The inspected cell's readout over the sessions of a joint run: its one spike size, the session
 * that set it (the one holding its busiest frame), and its alpha in each session over its own
 * median on a fixed x0.5 to x2 axis. Shown only for a final-pass result over several sessions.
 */
import { Show, type JSX } from 'solid-js';
import { RangeBar } from '@calab/ui';
import type { TraceResultEntry } from '../../lib/iteration-store.ts';
import type { SessionsSummary } from '../../lib/session-display.ts';
import { ALPHA_RATIO_RANGE, cellAlphaRatios } from '../../lib/session-view.ts';
import '../../styles/sessions.css';

/** The session readout of cell result `result` (nothing unless it is a final pass over the sessions of `summary`). */
export function TraceSessionStrip(p: {
  result: TraceResultEntry | null;
  summary: SessionsSummary | null;
}): JSX.Element {
  const view = () => {
    const s = p.summary;
    const r = p.result;
    if (!s || !r || !r.sessions || r.sessions.length !== s.rows.length) return null;
    const ratios = cellAlphaRatios(r);
    return {
      size: r.spikeSize ?? null,
      setBy: r.sizeSession != null ? (s.rows[r.sizeSession] ?? null) : null,
      dots: s.rows.map((row, k) => ({
        value: ratios[k],
        color: row.color,
        title:
          ratios[k] === null
            ? `${row.label}: not solved`
            : `${row.label}: ×${ratios[k]!.toFixed(2)}`,
      })),
    };
  };
  return (
    <Show when={view()}>
      {(v) => (
        <div class="trace-sessions" data-testid="trace-sessions">
          <span title="Fluorescence of one spike, in trace units: one value for the cell over all its sessions">
            spike size <strong>{v().size === null ? '–' : v().size!.toPrecision(3)}</strong>
          </span>
          <Show when={v().setBy}>
            {(row) => (
              <span
                class="trace-sessions__set"
                title="The session holding the cell's busiest frame, which sets the size"
              >
                set in
                <span class="sessions__swatch" style={{ background: row().color }} />
                {row().label}
              </span>
            )}
          </Show>
          <span class="trace-sessions__alpha">
            alpha by session
            <RangeBar
              lo={undefined}
              hi={undefined}
              reference={1}
              dots={v().dots}
              {...ALPHA_RATIO_RANGE}
              label="Alpha by session over the cell's median"
              format={(x) => `x${x.toFixed(2)}`}
              testid="trace-alpha-by-session"
            />
            <span class="sessions__unit">×0.5 – ×2</span>
          </span>
        </div>
      )}
    </Show>
  );
}
