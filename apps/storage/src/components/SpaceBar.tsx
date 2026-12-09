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

/** The space picker (personal or one of the user's labs) and every limit with its usage. */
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
      <div class="storage-spacebar__picker" role="group" aria-label="Space">
        <span class="storage-spacebar__label">Space</span>
        {choice(null, 'Personal', 'space-personal')}
        <For each={s.labs()}>{(lab) => choice(lab.id, lab.name, `space-${lab.id}`)}</For>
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
            <UsageRow
              label="All of CaLab"
              usage={{ limit: l().global_cap, used: l().global_used }}
              testid="usage-all"
            />
            <p class="storage-muted storage-usage__note">
              Open shares are uploading or awaiting review. CaLab storage has{' '}
              <span data-testid="usage-global">{formatBytes(l().global_free)}</span> free for
              everyone. One share holds at most {formatBytes(l().max_share_bytes)}.
            </p>
          </div>
        )}
      </Show>
    </section>
  );
}
