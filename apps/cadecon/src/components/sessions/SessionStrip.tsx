/**
 * A strip of session blocks above a time axis, each as wide as its frames, with the session's
 * colour, name and flag. Drawn only for a run over several sessions.
 */
import { For, Show, type JSX } from 'solid-js';
import type { SessionsSummary } from '../../lib/session-display.ts';
import '../../styles/sessions.css';

/** Props of `SessionStrip`. */
export interface SessionStripProps {
  /** The run's session readout; null draws nothing (a load of one session). */
  summary: SessionsSummary | null;
  /** Insets (CSS px) that line the strip up with the plot area below it. */
  insetLeft?: number;
  insetRight?: number;
}

/** The session strip of readout `summary` (nothing for a load of one session). */
export function SessionStrip(p: SessionStripProps): JSX.Element {
  return (
    <Show when={p.summary}>
      {(s) => (
        <div
          class="session-strip"
          data-testid="session-strip"
          style={{
            'padding-left': `${p.insetLeft ?? 0}px`,
            'padding-right': `${p.insetRight ?? 0}px`,
          }}
        >
          <For each={s().rows}>
            {(row) => (
              <div
                class="session-strip__block"
                style={{ flex: `${row.frames} 1 0`, '--block-color': row.color }}
                title={`${row.ref}${row.minutes !== null ? `, ${row.minutes.toFixed(1)} min` : ''}`}
              >
                <span>{row.label}</span>
                <Show when={row.flagged}>
                  <span class="session-strip__flag" aria-label="flagged">
                    ⚑
                  </span>
                </Show>
              </div>
            )}
          </For>
        </div>
      )}
    </Show>
  );
}
