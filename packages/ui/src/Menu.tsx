import {
  Index,
  Match,
  Show,
  Switch,
  createMemo,
  createSignal,
  onCleanup,
  type JSX,
} from 'solid-js';

/** An action: chosen once, closes the menu. */
export interface MenuItem {
  kind?: 'action';
  label: string;
  onSelect: () => void;
  /** Why the entry cannot be chosen now; the entry is shown greyed with this as its hint. */
  disabled?: string | null;
  /** A line under the label saying what the entry does. */
  description?: string;
  testid?: string;
  /** Keep the menu open after the action (a view setting such as "Show all"). */
  keepOpen?: boolean;
  /** Draw a thin rule above this entry (groups the list). */
  separatorBefore?: boolean;
}

/** Opens its entries in place, under a "‹ Back" row. Only one level deep: a category inside one is dropped. */
export interface MenuCategory {
  kind: 'category';
  label: string;
  items: readonly MenuEntry[];
  testid?: string;
}

/** One choice of several (a check mark on the chosen one). Applies at once; the menu stays open. */
export interface MenuOne {
  kind: 'one';
  label: string;
  checked: boolean;
  onSelect: () => void;
  disabled?: string | null;
  testid?: string;
}

/** One of several that can be on together (a checkbox). Applies at once; the menu stays open. */
export interface MenuMany {
  kind: 'many';
  label: string;
  checked: boolean;
  onToggle: (next: boolean) => void;
  disabled?: string | null;
  testid?: string;
}

/** A small heading over the entries that follow. */
export interface MenuHeader {
  kind: 'header';
  label: string;
}

export interface MenuSeparator {
  kind: 'separator';
}

export type MenuEntry = MenuItem | MenuCategory | MenuOne | MenuMany | MenuHeader | MenuSeparator;

export interface MenuProps {
  /** The button's text (`Actions`); a ▾ follows it. */
  label: string;
  items: readonly MenuEntry[];
  /** Align the list to the button's right edge (for buttons at the right of a bar). */
  alignEnd?: boolean;
  class?: string;
  testid?: string;
}

const isFocusable = (e: MenuEntry): boolean => e.kind !== 'header' && e.kind !== 'separator';

/**
 * A button that opens a list of actions. Arrow keys move through the entries, Enter, Space or a
 * click chooses one, Escape or a click outside closes the list and returns focus to the button. A
 * disabled entry stays in the list with its reason, so the user sees why it is not available.
 *
 * Opt-in extras: `category` entries open their own list in place under a "‹ Back" row (Escape also
 * goes back before it closes), `one` and `many` entries are choices that apply at once and keep the
 * menu open, `header` and `separator` entries group the list. A menu of plain actions behaves as before.
 */
export function Menu(p: MenuProps): JSX.Element {
  const [open, setOpen] = createSignal(false);
  /** The label of the category shown in place of the list, or null at the top level. */
  const [inside, setInside] = createSignal<string | null>(null);
  let root!: HTMLDivElement;
  let button!: HTMLButtonElement;
  const entries = () => Array.from(root.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]'));
  const focusAt = (i: number) => queueMicrotask(() => entries()[i]?.focus());
  const category = createMemo(() => {
    const label = inside();
    const c =
      label === null ? undefined : p.items.find((e) => e.kind === 'category' && e.label === label);
    return c && c.kind === 'category' ? c : null;
  });
  const shown = createMemo<readonly MenuEntry[]>(() => {
    const c = category();
    return c ? c.items.filter((e) => e.kind !== 'category') : p.items;
  });
  const scrolls = () =>
    p.items.some((e) => e.kind !== undefined && e.kind !== 'action' && e.kind !== 'separator');
  const close = (refocus: boolean) => {
    setOpen(false);
    setInside(null);
    if (refocus) button.focus();
  };
  const onDoc = (e: MouseEvent) => {
    if (open() && !root.contains(e.target as Node)) close(false);
  };
  document.addEventListener('mousedown', onDoc);
  onCleanup(() => document.removeEventListener('mousedown', onDoc));
  const toggle = () => {
    setOpen(!open());
    setInside(null);
    if (open()) focusAt(0);
  };
  const enter = (label: string) => {
    setInside(label);
    focusAt(1);
  };
  const back = () => {
    const label = inside();
    const index = p.items
      .filter(isFocusable)
      .findIndex((e) => e.kind === 'category' && e.label === label);
    setInside(null);
    focusAt(Math.max(0, index));
  };
  const onKey = (e: KeyboardEvent) => {
    if (!open()) return;
    const list = entries();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (inside() !== null) back();
      else close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      list[(i + step + list.length) % list.length]?.focus();
    }
  };
  const mark = (checked: boolean, box: boolean) => (
    <span class={`menu__mark${box ? ' menu__mark--box' : ''}`} aria-hidden="true">
      {checked ? '✓' : ''}
    </span>
  );
  const reason = (e: { disabled?: string | null }) => (
    <Show when={e.disabled}>
      <span class="menu__reason">{e.disabled}</span>
    </Show>
  );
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
        <div
          class={`menu__list${scrolls() ? ' menu__list--scroll' : ''}`}
          role="menu"
          aria-label={category()?.label ?? p.label}
        >
          <Show when={category()}>
            {(c) => (
              <>
                <button
                  type="button"
                  role="menuitem"
                  class="menu__item menu__item--back"
                  data-testid="menu-back"
                  onClick={back}
                >
                  ‹ Back
                </button>
                <div class="menu__header">{c().label}</div>
              </>
            )}
          </Show>
          <Index each={shown()}>
            {(entry) => (
              <Switch
                fallback={<ActionRow item={entry() as MenuItem} onChosen={() => close(true)} />}
              >
                <Match when={entry().kind === 'header'}>
                  <div class="menu__header">{(entry() as MenuHeader).label}</div>
                </Match>
                <Match when={entry().kind === 'separator'}>
                  <div class="menu__rule" role="separator" />
                </Match>
                <Match when={entry().kind === 'category'}>
                  <button
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    class="menu__item menu__item--option"
                    data-testid={(entry() as MenuCategory).testid}
                    onClick={() => enter((entry() as MenuCategory).label)}
                  >
                    <span class="menu__grow">{(entry() as MenuCategory).label}</span>
                    <span aria-hidden="true">›</span>
                  </button>
                </Match>
                <Match when={entry().kind === 'one'}>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={(entry() as MenuOne).checked}
                    aria-disabled={(entry() as MenuOne).disabled ? 'true' : undefined}
                    title={(entry() as MenuOne).disabled ?? undefined}
                    class="menu__item menu__item--option"
                    data-testid={(entry() as MenuOne).testid}
                    onClick={() => {
                      const o = entry() as MenuOne;
                      if (!o.disabled) o.onSelect();
                    }}
                  >
                    {mark((entry() as MenuOne).checked, false)}
                    <span class="menu__grow">{(entry() as MenuOne).label}</span>
                    {reason(entry() as MenuOne)}
                  </button>
                </Match>
                <Match when={entry().kind === 'many'}>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={(entry() as MenuMany).checked}
                    aria-disabled={(entry() as MenuMany).disabled ? 'true' : undefined}
                    title={(entry() as MenuMany).disabled ?? undefined}
                    class="menu__item menu__item--option"
                    data-testid={(entry() as MenuMany).testid}
                    onClick={() => {
                      const m = entry() as MenuMany;
                      if (!m.disabled) m.onToggle(!m.checked);
                    }}
                  >
                    {mark((entry() as MenuMany).checked, true)}
                    <span class="menu__grow">{(entry() as MenuMany).label}</span>
                    {reason(entry() as MenuMany)}
                  </button>
                </Match>
              </Switch>
            )}
          </Index>
        </div>
      </Show>
    </div>
  );
}

/** A plain action row: chosen once, then the menu closes. */
function ActionRow(p: { item: MenuItem; onChosen: () => void }): JSX.Element {
  return (
    <button
      type="button"
      role="menuitem"
      class={`menu__item${p.item.separatorBefore ? ' menu__item--separated' : ''}`}
      aria-disabled={p.item.disabled ? 'true' : undefined}
      title={p.item.disabled ?? undefined}
      data-testid={p.item.testid}
      onClick={() => {
        if (p.item.disabled) return;
        if (!p.item.keepOpen) p.onChosen();
        p.item.onSelect();
      }}
    >
      <span>{p.item.label}</span>
      <Show when={p.item.description}>
        <span class="menu__description">{p.item.description}</span>
      </Show>
      <Show when={p.item.disabled}>
        <span class="menu__reason">{p.item.disabled}</span>
      </Show>
    </button>
  );
}
