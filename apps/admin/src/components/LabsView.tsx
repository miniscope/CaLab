// Labs that share data: members, usage against the lab limit, and the whole
// bucket against its cap. Usage counts every share not rejected or deleted by
// its declared size, as the `share` edge function does.

import { type JSX, Show, createMemo, createResource, createSignal } from 'solid-js';
import {
  listLabMembers,
  listLabs,
  listShares,
  type Lab,
  type LabMember,
  type Share,
} from '@calab/community';
import { DataTable, type Column, type Row } from './DataTable.tsx';
import { DonationProjectGate } from './DonationProjectGate.tsx';
import { LabDrawer } from './LabDrawer.tsx';
import { formatBytes } from '../lib/donations.ts';
import { BUCKET_CAP_BYTES, labLimit, percent, totalUsage, usageByLab } from '../lib/shares.ts';
import { FIXTURE_MODE } from '../lib/fixture/flag.ts';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Loaded {
  labs: Lab[];
  shares: Share[];
  members: Record<string, LabMember[]>;
}

async function load(): Promise<Loaded> {
  if (FIXTURE_MODE) return { labs: [], shares: [], members: {} };
  const [labs, shares] = await Promise.all([listLabs(), listShares()]);
  const lists = await Promise.all(labs.map((l) => listLabMembers(l.id)));
  return { labs, shares, members: Object.fromEntries(labs.map((l, i) => [l.id, lists[i]])) };
}

const COLUMNS: Column[] = [
  { key: 'name', label: 'Lab' },
  { key: 'pi', label: 'PI', format: (r) => r.pi ?? '' },
  { key: 'institution', label: 'Institution', format: (r) => r.institution ?? '' },
  { key: 'n_members', label: 'Members', align: 'right' },
  { key: 'used', label: 'Used', align: 'right', format: (r) => formatBytes(r.used) },
  {
    key: 'limit',
    label: 'Limit',
    align: 'right',
    format: (r) => `${formatBytes(r.limit)}${r.limit_bytes === null ? ' (default)' : ''}`,
  },
  { key: 'pct', label: 'Of limit', align: 'right', format: (r) => percent(r.used, r.limit) },
  {
    key: 'created_at',
    label: 'Created',
    format: (r) => String(r.created_at).slice(0, 10),
  },
];

export function LabsView(): JSX.Element {
  return (
    <DonationProjectGate purpose="manage labs">
      <LabsTable />
    </DonationProjectGate>
  );
}

function LabsTable(): JSX.Element {
  const [data, { refetch }] = createResource(load);
  const [openId, setOpenId] = createSignal<string | null>(null);

  const labs = () => data.latest?.labs ?? [];
  const shares = () => data.latest?.shares ?? [];
  const usage = createMemo(() => usageByLab(shares()));
  const total = createMemo(() => totalUsage(shares()));
  const rows = createMemo(() =>
    labs().map((l) => {
      const used = usage().get(l.id) ?? 0;
      const limit = labLimit(l);
      return {
        ...l,
        n_members: data.latest?.members[l.id]?.length ?? 0,
        used,
        limit,
        pct: limit > 0 ? used / limit : 0,
      };
    }),
  );
  const open = createMemo(() => labs().find((l) => l.id === openId()) ?? null);

  return (
    <div class="view">
      <p class="note">
        Labs and their limits. Usage counts every share not rejected or deleted by its declared
        size. A lab without its own limit uses the default.
      </p>
      <div class="labs-totals" aria-label="Bucket usage">
        <span>
          Bucket: <strong>{formatBytes(total())}</strong> of {formatBytes(BUCKET_CAP_BYTES)} (
          {percent(total(), BUCKET_CAP_BYTES)})
        </span>
        <meter min={0} max={BUCKET_CAP_BYTES} value={total()} high={0.8 * BUCKET_CAP_BYTES} />
        <span>Personal spaces: {formatBytes(usage().get(null) ?? 0)}</span>
        <span>Labs: {labs().length}</span>
        <button class="btn-secondary" disabled={data.loading} onClick={() => void refetch()}>
          {data.loading ? 'Loading...' : 'Reload'}
        </button>
      </div>
      <Show when={data.error !== undefined}>
        <div class="banner banner--error" role="alert">
          Could not load labs: {errorText(data.error)}
        </div>
      </Show>
      <DataTable
        caption="Labs"
        columns={COLUMNS}
        rows={rows() as Row[]}
        pageSize={25}
        searchable
        defaultSort={{ key: 'used', asc: false }}
        onRowClick={(r) => setOpenId(String(r.id))}
        emptyText={data.loading ? 'Loading labs...' : 'No labs yet.'}
      />
      <Show when={open()}>
        {(l) => (
          <LabDrawer
            lab={l()}
            members={data.latest?.members[l().id] ?? []}
            used={usage().get(l().id) ?? 0}
            onClose={() => setOpenId(null)}
            onChanged={() => void refetch()}
          />
        )}
      </Show>
    </div>
  );
}
