import type { Component, JSX } from 'solid-js';
import { HelpTip } from '@calab/ui';

/**
 * The app's help marker: a small "i" that opens its text on hover or focus and keeps it open
 * after a click. The wrapper anchors the popover under the marker.
 */
export const Help: Component<{ label: string; children: JSX.Element }> = (p) => (
  <span class="help-anchor">
    <HelpTip variant="info" label={p.label}>
      {p.children}
    </HelpTip>
  </span>
);
