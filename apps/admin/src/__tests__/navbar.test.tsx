import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { ADMIN_VIEWS, type AdminView } from '../lib/types.ts';

const store = vi.hoisted(() => ({
  view: null as null | (() => AdminView),
  set: vi.fn(),
  setAllowed: null as unknown as (v: readonly AdminView[]) => void,
}));
vi.mock('../lib/admin-store.ts', () => {
  const [view, setView] = createSignal<AdminView>('overview');
  const [allowed, setAllowed] = createSignal<readonly AdminView[]>([]);
  store.view = view;
  store.setAllowed = setAllowed;
  return {
    activeView: view,
    allowedViews: allowed,
    setActiveView: (v: AdminView) => {
      store.set(v);
      setView(v);
    },
  };
});

import { NavBar } from '../components/NavBar.tsx';
import { parseHash } from '../lib/filters.ts';

describe('NavBar', () => {
  let dispose: () => void = () => {};
  const el = document.createElement('div');
  afterEach(() => {
    dispose();
    el.remove();
  });

  it('shows an admin of the donation project alone only its two tabs', () => {
    store.setAllowed(['shares', 'donations']);
    document.body.appendChild(el);
    dispose = render(() => <NavBar />, el);
    const labels = Array.from(el.querySelectorAll('button')).map((b) => b.textContent);
    expect(labels).toEqual(['Shares', 'Legacy donations']);
  });

  it('has a Shares tab, no Labs tab, and keeps the old donations as Legacy donations', () => {
    store.setAllowed(ADMIN_VIEWS);
    document.body.appendChild(el);
    dispose = render(() => <NavBar />, el);
    const labels = Array.from(el.querySelectorAll('button')).map((b) => b.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Shares', 'Legacy donations']));
    expect(labels).not.toContain('Labs');
    expect(labels).not.toContain('Donations');
    const legacy = Array.from(el.querySelectorAll('button')).find(
      (b) => b.textContent === 'Legacy donations',
    )!;
    legacy.click();
    expect(store.set).toHaveBeenCalledWith('donations');
    expect(legacy.getAttribute('aria-current')).toBe('page');
  });

  it('routes #/shares and the old #/donations, not #/labs', () => {
    expect(parseHash('#/shares').view).toBe('shares');
    expect(parseHash('#/labs').view).not.toBe('labs');
    expect(parseHash('#/donations').view).toBe('donations');
  });
});
