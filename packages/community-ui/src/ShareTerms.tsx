import { For, onMount, type JSX } from 'solid-js';
import { SHARE_TERMS, SHARE_TERMS_TITLE } from '@calab/community';

/** The element id of the terms; a link to `#share-terms` opens them. */
export const SHARE_TERMS_ID = 'share-terms';

export interface ShareTermsProps {
  /** Class of the `<details>` element, for the app's own styling. */
  class?: string;
}

/**
 * The CaLab Data Sharing Terms in force, folded: a "Read the …" summary that
 * opens to the numbered points. Opens on its own when the page's hash is
 * `#share-terms`. One per page (it carries a fixed id).
 */
export function ShareTerms(props: ShareTermsProps): JSX.Element {
  let el: HTMLDetailsElement | undefined;
  onMount(() => {
    if (el && window.location.hash === `#${SHARE_TERMS_ID}`) {
      el.open = true;
      el.scrollIntoView?.({ block: 'start' });
    }
  });
  return (
    <details ref={el} id={SHARE_TERMS_ID} class={props.class} data-testid="share-terms">
      <summary data-testid="share-terms-summary">Read the {SHARE_TERMS_TITLE}</summary>
      <ol>
        <For each={SHARE_TERMS}>
          {(point) => (
            <li>
              <strong>{point.heading}.</strong> {point.text}
            </li>
          )}
        </For>
      </ol>
    </details>
  );
}
