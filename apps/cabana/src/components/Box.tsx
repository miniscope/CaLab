import type { Component, JSX } from 'solid-js';
import { Show } from 'solid-js';
import { HelpTip } from '@calab/ui';

/**
 * A boxed card with a header row: the title, its help, status pills and the box's actions, then
 * a one-line summary and the body. Every page of the app is built from these.
 */
export const Box: Component<{
  title: string;
  help?: string;
  /** Status pills after the title (`QcPill`, chips). */
  pills?: JSX.Element;
  /** Controls at the right of the header row. */
  actions?: JSX.Element;
  /** One line under the header (counts, what the box shows). */
  summary?: JSX.Element;
  class?: string;
  testid?: string;
  children?: JSX.Element;
}> = (p) => (
  <section class={`cabana-box${p.class ? ' ' + p.class : ''}`} data-testid={p.testid}>
    <header class="cabana-box__head">
      <h3 class="cabana-box__title">{p.title}</h3>
      <Show when={p.help}>{(h) => <HelpTip label={`About ${p.title}`}>{h()}</HelpTip>}</Show>
      <Show when={p.pills}>
        <span class="cabana-box__pills">{p.pills}</span>
      </Show>
      <Show when={p.actions}>
        <span class="cabana-box__actions">{p.actions}</span>
      </Show>
    </header>
    <Show when={p.summary}>
      <p class="cabana-box__summary">{p.summary}</p>
    </Show>
    <Show when={p.children}>
      <div class="cabana-box__body">{p.children}</div>
    </Show>
  </section>
);
