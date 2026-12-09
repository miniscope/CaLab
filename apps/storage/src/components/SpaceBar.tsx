import { For, Show, type JSX } from 'solid-js';
import { MeterRow } from '@calab/ui';
import type { UsageLimit } from '@calab/community';
import { formatBytes } from '../lib/format.ts';
import type { SpaceId, StorageStore } from '../lib/storage-store.ts';

function UsageRow(props: { label: string; usage: UsageLimit; testid: string }): JSX.Element {
  const full = () => props.usage.limit > 0 && props.usage.used / props.usage.limit >= 0.9;
  return (
    <MeterRow
      label={props.label}
      value={props.usage.used}
      min={0}
      max={Math.max(1, props.usage.limit)}
      tone={full() ? 'warning' : 'accent'}
      size="sm"
      valueText={`${formatBytes(props.usage.used)} of ${formatBytes(props.usage.limit)}`}
      display={`${formatBytes(props.usage.used)} of ${formatBytes(props.usage.limit)}`}
      testid={props.testid}
    />
  );
}

/** Below this share of CaLab storage free, the page says it is nearly full. */
export const GLOBAL_LOW_SHARE = 0.1;

/** Who sees the shares of each kind of space. */
export const SPACE_HELP =
  'Personal: only you (and the CaLab team) see these shares. Lab: every member of the lab sees and can download them; the lab manager adds members.';

/**
 * The space picker (personal or one of the user's labs) and the user's limits
 * with their usage. Bucket-wide usage is admin information (the admin Labs
 * view): it shows here only as a notice when CaLab storage is nearly full.
 */
export function SpaceBar(props: { store: StorageStore }): JSX.Element {
  // eslint-disable-next-line solid/reactivity -- a store object, fixed for the component's life
  const s = props.store;
  const choice = (id: SpaceId, label: string, testid: string) => (
    <button
      type="button"
      class="storage-space"
      classList={{ 'storage-space--active': s.space() === id }}
      aria-pressed={s.space() === id}
      data-testid={testid}
      onClick={() => s.setSpace(id)}
    >
      {label}
    </button>
  );
  return (
    <section class="storage-spacebar" aria-label="Space">
      <div class="storage-spacebar__space">
        <div class="storage-spacebar__picker" role="group" aria-label="Space">
          <span class="storage-spacebar__label">Space</span>
          {choice(null, 'Personal', 'space-personal')}
          <For each={s.labs()}>{(lab) => choice(lab.id, lab.name, `space-${lab.id}`)}</For>
        </div>
        <p class="storage-muted storage-spacebar__help" data-testid="space-help">
          {SPACE_HELP}
        </p>
      </div>
      <Show when={s.limits()}>
        {(l) => (
          <div class="storage-usage" data-testid="usage">
            <UsageRow label="Personal" usage={l().personal} testid="usage-personal" />
            <For each={l().labs}>
              {(u) => (
                <UsageRow
                  label={s.lab(u.lab_id)?.name ?? 'Lab'}
                  usage={u}
                  testid={`usage-${u.lab_id}`}
                />
              )}
            </For>
            <MeterRow
              label="Open shares"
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
              Open shares are uploading or awaiting review. One share holds at most{' '}
              {formatBytes(l().max_share_bytes)}.
            </p>
            <Show when={l().global_cap > 0 && l().global_free < GLOBAL_LOW_SHARE * l().global_cap}>
              <p class="storage-error storage-usage__note" role="status" data-testid="global-low">
                CaLab storage is nearly full, so a large share may not fit. Please contact the CaLab
                team before uploading one.
              </p>
            </Show>
          </div>
        )}
      </Show>
    </section>
  );
}
