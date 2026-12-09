import { createSignal, For, Show, type JSX } from 'solid-js';
import { Badge, confirmAction, showToast } from '@calab/ui';
import type { Share, ShareFile } from '@calab/community';
import { api } from '../lib/api.ts';
import {
  DOWNLOADABLE,
  KIND_LABEL,
  STATUS_HELP,
  STATUS_LABEL,
  STATUS_TONE,
  formatBytes,
  formatDate,
  shareSummary,
} from '../lib/format.ts';
import type { StorageStore } from '../lib/storage-store.ts';

export interface SharesTableProps {
  store: StorageStore;
  userId: string;
  isAdmin: boolean;
  onNewShare: () => void;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Meta fields shown in a share's details, in this order. */
const META_LABELS: [string, string][] = [
  ['indicator', 'Indicator'],
  ['species', 'Species'],
  ['brain_region', 'Brain region'],
  ['scope', 'Scope'],
  ['fps', 'Frame rate (Hz)'],
  ['task', 'Task'],
  ['annotation_tool', 'Annotation tool'],
  ['task_details', 'Task details'],
  ['analysis_tool', 'Analysis tool'],
  ['analysis_settings', 'Settings used'],
  ['deconvolved', 'Deconvolution done'],
  ['deconvolution_method', 'Deconvolution method'],
];

/** A meta value as text (booleans as yes / no). */
const metaValue = (v: unknown): string => (typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v));

/** The shares of the chosen space; a row opens to its files, downloads and delete. */
export function SharesTable(props: SharesTableProps): JSX.Element {
  const [open, setOpen] = createSignal<string | null>(null);
  // eslint-disable-next-line solid/reactivity -- a store object, fixed for the component's life
  const s = props.store;
  const myRole = () => s.members().find((m) => m.user_id === props.userId)?.role ?? null;
  /** Uploader, lab manager or CaLab team; the server checks it again. */
  const canDelete = (share: Share) =>
    share.user_id === props.userId || props.isAdmin || (!!share.lab_id && myRole() === 'manager');

  return (
    <section class="storage-shares" aria-label="Shares">
      <Show
        when={s.shares().length > 0}
        fallback={
          <div class="storage-empty" data-testid="shares-empty">
            <Show when={!s.loading()} fallback={<p class="storage-muted">Loading shares…</p>}>
              <p>No shares in {s.spaceName()} yet.</p>
              <button type="button" class="btn-primary" onClick={() => props.onNewShare()}>
                New share
              </button>
            </Show>
          </div>
        }
      >
        <table class="storage-table" data-testid="shares-table">
          <thead>
            <tr>
              <th scope="col">Title</th>
              <th scope="col">Shared</th>
              <th scope="col" class="num">
                Size
              </th>
              <th scope="col">Status</th>
              <th scope="col">Uploaded by</th>
              <th scope="col">Date</th>
            </tr>
          </thead>
          <tbody>
            <For each={s.shares()}>
              {(share) => {
                const expanded = () => open() === share.id;
                return (
                  <>
                    <tr
                      class="storage-table__row"
                      classList={{ 'storage-table__row--open': expanded() }}
                      data-testid="share-row"
                    >
                      <td>
                        <button
                          type="button"
                          class="storage-table__toggle"
                          aria-expanded={expanded()}
                          onClick={() => setOpen(expanded() ? null : share.id)}
                        >
                          <span class="storage-table__caret" aria-hidden="true">
                            {expanded() ? '▾' : '▸'}
                          </span>
                          {share.title}
                        </button>
                      </td>
                      <td data-testid="share-summary">{shareSummary(share)}</td>
                      <td class="num">{formatBytes(share.declared_bytes)}</td>
                      <td>
                        <Badge
                          tone={STATUS_TONE[share.status]}
                          title={STATUS_HELP[share.status]}
                          testid="share-status"
                        >
                          {STATUS_LABEL[share.status] ?? share.status}
                        </Badge>
                      </td>
                      <td data-testid="share-uploader">{s.uploaderName(share, props.userId)}</td>
                      <td>{formatDate(share.uploaded_at ?? share.created_at)}</td>
                    </tr>
                    <Show when={expanded()}>
                      <tr class="storage-table__details">
                        <td colSpan={6}>
                          <ShareDetails
                            share={share}
                            canDelete={canDelete(share)}
                            onDeleted={() => {
                              setOpen(null);
                              void s.refreshShares();
                            }}
                          />
                        </td>
                      </tr>
                    </Show>
                  </>
                );
              }}
            </For>
          </tbody>
        </table>
      </Show>
    </section>
  );
}

function ShareDetails(props: {
  share: Share;
  canDelete: boolean;
  onDeleted: () => void;
}): JSX.Element {
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);
  /** A download link to click when the browser blocked the new tab. */
  const [links, setLinks] = createSignal<Record<string, string>>({});
  const downloadable = () => DOWNLOADABLE.has(props.share.status);
  const meta = () =>
    META_LABELS.flatMap(([key, label]) => {
      const v = props.share.meta?.[key];
      return v === undefined || v === null || v === '' ? [] : [[label, metaValue(v)] as const];
    });
  const credit = () =>
    [props.share.credit_name, props.share.credit_lab].filter((x): x is string => !!x).join(', ');

  async function download(file: ShareFile): Promise<void> {
    setError(null);
    setBusy(file.name);
    // Opened before the request so the browser counts it as the user's click.
    const tab = window.open('', '_blank');
    try {
      const req = await api.shareDownloadUrl(props.share.id, file.name);
      if (tab) {
        tab.opener = null;
        tab.location.href = req.url;
      } else {
        setLinks((l) => ({ ...l, [file.name]: req.url }));
      }
    } catch (err) {
      tab?.close();
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function remove(): Promise<void> {
    setError(null);
    const sh = props.share;
    const ok = await confirmAction({
      title: 'Delete share?',
      message: (
        <p>
          “{sh.title}” and its {sh.files.length} file{sh.files.length === 1 ? '' : 's'} (
          {formatBytes(sh.declared_bytes)}) will be deleted from CaLab storage
          {sh.status === 'backed_up' ? ' and from the lab server backup' : ''}. This cannot be
          undone.
        </p>
      ),
      confirmLabel: 'Delete share',
    });
    if (!ok) return;
    setBusy('delete');
    try {
      await api.deleteShare(sh.id);
      showToast(`Deleted “${sh.title}”.`);
      props.onDeleted();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div class="storage-details" data-testid="share-details">
      <Show when={props.share.notes}>
        <p class="storage-details__notes">{props.share.notes}</p>
      </Show>
      <Show when={props.share.review_note}>
        <p class="storage-details__notes">
          <strong>CaLab team:</strong> {props.share.review_note}
        </p>
      </Show>
      <Show when={meta().length > 0 || credit() !== ''}>
        <dl class="storage-details__meta" data-testid="share-meta">
          <For each={meta()}>
            {([label, value]) => (
              <>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </>
            )}
          </For>
          <Show when={credit() !== ''}>
            <dt>Credit</dt>
            <dd>{credit()}</dd>
          </Show>
        </dl>
      </Show>
      <ul class="storage-files" data-testid="share-files">
        <For each={props.share.files}>
          {(file) => (
            <li class="storage-files__item">
              <span class="storage-files__name">{file.name}</span>
              <span class="storage-muted">{KIND_LABEL[file.kind] ?? file.kind}</span>
              <span class="storage-muted num">{formatBytes(file.bytes)}</span>
              <Show when={downloadable()}>
                <Show
                  when={links()[file.name]}
                  fallback={
                    <button
                      type="button"
                      class="btn-secondary btn-small"
                      disabled={busy() !== null}
                      data-testid="download"
                      onClick={() => void download(file)}
                    >
                      {busy() === file.name ? 'Preparing…' : 'Download'}
                    </button>
                  }
                >
                  {(href) => (
                    <a href={href()} target="_blank" rel="noopener noreferrer">
                      Open download
                    </a>
                  )}
                </Show>
              </Show>
            </li>
          )}
        </For>
      </ul>
      <Show when={!downloadable() && props.share.status === 'uploading'}>
        <p class="storage-muted">
          Files can be downloaded once the upload has finished. Unfinished uploads are removed after
          48 hours.
        </p>
      </Show>
      <Show when={error()}>
        {(e) => (
          <p class="storage-error" role="alert" data-testid="share-error">
            {e()}
          </p>
        )}
      </Show>
      <div class="storage-details__actions">
        <Show when={props.canDelete}>
          <button
            type="button"
            class="btn-secondary btn-small storage-danger"
            disabled={busy() !== null}
            data-testid="delete-share"
            onClick={() => void remove()}
          >
            {busy() === 'delete' ? 'Deleting…' : 'Delete share'}
          </button>
        </Show>
      </div>
    </div>
  );
}
