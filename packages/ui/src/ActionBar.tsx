import { Show, type JSX } from 'solid-js';

export interface ActionBarProps {
  /** Accessible name of the bar (e.g. "Run"). */
  label: string;
  /** What the primary action will do, as short facts (chips, a small track): the left side. */
  summary?: JSX.Element;
  /**
   * Why the primary action is held, or a notice about it: visible text beside the actions (give
   * it an id and point the primary button's `aria-describedby` at it).
   */
  status?: JSX.Element;
  /** Secondary actions, before the primary one. */
  actions?: JSX.Element;
  /** The primary action: one `.btn-primary` button (add `.btn-large`). */
  primary: JSX.Element;
  /** A strip along the bar's top edge (e.g. a track of what will run). */
  accent?: JSX.Element;
  class?: string;
  testid?: string;
}

/**
 * The page's primary action, always on screen: a bar that sticks to the bottom of the viewport
 * while the page scrolls under it, and rests at the end of its container when the page is
 * scrolled to the end (so it never covers the last control). Left: what the action will do.
 * Right: why it is held (if it is), the secondary actions, then the primary one. Place it as the
 * last child of the page's scrolling column.
 */
export function ActionBar(p: ActionBarProps): JSX.Element {
  return (
    <div
      class={`action-bar${p.class ? ' ' + p.class : ''}`}
      role="region"
      aria-label={p.label}
      data-testid={p.testid}
    >
      <Show when={p.accent}>
        <div class="action-bar__accent">{p.accent}</div>
      </Show>
      <div class="action-bar__inner">
        <div class="action-bar__summary">{p.summary}</div>
        <div class="action-bar__end">
          <Show when={p.status}>
            <div class="action-bar__status">{p.status}</div>
          </Show>
          <div class="action-bar__actions">
            {p.actions}
            {p.primary}
          </div>
        </div>
      </div>
    </div>
  );
}
