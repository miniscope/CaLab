import { For, Show, createSignal, onCleanup, type JSX } from 'solid-js';

/** One entry of a `Menu`. */
export interface MenuItem {
  label: string;
  onSelect: () => void;
  /** Why the entry cannot be chosen now; the entry is shown greyed with this as its hint. */
  disabled?: string | null;
  /** A line under the label saying what the entry does. */
  description?: string;
  testid?: string;
  /** Draw a thin rule above this entry (groups the list). */
  separatorBefore?: boolean;
}

export interface MenuProps {
  /** The button's text (`Actions`); a ▾ follows it. */
  label: string;
  items: readonly MenuItem[];
  /** Align the list to the button's right edge (for buttons at the right of a bar). */
  alignEnd?: boolean;
  class?: string;
  testid?: string;
}

/**
 * A button that opens a list of actions. Arrow keys move through the entries, Enter or a click
 * chooses one, Escape or a click outside closes the list and returns focus to the button. A
 * disabled entry stays in the list with its reason, so the user sees why it is not available.
 */
export function Menu(p: MenuProps): JSX.Element {
  const [open, setOpen] = createSignal(false);
  let root!: HTMLDivElement;
  let button!: HTMLButtonElement;
  const entries = () => Array.from(root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.focus();
  };
  const onDoc = (e: MouseEvent) => {
    if (open() && !root.contains(e.target as Node)) close(false);
  };
  document.addEventListener('mousedown', onDoc);
  onCleanup(() => document.removeEventListener('mousedown', onDoc));
  const toggle = () => {
    setOpen(!open());
    if (open()) queueMicrotask(() => entries()[0]?.focus());
  };
  const onKey = (e: KeyboardEvent) => {
    if (!open()) return;
    const list = entries();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      list[(i + step + list.length) % list.length]?.focus();
    }
  };
  return (
    <div
      ref={root}
      class={`menu${p.alignEnd ? ' menu--end' : ''}${p.class ? ' ' + p.class : ''}`}
      onKeyDown={onKey}
    >
      <button
        ref={button}
        type="button"
        class="btn-secondary btn-small menu__button"
        aria-haspopup="menu"
        aria-expanded={open()}
        data-testid={p.testid}
        onClick={toggle}
      >
        {p.label} ▾
      </button>
      <Show when={open()}>
        <div class="menu__list" role="menu" aria-label={p.label}>
          <For each={p.items}>
            {(item) => (
              <button
                type="button"
                role="menuitem"
                class={`menu__item${item.separatorBefore ? ' menu__item--separated' : ''}`}
                aria-disabled={item.disabled ? 'true' : undefined}
                title={item.disabled ?? undefined}
                data-testid={item.testid}
                onClick={() => {
                  if (item.disabled) return;
                  close(true);
                  item.onSelect();
                }}
              >
                <span>{item.label}</span>
                <Show when={item.description}>
                  <span class="menu__description">{item.description}</span>
                </Show>
                <Show when={item.disabled}>
                  <span class="menu__reason">{item.disabled}</span>
                </Show>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
