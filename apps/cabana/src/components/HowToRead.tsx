import type { Component, JSX } from 'solid-js';

/** "How to read this plot": the figure's explanation, closed until the user opens it. */
export const HowToRead: Component<{ children: JSX.Element }> = (p) => (
  <details class="how-to-read" data-testid="how-to-read">
    <summary>How to read this plot</summary>
    <div class="how-to-read__body">{p.children}</div>
  </details>
);
