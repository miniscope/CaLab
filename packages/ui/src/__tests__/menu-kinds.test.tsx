import { describe, it, expect, afterEach, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal, type JSX } from 'solid-js';
import { Dialog } from '../Dialog.tsx';
import { Menu, type MenuEntry } from '../Menu.tsx';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function mount(fn: () => JSX.Element): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(fn, host);
  return host;
}

const key = (k: string, target: EventTarget = document) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const tick = () => new Promise((r) => setTimeout(r, 0));
const rows = (host: ParentNode) =>
  Array.from(host.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
const labels = (host: ParentNode) => rows(host).map((r) => r.textContent?.trim());

async function open(host: ParentNode) {
  host.querySelector<HTMLButtonElement>('[data-testid="m"]')!.click();
  await tick();
}

describe('Menu entry kinds', () => {
  it('opens categories in place under Back, two deep at most', async () => {
    const host = mount(() => (
      <Menu
        label="Actions"
        testid="m"
        items={[
          { label: 'Review', onSelect: () => {} },
          {
            kind: 'category',
            label: 'Display settings',
            items: [
              { kind: 'header', label: 'Show' },
              { kind: 'many', label: 'x', checked: true, onToggle: () => {} },
              {
                kind: 'category',
                label: 'Inner',
                items: [
                  { kind: 'one', label: 'y', checked: false, onSelect: () => {} },
                  { kind: 'category', label: 'Too deep', items: [] },
                ],
              },
            ],
          },
        ]}
      />
    ));
    await open(host);
    expect(labels(host)).toEqual(['Review', 'Display settings›']);
    rows(host)[1].click();
    await tick();
    expect(labels(host)).toEqual(['‹ Back', '✓x', 'Inner›']);
    expect(host.querySelector('.menu__header')?.textContent).toBe('Display settings');
    rows(host)[2].click();
    await tick();
    // A third level is dropped.
    expect(labels(host)).toEqual(['‹ Back', 'y']);
    host.querySelector<HTMLElement>('[data-testid="menu-back"]')!.click();
    await tick();
    expect(labels(host)).toEqual(['‹ Back', '✓x', 'Inner›']);
    expect(document.activeElement).toBe(rows(host)[2]);
    host.querySelector<HTMLElement>('[data-testid="menu-back"]')!.click();
    await tick();
    expect(labels(host)).toEqual(['Review', 'Display settings›']);
  });

  it('one and many apply at once, keep the menu open and keep focus', async () => {
    let lastMode = 'a';
    let lastOn = false;
    const [mode, setMode] = createSignal('a');
    const [on, setOn] = createSignal(false);
    const host = mount(() => (
      <Menu
        label="Actions"
        testid="m"
        items={[
          {
            kind: 'category',
            label: 'View',
            items: [
              {
                kind: 'one',
                label: 'A',
                checked: mode() === 'a',
                onSelect: () => setMode((lastMode = 'a')),
              },
              {
                kind: 'one',
                label: 'B',
                checked: mode() === 'b',
                onSelect: () => setMode((lastMode = 'b')),
              },
              { kind: 'many', label: 'C', checked: on(), onToggle: (v) => setOn((lastOn = v)) },
            ],
          },
        ]}
      />
    ));
    await open(host);
    rows(host)[0].click();
    await tick();
    const [, a, b, c] = rows(host);
    expect(a.getAttribute('aria-checked')).toBe('true');
    b.click();
    await tick();
    expect(lastMode).toBe('b');
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    expect(rows(host)[1].getAttribute('aria-checked')).toBe('false');
    expect(rows(host)[2].getAttribute('aria-checked')).toBe('true');
    c.focus();
    c.click();
    await tick();
    expect(lastOn).toBe(true);
    expect(rows(host)[3].getAttribute('aria-checked')).toBe('true');
    // The same element stays focused after the toggle.
    expect(document.activeElement).toBe(rows(host)[3]);
  });

  it('a disabled choice shows its reason and does nothing', async () => {
    const pick = vi.fn();
    const host = mount(() => (
      <Menu
        label="Actions"
        testid="m"
        items={[
          {
            kind: 'category',
            label: 'View',
            items: [
              { kind: 'one', label: 'T', checked: false, onSelect: pick, disabled: 'Needs X' },
            ],
          },
        ]}
      />
    ));
    await open(host);
    rows(host)[0].click();
    await tick();
    rows(host)[1].click();
    expect(pick).not.toHaveBeenCalled();
    expect(host.querySelector('.menu__reason')?.textContent).toBe('Needs X');
  });

  it('Escape goes Back from a category, then closes without closing the parent dialog', async () => {
    const onClose = vi.fn();
    mount(() => (
      <Dialog title="Box" onClose={onClose}>
        <Menu
          label="Actions"
          testid="m"
          items={[
            {
              kind: 'category',
              label: 'View',
              items: [{ kind: 'many', label: 'C', checked: false, onToggle: () => {} }],
            },
          ]}
        />
      </Dialog>
    ));
    await open(document);
    rows(document)[0].click();
    await tick();
    key('Escape', rows(document)[1]);
    await tick();
    expect(labels(document)).toEqual(['View›']);
    key('Escape', rows(document)[0]);
    await tick();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('moves with the arrow keys over headers and separators', async () => {
    const host = mount(() => (
      <Menu
        label="Actions"
        testid="m"
        items={[
          { kind: 'header', label: 'Show' },
          { kind: 'many', label: 'A', checked: false, onToggle: () => {} },
          { kind: 'separator' },
          { kind: 'many', label: 'B', checked: false, onToggle: () => {} },
        ]}
      />
    ));
    await open(host);
    const [a, b] = rows(host);
    expect(document.activeElement).toBe(a);
    key('ArrowDown', a);
    expect(document.activeElement).toBe(b);
    expect(host.querySelector('[role="separator"]')).not.toBeNull();
  });

  it('a menu of plain actions is unchanged: no scroll class, closes on choose', async () => {
    const go = vi.fn();
    const items: MenuEntry[] = [{ label: 'Go', onSelect: go }];
    const host = mount(() => <Menu label="Actions" testid="m" items={items} />);
    await open(host);
    expect(host.querySelector('.menu__list--scroll')).toBeNull();
    rows(host)[0].click();
    expect(go).toHaveBeenCalledTimes(1);
    await tick();
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it('an action marked keepOpen leaves the menu open', async () => {
    const go = vi.fn();
    const host = mount(() => (
      <Menu
        label="Actions"
        testid="m"
        items={[{ label: 'Show all', onSelect: go, keepOpen: true }]}
      />
    ));
    await open(host);
    rows(host)[0].click();
    await tick();
    expect(go).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
  });
});
