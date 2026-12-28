import type { Component } from 'solid-js';
import { For, Show } from 'solid-js';
import { legendItems, plotRows } from '../lib/behavior-rows.ts';
import { setShown } from '../lib/viz-display.ts';
import { prepared } from '../lib/project-store.ts';

/**
 * One checkbox and color swatch per trace and row of the behavior and position plot. It is bound
 * to the same state as Actions > Display settings, so either one shows and hides a row.
 */
export const BehaviorLegend: Component = () => {
  const items = () => legendItems(plotRows(prepared()));
  return (
    <Show when={items().length > 0}>
      <ul class="behavior-legend" data-testid="behavior-legend" aria-label="Legend">
        <For each={items()}>
          {(item) => (
            <li>
              <label class="behavior-legend__item">
                <input
                  type="checkbox"
                  checked={item.checked}
                  data-testid={`legend-${item.key}`}
                  onChange={(e) => setShown([item.key], e.currentTarget.checked)}
                />
                <span
                  class="behavior-legend__swatch"
                  style={{ background: item.color }}
                  aria-hidden="true"
                />
                {item.title}
              </label>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
};
