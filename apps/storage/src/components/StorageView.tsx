import { createSignal, Match, onMount, Show, Switch, type JSX } from 'solid-js';
import { showToast, TabStrip, useLeaveGuard } from '@calab/ui';
import { loadFieldOptions } from '@calab/community';
import { SHARE_TERMS_ID } from '@calab/community-ui';
import { createStorageStore } from '../lib/storage-store.ts';
import { createUploadJob } from '../lib/upload-job.ts';
import { UsageBar } from './UsageBar.tsx';
import { SharesTable } from './SharesTable.tsx';
import { NewShare } from './NewShare.tsx';

type TabId = 'shares' | 'new';

export interface StorageViewProps {
  userId: string;
}

/** The signed-in page: the user's usage, then their shares or a new share. */
export function StorageView(props: StorageViewProps): JSX.Element {
  // eslint-disable-next-line solid/reactivity -- keyed on the user id: fixed for the component's life
  const store = createStorageStore(props.userId);
  // A link to the terms (#share-terms) opens the form, where they are.
  const [tab, setTab] = createSignal<TabId>(
    window.location.hash === `#${SHARE_TERMS_ID}` ? 'new' : 'shares',
  );
  const job = createUploadJob({
    userId: () => props.userId,
    onFinished: () => {
      void store.refreshShares();
      showToast('Share uploaded. The CaLab team reviews it next.');
    },
  });
  useLeaveGuard(job.atRisk);

  onMount(() => {
    void store.refresh();
    void loadFieldOptions();
    // An upload that did not finish before a reload: offer to resume it.
    if (job.pending()) setTab('new');
  });

  const newLabel = () => {
    const p = job.phase();
    if (p === 'uploading') return `New share (${Math.floor(job.sentFraction() * 100)} %)`;
    if (p === 'hashing') return 'New share (checking files)';
    if (p === 'paused') return 'New share (paused)';
    if (job.pending()) return 'New share (unfinished)';
    return 'New share';
  };

  return (
    <div class="storage-view" data-testid="signed-in">
      <UsageBar store={store} />
      <Show when={store.error()}>
        {(e) => (
          <p class="storage-error" role="alert" data-testid="store-error">
            {e()}
          </p>
        )}
      </Show>
      <TabStrip
        aria-label="Storage sections"
        idBase="storage"
        active={tab()}
        onSelect={(id) => setTab(id as TabId)}
        tabs={[
          { id: 'shares', label: 'Shares', testid: 'tab-shares' },
          { id: 'new', label: newLabel(), testid: 'tab-new' },
        ]}
      />
      <div class="storage-panel" role="tabpanel">
        <Switch>
          <Match when={tab() === 'shares'}>
            <SharesTable store={store} onNewShare={() => setTab('new')} />
          </Match>
        </Switch>
        {/* Kept mounted, so a half-filled form survives a look at the other tabs. */}
        <div hidden={tab() !== 'new'}>
          <NewShare store={store} job={job} onDone={() => setTab('shares')} />
        </div>
      </div>
    </div>
  );
}
