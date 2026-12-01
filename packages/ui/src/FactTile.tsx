import { Show, type JSX } from 'solid-js';
import { Icon } from './Icon.tsx';
import { STATUS_ICON, type StatusTone } from './tones.ts';

export interface FactTileProps {
  /** What the fact is (`Frame rate`). */
  label: string;
  /** The fact; absent or null draws the grey "not known" dash. */
  value?: JSX.Element;
  /** A line under it: the fact's source, a second unit, a qualifier (`assumed`). */
  note?: JSX.Element;
  /** A status on the note (its icon comes with it): e.g. warning for an assumed value. */
  tone?: StatusTone;
  /** A visual under the note (a bar on a declared range, a segmented bar). */
  children?: JSX.Element;
  title?: string;
  testid?: string;
}

/**
 * A static fact about the data or the setup: a small label, the value as a figure, and a note
 * that says where the value comes from. For figures that do not change while the page is open
 * (`MetricTile` is the one for live series). An unknown value is a grey dash, never a guess.
 */
export function FactTile(p: FactTileProps): JSX.Element {
  const known = () => p.value !== undefined && p.value !== null && p.value !== '';
  return (
    <div class="fact-tile" title={p.title} data-testid={p.testid}>
      <span class="fact-tile__label">{p.label}</span>
      <span class="fact-tile__value" classList={{ 'fact-tile__value--unknown': !known() }}>
        {known() ? p.value : '—'}
      </span>
      <Show when={p.note}>
        <span class="fact-tile__note" classList={{ [`fact-tile__note--${p.tone}`]: !!p.tone }}>
          <Show when={p.tone}>{(t) => <Icon name={STATUS_ICON[t()]} size={12} />}</Show>
          {p.note}
        </span>
      </Show>
      {p.children}
    </div>
  );
}
