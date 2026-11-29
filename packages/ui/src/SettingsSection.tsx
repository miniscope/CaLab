import { Show, type JSX } from 'solid-js';
import { Icon, type IconName } from './Icon.tsx';

export interface SettingsSectionProps {
  title: string;
  /** Icon before the title (decorative: the title carries the meaning). */
  icon?: IconName;
  /** One line under the title: what the section decides. */
  summary?: JSX.Element;
  /** How many of the section's values are not at their default (0 or absent: no count). */
  changed?: number;
  /** Controls at the right of the header (never inside a collapsible section's summary). */
  aside?: JSX.Element;
  /**
   * Render as a `<details>` with the header as its one `<summary>`: for settings most users
   * leave alone. `open` is its state at mount.
   */
  collapsible?: boolean;
  open?: boolean;
  /** Spans the full width of a multi-column settings grid. */
  wide?: boolean;
  children: JSX.Element;
  class?: string;
  testid?: string;
}

/**
 * One group of settings as a card: a header (icon, title, the count of values that are not
 * defaults, a one-line summary) over its fields. Several sit in a `settings-grid`, which is two
 * columns on a wide page and one on a narrow one. Collapsible sections are a native `<details>`,
 * so they work from the keyboard and without script.
 */
export function SettingsSection(p: SettingsSectionProps): JSX.Element {
  const cls = () =>
    `settings-section${p.wide ? ' settings-section--wide' : ''}${p.class ? ' ' + p.class : ''}`;
  const head = () => (
    <>
      <span class="settings-section__title">
        <Show when={p.icon}>{(n) => <Icon name={n()} size={14} />}</Show>
        {p.title}
      </span>
      <Show when={(p.changed ?? 0) > 0}>
        <span
          class="settings-section__changed"
          title={`${p.changed} not at ${p.changed === 1 ? 'its default' : 'their defaults'}`}
        >
          {p.changed} set
        </span>
      </Show>
      <Show when={p.summary}>
        <span class="settings-section__summary">{p.summary}</span>
      </Show>
    </>
  );
  return (
    <Show
      when={p.collapsible}
      fallback={
        <section class={cls()} aria-label={p.title} data-testid={p.testid}>
          <header class="settings-section__head">
            {head()}
            <Show when={p.aside}>
              <span class="settings-section__aside">{p.aside}</span>
            </Show>
          </header>
          <div class="settings-section__body">{p.children}</div>
        </section>
      }
    >
      <details
        class={`${cls()} settings-section--collapsible`}
        open={p.open}
        data-testid={p.testid}
      >
        <summary class="settings-section__head">{head()}</summary>
        <div class="settings-section__body">{p.children}</div>
      </details>
    </Show>
  );
}
