import type { Component } from 'solid-js';
import { Show } from 'solid-js';

/**
 * A tick box at the bottom of a pop-up's right column that previews going back (to the original
 * data, or to the project's defaults) without changing anything: the change takes effect only
 * with Actions > Apply changes, and unticking returns to the current draft.
 */
export const PreviewTick: Component<{
  label: string;
  /** What the tick previews, for the note under the box ("the original data"). */
  previews: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  /** Why the box cannot be ticked; it is shown under the box. */
  disabled?: string | null;
  testid: string;
}> = (p) => (
  <div class="qc-item__preview" data-testid={`${p.testid}-box`}>
    <label>
      <input
        type="checkbox"
        checked={p.checked}
        disabled={!!p.disabled}
        data-testid={p.testid}
        onChange={(e) => p.onChange(e.currentTarget.checked)}
      />{' '}
      {p.label}
    </label>
    <p class="qc-item__note">
      <Show when={p.disabled} fallback={`Previews ${p.previews}; applies with Apply changes.`}>
        {p.disabled}
      </Show>
    </p>
  </div>
);
