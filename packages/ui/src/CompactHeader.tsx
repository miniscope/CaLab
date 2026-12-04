import type { JSX } from 'solid-js';
import { Show } from 'solid-js';
import { CalabHomeLink } from './CalabHomeLink.tsx';

/** Props of {@link CompactHeader}. */
export interface CompactHeaderProps {
  title: string;
  /** Shown under the title, as `CaLab <version>` (`import.meta.env.VITE_APP_VERSION || 'dev'`). */
  version?: string;
  info?: JSX.Element;
  actions?: JSX.Element;
  'data-tutorial'?: string;
  /** Makes the title a button (back to the app's start). */
  onBrandClick?: () => void;
}

/**
 * An app's thin title bar: a link to the CaLab landing page, the title with the version under it,
 * then the app's facts and actions.
 */
export function CompactHeader(props: CompactHeaderProps): JSX.Element {
  return (
    <header class="compact-header" data-tutorial={props['data-tutorial']}>
      <CalabHomeLink />
      <div class="compact-header__brand">
        <Show
          when={props.onBrandClick}
          fallback={<h1 class="compact-header__title">{props.title}</h1>}
        >
          <h1 class="compact-header__title">
            <button
              type="button"
              class="compact-header__brand-button"
              onClick={() => props.onBrandClick?.()}
            >
              {props.title}
            </button>
          </h1>
        </Show>
        <Show when={props.version}>
          <span class="compact-header__version">{props.version}</span>
        </Show>
      </div>
      <Show when={props.info}>
        <div class="compact-header__info">{props.info}</div>
      </Show>
      <Show when={props.actions}>
        <div class="compact-header__actions">{props.actions}</div>
      </Show>
    </header>
  );
}
