import { Show, type JSX } from 'solid-js';
import { newAccountNote } from '@calab/community';
import { MeterRow } from '@calab/ui';
import { formatBytes } from '../lib/format.ts';
import type { StorageStore } from '../lib/storage-store.ts';

/** Below this share of CaLab storage free, the page says it is nearly full. */
export const GLOBAL_LOW_SHARE = 0.1;

/**
 * The user's storage and open shares against their limits. Bucket-wide usage
 * is admin information: it shows here only as a notice when CaLab storage is
 * nearly full.
 */
export function UsageBar(props: { store: StorageStore }): JSX.Element {
  return (
    <section class="storage-usagebar" aria-label="Usage">
      <p class="storage-muted storage-usagebar__help" data-testid="privacy-note">
        Only you and the CaLab team see your shares.
      </p>
      <Show when={props.store.limits()}>
        {(l) => {
          const used = () => l().user.used;
          const limit = () => l().user.limit;
          const text = () => `${formatBytes(used())} of ${formatBytes(limit())}`;
          return (
            <div class="storage-usage" data-testid="usage">
              <MeterRow
                label="Your storage"
                value={used()}
                min={0}
                max={Math.max(1, limit())}
                tone={limit() > 0 && used() / limit() >= 0.9 ? 'warning' : 'accent'}
                size="sm"
                valueText={text()}
                display={text()}
                testid="usage-user"
              />
              <MeterRow
                label="Shares awaiting review"
                value={l().open_used}
                min={0}
                max={Math.max(1, l().open_max)}
                size="sm"
                tone={l().open_used >= l().open_max ? 'warning' : 'accent'}
                display={`${l().open_used} of ${l().open_max}`}
                valueText={`${l().open_used} of ${l().open_max} shares uploading or awaiting review`}
                testid="usage-open"
              />
              <p class="storage-muted storage-usage__note">
                Shares still uploading count as awaiting review. One share holds at most{' '}
                {formatBytes(l().max_share_bytes)}.
              </p>
              <Show when={newAccountNote(l(), formatBytes)}>
                {(note) => (
                  <p class="storage-muted storage-usage__note" data-testid="new-account-note">
                    {note()}
                  </p>
                )}
              </Show>
              <Show
                when={l().global_cap > 0 && l().global_free < GLOBAL_LOW_SHARE * l().global_cap}
              >
                <p class="storage-error storage-usage__note" role="status" data-testid="global-low">
                  CaLab storage is nearly full, so a large share may not fit. Please contact the
                  CaLab team before uploading one.
                </p>
              </Show>
            </div>
          );
        }}
      </Show>
    </section>
  );
}
