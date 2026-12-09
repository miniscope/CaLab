import { For, type JSX } from 'solid-js';
import { SHARE_TERMS, SHARE_TERMS_TITLE } from '@calab/community';

/** The anchor of the terms on the page (the New share form and cala link to it). */
export const TERMS_ID = 'share-terms';

/**
 * The CaLab Data Sharing Terms in full, from @calab/community (the version the
 * rights checkbox agrees to). No public contact link: deletion and data
 * requests must not go through a public issue tracker.
 */
export function Terms(): JSX.Element {
  return (
    <section
      class="storage-card storage-terms"
      id={TERMS_ID}
      aria-labelledby={`${TERMS_ID}-title`}
      data-testid="terms"
    >
      <h2 class="storage-card__title" id={`${TERMS_ID}-title`}>
        {SHARE_TERMS_TITLE}
      </h2>
      <ol class="storage-list">
        <For each={SHARE_TERMS}>{(point) => <li>{point}</li>}</For>
      </ol>
    </section>
  );
}
