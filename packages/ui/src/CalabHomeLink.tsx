import type { JSX } from 'solid-js';
import { Icon } from './Icon.tsx';

/** The public CaLab site: the landing page when an app is not served from a CaLab site tree. */
export const CALAB_PUBLIC_URL = 'https://calab.miniscope.org/';

/** A release folder in a CaLab URL, as in /CaTune/v2.23.1/ (any `v` + digit, as the host accepts). */
const VERSION_SEGMENT = /^v\d/i;

/**
 * The URL of the CaLab landing page for an app page at `href` built with Vite base `baseUrl`.
 *
 * Every CaLab site keeps the landing page one folder above the app, past an optional release
 * folder: /CaTune/ and /CaTune/v2.23.1/ on calab.miniscope.org and its dev site (relative base
 * `./`), /CaLab/CaTune/ on GitHub Pages (absolute base). An app served at the root of its host,
 * as `npm run dev` and a plain `vite preview` serve it, has no landing page beside it, so it gets
 * {@link CALAB_PUBLIC_URL}. Same-site results are absolute paths, so the dev site links to its
 * own landing page.
 */
export function calabHomeUrl(href: string, baseUrl: string | undefined): string {
  const segments = new URL(baseUrl || '/', href).pathname.split('/').filter((s) => s !== '');
  if (segments.length > 0 && VERSION_SEGMENT.test(segments[segments.length - 1])) segments.pop();
  if (segments.length === 0) return CALAB_PUBLIC_URL;
  segments.pop();
  return segments.length === 0 ? '/' : `/${segments.join('/')}/`;
}

/** Props of {@link CalabHomeLink}. */
export interface CalabHomeLinkProps {
  /** Landing page URL; defaults to {@link calabHomeUrl} of the current page and Vite base. */
  href?: string;
}

/**
 * A small icon link to the CaLab landing page, for an app's header. A plain same-tab link, so an
 * app's `beforeunload` warning still guards unsaved work.
 */
export function CalabHomeLink(props: CalabHomeLinkProps): JSX.Element {
  const href = () => props.href ?? calabHomeUrl(window.location.href, import.meta.env.BASE_URL);
  return (
    <a class="calab-home-link" href={href()} aria-label="CaLab home" title="CaLab home">
      <Icon name="home" size={16} />
    </a>
  );
}
