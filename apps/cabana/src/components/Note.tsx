import type { JSX } from 'solid-js';

/** A neutral sentence (no status): what a view shows when there is nothing to report. */
export function Note(p: { children: JSX.Element }): JSX.Element {
  return <p class="note">{p.children}</p>;
}
