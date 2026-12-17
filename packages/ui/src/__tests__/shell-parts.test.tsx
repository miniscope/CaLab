import { describe, it, expect, afterEach, vi } from 'vitest';
import { render } from 'solid-js/web';
import { Show, createSignal } from 'solid-js';
import { Dialog } from '../Dialog.tsx';
import { Drawer } from '../Drawer.tsx';
import { Menu } from '../Menu.tsx';
import { StepNav } from '../StepNav.tsx';
import { Badge } from '../Badge.tsx';
import { CompactHeader } from '../CompactHeader.tsx';
import { toneColor, toneTint } from '../tones.ts';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function mount(fn: () => import('solid-js').JSX.Element): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(fn, host);
  return host;
}

const key = (k: string, target: EventTarget = document) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

describe('Dialog', () => {
  it('moves focus in, closes on Escape and returns focus to the opener', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const [open, setOpen] = createSignal(true);
    const onClose = vi.fn(() => setOpen(false));
    mount(() => (
      <Show when={open()}>
        <Dialog
          title="Checks"
          tone="qc"
          chips={<i data-testid="chip" />}
          onClose={onClose}
          testid="dlg"
        >
          <p>body</p>
        </Dialog>
      </Show>
    ));
    const dlg = document.querySelector('[role="dialog"]')!;
    expect(dlg.getAttribute('aria-label')).toBe('Checks');
    expect(dlg.className).toContain('dialog--qc');
    expect(document.activeElement?.getAttribute('data-testid')).toBe('dlg-close');
    key('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('leaves a draft unapplied when closed by the scrim, and only the top dialog takes Escape', () => {
    const apply = vi.fn();
    const outer = vi.fn();
    const inner = vi.fn();
    const [innerOpen, setInnerOpen] = createSignal(true);
    mount(() => (
      <Dialog
        title="Outer"
        onClose={outer}
        nav={<span>nav</span>}
        aside={<span>aside</span>}
        note="n"
        footer={<button onClick={apply}>Apply</button>}
        size="wide"
      >
        <Show when={innerOpen()}>
          <Dialog title="Inner" onClose={() => (inner(), setInnerOpen(false))}>
            <p>inner</p>
          </Dialog>
        </Show>
      </Dialog>
    ));
    key('Escape');
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    (document.querySelector('.dialog-scrim') as HTMLElement).click();
    expect(outer).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
    (document.querySelector('.dialog') as HTMLElement).click();
    expect(outer).toHaveBeenCalledTimes(1);
  });
});

describe('Drawer', () => {
  it('focuses its close button and closes on Escape and the scrim', () => {
    const onClose = vi.fn();
    mount(() => (
      <Drawer title="Changes" onClose={onClose}>
        <p>x</p>
      </Drawer>
    ));
    expect(document.activeElement?.textContent).toBe('Close');
    key('Escape');
    (document.querySelector('.drawer-scrim') as HTMLElement).click();
    (document.querySelector('.drawer') as HTMLElement).click();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('closeIcon opt-in', () => {
  it('shows a × named Close in Dialog and Drawer, and keeps the testid', () => {
    const onClose = vi.fn();
    mount(() => (
      <>
        <Dialog title="D" testid="d" closeIcon onClose={onClose}>
          <p>x</p>
        </Dialog>
        <Drawer title="W" closeIcon onClose={onClose}>
          <p>x</p>
        </Drawer>
      </>
    ));
    const x = document.querySelector<HTMLButtonElement>('[data-testid="d-close"]')!;
    expect(x.textContent).toBe('×');
    expect(x.getAttribute('aria-label')).toBe('Close');
    expect(x.title).toBe('Close');
    const dx = document.querySelector<HTMLButtonElement>('.drawer__head button')!;
    expect(dx.getAttribute('aria-label')).toBe('Close');
    dx.click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Menu', () => {
  it('draws a rule above an entry marked separatorBefore', async () => {
    const host = mount(() => (
      <Menu
        label="Actions"
        testid="s"
        items={[
          { label: 'A', onSelect: () => {} },
          { label: 'B', onSelect: () => {}, separatorBefore: true },
        ]}
      />
    ));
    host.querySelector<HTMLButtonElement>('[data-testid="s"]')!.click();
    await Promise.resolve();
    const items = host.querySelectorAll('[role="menuitem"]');
    expect(items[0].classList.contains('menu__item--separated')).toBe(false);
    expect(items[1].classList.contains('menu__item--separated')).toBe(true);
  });

  it('opens, moves with the arrow keys, chooses an entry and shows a disabled reason', async () => {
    const a = vi.fn();
    const b = vi.fn();
    const host = mount(() => (
      <Menu
        label="Actions"
        testid="m"
        alignEnd
        items={[
          { label: 'First', onSelect: a, testid: 'm-a' },
          { label: 'Second', onSelect: b, disabled: 'Needs a run' },
        ]}
      />
    ));
    const button = host.querySelector<HTMLButtonElement>('[data-testid="m"]')!;
    expect(button.textContent).toContain('Actions');
    button.click();
    await Promise.resolve();
    const items = host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    expect(items).toHaveLength(2);
    expect(document.activeElement).toBe(items[0]);
    key('ArrowDown', items[0]);
    expect(document.activeElement).toBe(items[1]);
    key('ArrowUp', items[1]);
    expect(document.activeElement).toBe(items[0]);
    expect(items[1].getAttribute('aria-disabled')).toBe('true');
    expect(items[1].textContent).toContain('Needs a run');
    items[1].click();
    expect(b).not.toHaveBeenCalled();
    items[0].click();
    expect(a).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(button);
    button.click();
    key('Escape', host.querySelector('[role="menuitem"]')!);
    expect(host.querySelector('[role="menu"]')).toBeNull();
    button.click();
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });
});

describe('StepNav', () => {
  it('numbers the steps, marks the active one and says why a step is closed', () => {
    const onSelect = vi.fn();
    const host = mount(() => (
      <StepNav
        label="Steps"
        active="viz"
        onSelect={onSelect}
        items={[
          { id: 'project', label: 'Project', status: 'mouse1', numbered: false, testid: 's-p' },
          { id: 'setup', label: 'Data setup', status: 'Complete', testid: 's-1' },
          { id: 'viz', label: 'Data visualization', status: '0 of 4 reviewed', testid: 's-2' },
          { id: 'results', label: 'Results', disabled: 'Open a session first', testid: 's-3' },
        ]}
      />
    ));
    const q = (id: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
    expect(q('s-p').querySelector('.step-nav__num')).toBeNull();
    expect(q('s-1').textContent).toBe('1Data setupComplete');
    expect(q('s-2').getAttribute('aria-current')).toBe('step');
    expect(q('s-3').disabled).toBe(true);
    expect(q('s-3').textContent).toContain('Open a session first');
    q('s-1').click();
    expect(onSelect).toHaveBeenCalledWith('setup');
  });
});

describe('Badge and CompactHeader options', () => {
  it('renders a clickable, mono and prep badge, and a brand button', () => {
    const click = vi.fn();
    const home = vi.fn();
    const host = mount(() => (
      <>
        <Badge tone="prep" mono onClick={click} testid="b">
          Preprocess
        </Badge>
        <Badge testid="plain">plain</Badge>
        <CompactHeader title="App" onBrandClick={home} />
      </>
    ));
    const b = host.querySelector<HTMLElement>('[data-testid="b"]')!;
    expect(b.tagName).toBe('BUTTON');
    expect(b.className).toContain('badge--prep');
    expect(b.className).toContain('badge--mono');
    b.click();
    expect(click).toHaveBeenCalled();
    expect(host.querySelector('[data-testid="plain"]')!.tagName).toBe('SPAN');
    host.querySelector<HTMLButtonElement>('.compact-header__brand-button')!.click();
    expect(home).toHaveBeenCalled();
    expect(toneColor('prep')).toBe('var(--review-prep)');
    expect(toneTint('prep')).toBe('var(--review-prep-tint)');
  });
});
