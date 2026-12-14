// Review of shared data (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md).
// Rows come straight from `shares` (RLS returns every row to an admin); deleted
// shares are loaded only while the status filter is "deleted". Review and
// delete go through the `share` edge function. The header sums storage use:
// the whole bucket and each uploader (every login has its own 500 GB).

import { type JSX, For, Show, createMemo, createResource, createSignal } from 'solid-js';
import {
  SHARE_APPS,
  listShares,
  type Share,
  type ShareApp,
  type ShareStatus,
} from '@calab/community';
import { DataTable, type Column, type Row } from './DataTable.tsx';
import { DonationProjectGate } from './DonationProjectGate.tsx';
import { ShareDrawer } from './ShareDrawer.tsx';
import { formatBytes } from '../lib/donations.ts';
import {
  BUCKET_CAP_BYTES,
  DEFAULT_SHARE_FILTERS,
  bucketUsage,
  SHARE_STATUS_ORDER,
  USER_LIMIT_BYTES,
  type ShareFilters,
  countShareStatuses,
  filterShares,
  percent,
  statusLabel,
  totalUsage,
  uploaderText,
  usageByUploader,
  whereText,
} from '../lib/shares.ts';
import { FIXTURE_MODE } from '../lib/fixture/flag.ts';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Rows = 'live' | 'with-deleted';

async function load(rows: Rows): Promise<Share[]> {
  // The fixture build has no backend; show an empty table rather than an error.
  if (FIXTURE_MODE) return [];
  return listShares({ includeDeleted: rows === 'with-deleted' });
}

function columns(): Column[] {
  return [
    {
      key: 'created_at',
      label: 'Created',
      format: (r) => String(r.created_at).slice(0, 16).replace('T', ' '),
    },
    { key: 'title', label: 'Title' },
    { key: 'app', label: 'App' },
    { key: 'kinds', label: 'Kinds', format: (r) => (r.kinds as string[]).join(', ') },
    { key: 'user_id', label: 'Uploader', format: (r) => uploaderText(r as Share) },
    {
      key: 'declared_bytes',
      label: 'Size',
      align: 'right',
      format: (r) => formatBytes(r.declared_bytes),
    },
    {
      key: 'n_files',
      label: 'Files',
      align: 'right',
      format: (r) => String((r.files as unknown[]).length),
    },
    { key: 'status', label: 'Status', format: (r) => statusLabel(r.status as ShareStatus) },
    { key: 'backed_up_at', label: 'Files', format: (r) => whereText(r as Share) },
    { key: 'benchmark_ok', label: 'Benchmark', format: (r) => (r.benchmark_ok ? 'yes' : 'no') },
  ];
}

export function SharesView(): JSX.Element {
  return (
    <DonationProjectGate purpose="review shares">
      <SharesTable />
    </DonationProjectGate>
  );
}

function SharesTable(): JSX.Element {
  const [filters, setFilters] = createSignal<ShareFilters>(DEFAULT_SHARE_FILTERS);
  // Deleted rows only when asked for (they pile up and hold no storage).
  // (A string source: Solid fetches nothing for a false one.)
  const [data, { refetch }] = createResource<Share[], Rows>(
    () => (filters().status === 'deleted' ? 'with-deleted' : 'live'),
    load,
  );
  const [openId, setOpenId] = createSignal<string | null>(null);

  const all = () => data.latest ?? [];
  const counts = createMemo(() => countShareStatuses(all()));
  // `n_files` lets the Files column sort by number.
  const visible = createMemo(() =>
    filterShares(all(), filters()).map((s) => ({ ...s, n_files: s.files.length })),
  );
  // Follow the row through refetches so the drawer shows the new status.
  const open = createMemo(() => all().find((r) => r.id === openId()) ?? null);
  const set = <K extends keyof ShareFilters>(k: K, v: ShareFilters[K]) =>
    setFilters((f) => ({ ...f, [k]: v }));
  const cols = columns();
  const total = createMemo(() => totalUsage(all()));
  const inBucket = createMemo(() => bucketUsage(all()));
  const uploaders = createMemo(() => usageByUploader(all()));

  return (
    <div class="view">
      <p class="note">
        Data shared with the CaLab team from the Storage page and the apps. The lab server pulls
        every finished share from R2, reviewed or not, and R2 then lets go of it: an unreviewed
        share waits in the lab server's <code>unreviewed</code> folder. Approve files it with the
        reviewed shares; reject deletes every copy. Newest first; not affected by the date or app
        filters above the other tabs.
      </p>
      <section class="share-usage" aria-label="Storage use" data-testid="share-usage">
        <div class="share-usage__total">
          In R2, waiting for the lab server: <strong>{formatBytes(inBucket())}</strong> of{' '}
          {formatBytes(BUCKET_CAP_BYTES)} ({percent(inBucket(), BUCKET_CAP_BYTES)})
          <meter min={0} max={BUCKET_CAP_BYTES} value={inBucket()} high={0.8 * BUCKET_CAP_BYTES} />
          <span data-testid="share-usage-all"> All shares: {formatBytes(total())}</span>
        </div>
        <Show when={uploaders().length > 0}>
          <ul class="share-usage__list">
            <For each={uploaders()}>
              {(u) => (
                <li>
                  <span class="share-usage__who">{u.label}</span>{' '}
                  <span>
                    {formatBytes(u.used)} of {formatBytes(USER_LIMIT_BYTES)}
                  </span>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>
      <div class="filter-bar">
        <label class="filters__field">
          <span>Status</span>
          <select
            value={filters().status}
            onChange={(e) => set('status', e.currentTarget.value as ShareFilters['status'])}
          >
            <option value="all">all ({all().length})</option>
            <For each={SHARE_STATUS_ORDER}>
              {(s) => (
                <option value={s}>
                  {statusLabel(s)} ({counts()[s]})
                </option>
              )}
            </For>
          </select>
        </label>
        <label class="filters__field">
          <span>App</span>
          <select
            value={filters().app}
            onChange={(e) => set('app', e.currentTarget.value as ShareApp | 'all')}
          >
            <option value="all">all</option>
            <For each={SHARE_APPS}>{(a) => <option value={a}>{a}</option>}</For>
          </select>
        </label>
        <button class="btn-secondary" disabled={data.loading} onClick={() => void refetch()}>
          {data.loading ? 'Loading...' : 'Reload'}
        </button>
      </div>
      <Show when={data.error !== undefined}>
        <div class="banner banner--error" role="alert">
          Could not load shares: {errorText(data.error)}
        </div>
      </Show>
      <DataTable
        caption="Shares"
        columns={cols}
        rows={visible() as Row[]}
        pageSize={25}
        searchable
        defaultSort={{ key: 'created_at', asc: false }}
        onRowClick={(r) => setOpenId(String(r.id))}
        emptyText={data.loading ? 'Loading shares...' : 'No shares match these filters.'}
      />
      <Show when={open()}>
        {(s) => (
          <ShareDrawer
            share={s()}
            onClose={() => setOpenId(null)}
            onChanged={() => void refetch()}
          />
        )}
      </Show>
    </div>
  );
}
