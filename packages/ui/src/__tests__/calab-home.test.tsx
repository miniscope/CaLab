import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import { AppHeaderBrand } from '../AppHeaderBrand.tsx';
import { CALAB_PUBLIC_URL, CalabHomeLink, calabHomeUrl } from '../CalabHomeLink.tsx';
import { CompactHeader } from '../CompactHeader.tsx';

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

describe('CalabHomeLink in the headers', () => {
  let dispose: (() => void) | undefined;
  afterEach(() => {
    dispose?.();
    dispose = undefined;
    document.body.replaceChildren();
  });
  const mount = (ui: () => ReturnType<typeof CompactHeader>): HTMLElement => {
    const host = document.createElement('div');
    document.body.append(host);
    dispose = render(ui, host);
    return host;
  };

  it('is a labelled same-tab link, keyboard reachable', () => {
    const host = mount(() => <CalabHomeLink href="/CaLab/" />);
    const a = host.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('/CaLab/');
    expect(a.getAttribute('aria-label')).toBe('CaLab home');
    expect(a.getAttribute('title')).toBe('CaLab home');
    expect(a.hasAttribute('target')).toBe(false);
    a.focus();
    expect(document.activeElement).toBe(a);
  });

  it('sits before the title in CompactHeader, beside the brand button', () => {
    const host = mount(() => (
      <CompactHeader title="App" version="CaLab v1.2.3" onBrandClick={() => {}} />
    ));
    const header = host.querySelector('.compact-header')!;
    expect(header.firstElementChild!.classList.contains('calab-home-link')).toBe(true);
    // The test page is served at the root, so the link goes to the public site.
    expect(header.querySelector('.calab-home-link')!.getAttribute('href')).toBe(CALAB_PUBLIC_URL);
    expect(header.querySelector('.compact-header__brand-button')!.textContent).toBe('App');
    expect(header.querySelector('.compact-header__version')!.textContent).toBe('CaLab v1.2.3');
  });

  it('sits before the title and version in AppHeaderBrand', () => {
    const host = mount(() => <AppHeaderBrand title="App" version="CaLab dev" />);
    const brand = host.querySelector('.app-header__brand')!;
    expect(brand.firstElementChild!.classList.contains('calab-home-link')).toBe(true);
    expect(brand.querySelector('h1.app-header__title')!.textContent).toBe('App');
    expect(brand.querySelector('.app-header__version')!.textContent).toBe('CaLab dev');
  });
});
