import type { JSX } from 'solid-js';
import { Show } from 'solid-js';
import { BackToCalab } from './BackToCalab.tsx';

/** Props of {@link CompactHeader}. */
export interface CompactHeaderProps {
  title: string;
  /** Shown under the title, as `CaLab <version>` (`import.meta.env.VITE_APP_VERSION || 'dev'`). */
  version?: string;
  info?: JSX.Element;
  actions?: JSX.Element;
  'data-tutorial'?: string;
  /**
   * Makes the title a button back to the app's start screen, keeping what is loaded. The app asks
   * `confirmLeave()` (`leave-guard.ts`) first when going back stops or drops work.
   */
  onBrandClick?: () => void;
  /** Tooltip of the title button; defaults to "Back to <title> start". */
  brandTitle?: string;
}

/**
 * An app's thin title bar: the title (a button back to the app's start when `onBrandClick` is
 * set) with the version under it, the app's facts, its actions, and Back to CaLab at the right.
 */
export function CompactHeader(props: CompactHeaderProps): JSX.Element {
  return (
    <header class="compact-header" data-tutorial={props['data-tutorial']}>
      <div class="compact-header__brand">
        <Show
          when={props.onBrandClick}
          fallback={<h1 class="compact-header__title">{props.title}</h1>}
        >
          <h1 class="compact-header__title">
            <button
              type="button"
              class="compact-header__brand-button"
              title={props.brandTitle ?? `Back to ${props.title} start`}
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
      <div class="compact-header__actions">
        {props.actions}
        <BackToCalab />
      </div>
    </header>
  );
}
