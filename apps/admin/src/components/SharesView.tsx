// Review of shared data (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md).
// Rows come straight from `shares` (RLS returns every row to an admin); review
// and delete go through the `share` edge function.

import { type JSX, For, Show, createMemo, createResource, createSignal } from 'solid-js';
import {
  SHARE_APPS,
  listLabs,
  listShares,
  type Lab,
  type Share,
  type ShareApp,
  type ShareStatus,
} from '@calab/community';
import { DataTable, type Column, type Row } from './DataTable.tsx';
import { DonationProjectGate } from './DonationProjectGate.tsx';
import { ShareDrawer } from './ShareDrawer.tsx';
import { formatBytes } from '../lib/donations.ts';
import {
  DEFAULT_SHARE_FILTERS,
  SHARE_STATUS_ORDER,
  type ShareFilters,
  countShareStatuses,
  filterShares,
  labName,
  statusLabel,
  uploaderText,
} from '../lib/shares.ts';
import { FIXTURE_MODE } from '../lib/fixture/flag.ts';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Loaded {
  shares: Share[];
  labs: Lab[];
}

async function load(): Promise<Loaded> {
  // The fixture build has no backend; show an empty table rather than an error.
  if (FIXTURE_MODE) return { shares: [], labs: [] };
  const [shares, labs] = await Promise.all([listShares(), listLabs()]);
  return { shares, labs };
}

/** `lab` names a share's lab ("Personal" for none). */
function columns(lab: (id: string | null) => string): Column[] {
  return [
    {
      key: 'created_at',
      label: 'Created',
      format: (r) => String(r.created_at).slice(0, 16).replace('T', ' '),
    },
    { key: 'title', label: 'Title' },
    { key: 'app', label: 'App' },
    { key: 'kinds', label: 'Kinds', format: (r) => (r.kinds as string[]).join(', ') },
    { key: 'lab_id', label: 'Lab', format: (r) => lab(r.lab_id as string | null) },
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
  const [data, { refetch }] = createResource(load);
  const [filters, setFilters] = createSignal<ShareFilters>(DEFAULT_SHARE_FILTERS);
  const [openId, setOpenId] = createSignal<string | null>(null);

  const all = () => data.latest?.shares ?? [];
  const labs = () => data.latest?.labs ?? [];
  const counts = createMemo(() => countShareStatuses(all()));
  // `n_files` lets the Files column sort by number.
  const visible = createMemo(() =>
    filterShares(all(), filters()).map((s) => ({ ...s, n_files: s.files.length })),
  );
  // Follow the row through refetches so the drawer shows the new status.
  const open = createMemo(() => all().find((r) => r.id === openId()) ?? null);
  const set = <K extends keyof ShareFilters>(k: K, v: ShareFilters[K]) =>
    setFilters((f) => ({ ...f, [k]: v }));
  // DataTable calls `format` inside its memos, so the lab names track `labs()`.
  // eslint-disable-next-line solid/reactivity
  const cols = columns((id) => labName(labs(), id));

  return (
    <div class="view">
      <p class="note">
        Data shared with the CaLab team from the Storage page and the apps. Approve queues a share
        for the solaris backup (the R2 copy stays); reject deletes its files. Newest first; not
        affected by the date or app filters above the other tabs.
      </p>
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
        <label class="filters__field">
          <span>Lab</span>
          <select value={filters().lab} onChange={(e) => set('lab', e.currentTarget.value)}>
            <option value="all">all</option>
            <option value="personal">Personal</option>
            <For each={labs()}>{(l) => <option value={l.id}>{l.name}</option>}</For>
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
            labName={labName(labs(), s().lab_id)}
            onClose={() => setOpenId(null)}
            onChanged={() => void refetch()}
          />
        )}
      </Show>
    </div>
  );
}
