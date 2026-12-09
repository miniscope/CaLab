import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import type { AdminView } from '../lib/types.ts';

const store = vi.hoisted(() => ({ view: null as null | (() => AdminView), set: vi.fn() }));
vi.mock('../lib/admin-store.ts', () => {
  const [view, setView] = createSignal<AdminView>('overview');
  store.view = view;
  return {
    activeView: view,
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

  it('has Shares and Labs tabs and keeps the old donations as Legacy donations', () => {
    document.body.appendChild(el);
    dispose = render(() => <NavBar />, el);
    const labels = Array.from(el.querySelectorAll('button')).map((b) => b.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Shares', 'Labs', 'Legacy donations']));
    expect(labels).not.toContain('Donations');
    const legacy = Array.from(el.querySelectorAll('button')).find(
      (b) => b.textContent === 'Legacy donations',
    )!;
    legacy.click();
    expect(store.set).toHaveBeenCalledWith('donations');
    expect(legacy.getAttribute('aria-current')).toBe('page');
  });

  it('routes #/shares, #/labs and the old #/donations', () => {
    expect(parseHash('#/shares').view).toBe('shares');
    expect(parseHash('#/labs').view).toBe('labs');
    expect(parseHash('#/donations').view).toBe('donations');
  });
});
