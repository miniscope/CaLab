import type { JSX } from 'solid-js';
import { CalabHomeLink } from './CalabHomeLink.tsx';

/** Props of {@link AppHeaderBrand}. */
export interface AppHeaderBrandProps {
  title: string;
  /** Shown under the title, as `CaLab <version>` (`import.meta.env.VITE_APP_VERSION || 'dev'`). */
  version: string;
}

/**
 * The title block of a start screen's large `.app-header`: the CaLab home link, then the app's
 * name (`h1.app-header__title`) with the version under it. The start-screen counterpart of
 * `CompactHeader`'s brand.
 */
export function AppHeaderBrand(props: AppHeaderBrandProps): JSX.Element {
  return (
    <div class="app-header__brand">
      <CalabHomeLink />
      <div>
        <h1 class="app-header__title">{props.title}</h1>
        <span class="app-header__version">{props.version}</span>
      </div>
    </div>
  );
}
