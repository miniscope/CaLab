import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot, createSignal, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { BackToCalab, CALAB_PUBLIC_URL, calabHomeUrl } from '../BackToCalab.tsx';
import { CompactHeader } from '../CompactHeader.tsx';
import { LEAVE_MESSAGE, atRisk, confirmLeave, useLeaveGuard } from '../leave-guard.ts';

describe('calabHomeUrl', () => {
  it('finds the landing page above the app on calab.miniscope.org and its dev site (base ./)', () => {
    expect(calabHomeUrl('https://calab.miniscope.org/CaTune/', './')).toBe('/');
    expect(calabHomeUrl('https://calab.miniscope.org/CaTune/index.html', './')).toBe('/');
    expect(calabHomeUrl('https://calab.miniscope.org/CaTune/?x=1#y', './')).toBe('/');
    expect(calabHomeUrl('https://calab.miniscope.org/CaTune/v2.23.1/', './')).toBe('/');
    expect(calabHomeUrl('https://calab.miniscope.org/Cala/v2.24.0/index.html', './')).toBe('/');
    expect(calabHomeUrl('https://dev.calab.miniscope.org/CaBaNA/', './')).toBe('/');
  });

  it('uses the parent of an absolute base (GitHub Pages, the e2e site)', () => {
    expect(calabHomeUrl('https://x.github.io/CaLab/CaTune/', '/CaLab/CaTune/')).toBe('/CaLab/');
    expect(calabHomeUrl('http://127.0.0.1:4173/CaLab/Admin/#users', '/CaLab/Admin/')).toBe(
      '/CaLab/',
    );
    expect(calabHomeUrl('http://localhost:4173/CaDecon/', '/CaDecon/')).toBe('/');
  });

  it('falls back to the public site for an app served at the root (npm run dev)', () => {
    expect(calabHomeUrl('http://localhost:5173/', '/')).toBe(CALAB_PUBLIC_URL);
    expect(calabHomeUrl('http://localhost:5173/?debug', undefined)).toBe(CALAB_PUBLIC_URL);
    expect(calabHomeUrl('http://localhost:5173/index.html', './')).toBe(CALAB_PUBLIC_URL);
  });
});

/** Register a guard in its own root; returns its signal and the dispose. */
function guard() {
  const [risk, setRisk] = createSignal(false);
  const dispose = createRoot((d) => {
    useLeaveGuard(risk);
    return d;
  });
  return { setRisk, dispose };
}

const fireBeforeUnload = (): Event => {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e;
};

describe('leave guards', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks nothing while nothing is at risk, then one question for anything at risk', () => {
    const a = guard();
    const b = guard();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(atRisk()).toBe(false);
    expect(confirmLeave()).toBe(true);
    expect(fireBeforeUnload().defaultPrevented).toBe(false);
    expect(confirm).not.toHaveBeenCalled();

    b.setRisk(true);
    expect(atRisk()).toBe(true);
    expect(confirmLeave()).toBe(false);
    expect(confirm).toHaveBeenCalledWith(LEAVE_MESSAGE);
    expect(fireBeforeUnload().defaultPrevented).toBe(true);
    confirm.mockReturnValue(true);
    expect(confirmLeave()).toBe(true);

    // `only` asks about one check alone.
    expect(atRisk(() => false)).toBe(false);

    b.dispose();
    expect(atRisk()).toBe(false);
    a.dispose();
    expect(fireBeforeUnload().defaultPrevented).toBe(false);
  });
});

describe('headers', () => {
  let dispose: (() => void) | undefined;
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });
  const mount = (ui: () => JSX.Element): HTMLElement => {
    const host = document.createElement('div');
    document.body.append(host);
    dispose = render(ui, host);
    return host;
  };

  it('Back to CaLab is a same-tab link that asks first only while something is at stake', () => {
    const host = mount(() => <BackToCalab href="/CaLab/" />);
    const a = host.querySelector('a')!;
    expect(a.textContent).toBe('Back to CaLab');
    expect(a.getAttribute('href')).toBe('/CaLab/');
    expect(a.hasAttribute('target')).toBe(false);

    // Idle: the browser follows the link (jsdom only records that it was not prevented).
    const idle = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    a.dispatchEvent(idle);
    expect(idle.defaultPrevented).toBe(false);

    // Something at risk and the user says no: the page stays.
    const g = guard();
    g.setRisk(true);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const busy = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    a.dispatchEvent(busy);
    expect(busy.defaultPrevented).toBe(true);
    expect(confirm).toHaveBeenCalledWith(LEAVE_MESSAGE);

    // A new-tab click leaves nothing behind, so it never asks.
    confirm.mockClear();
    const newTab = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    a.dispatchEvent(newTab);
    expect(newTab.defaultPrevented).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    g.dispose();
  });

  it('CompactHeader: title button back to start with its tooltip, Back to CaLab last', () => {
    const start = vi.fn();
    const host = mount(() => (
      <CompactHeader
        title="App"
        version="CaLab v1.2.3"
        onBrandClick={start}
        actions={<button type="button">Act</button>}
      />
    ));
    const brand = host.querySelector<HTMLButtonElement>('.compact-header__brand-button')!;
    expect(brand.getAttribute('title')).toBe('Back to App start');
    brand.click();
    expect(start).toHaveBeenCalledOnce();
    expect(host.querySelector('.compact-header__version')!.textContent).toBe('CaLab v1.2.3');
    const actions = host.querySelector('.compact-header__actions')!;
    expect(actions.lastElementChild!.textContent).toBe('Back to CaLab');
    // The test page is served at the root, so the link goes to the public site.
    expect(actions.lastElementChild!.getAttribute('href')).toBe(CALAB_PUBLIC_URL);
  });

  it('CompactHeader without actions still has Back to CaLab, and an own brand tooltip', () => {
    const host = mount(() => (
      <CompactHeader title="App" onBrandClick={() => {}} brandTitle="Back to the project" />
    ));
    expect(host.querySelector('.compact-header__brand-button')!.getAttribute('title')).toBe(
      'Back to the project',
    );
    expect(host.querySelector('.compact-header__actions .back-to-calab')).not.toBeNull();
  });
});
