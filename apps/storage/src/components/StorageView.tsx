import { createSignal, Match, onMount, Show, Switch, type JSX } from 'solid-js';
import { showToast, TabStrip, useLeaveGuard } from '@calab/ui';
import { loadFieldOptions } from '@calab/community';
import { createStorageStore } from '../lib/storage-store.ts';
import { createUploadJob } from '../lib/upload-job.ts';
import { SpaceBar } from './SpaceBar.tsx';
import { SharesTable } from './SharesTable.tsx';
import { NewShare } from './NewShare.tsx';
import { LabsPanel } from './LabsPanel.tsx';

type TabId = 'shares' | 'new' | 'labs';

export interface StorageViewProps {
  userId: string;
  /** CaLab team (app_metadata.role = admin): sees every lab and may delete any share. */
  isAdmin: boolean;
}

/** The signed-in page: the space and its usage, then the shares, a new share, or the labs. */
export function StorageView(props: StorageViewProps): JSX.Element {
  const store = createStorageStore();
  const [tab, setTab] = createSignal<TabId>('shares');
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
      <Show when={tab() !== 'labs'}>
        <SpaceBar store={store} />
      </Show>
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
          { id: 'labs', label: 'Labs', testid: 'tab-labs' },
        ]}
      />
      <div class="storage-panel" role="tabpanel">
        <Switch>
          <Match when={tab() === 'shares'}>
            <SharesTable
              store={store}
              userId={props.userId}
              isAdmin={props.isAdmin}
              onNewShare={() => setTab('new')}
            />
          </Match>
          <Match when={tab() === 'labs'}>
            <LabsPanel
              store={store}
              userId={props.userId}
              isAdmin={props.isAdmin}
              onOpenLab={(id) => {
                store.setSpace(id);
                setTab('shares');
              }}
            />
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
