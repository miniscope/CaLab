import { createSignal, For, Show, type JSX } from 'solid-js';
import { Badge, confirmAction, showToast } from '@calab/ui';
import type { Share } from '@calab/community';
import { api } from '../lib/api.ts';
import {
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
  ['pixel_size_um', 'Pixel size (µm/pixel)'],
  ['depth_um', 'Imaging depth (µm)'],
  ['preparation', 'Preparation'],
  ['expression', 'Expression'],
  ['led_power', 'LED power'],
  ['gain', 'Gain'],
  ['behavior_measures', 'Extracted from video'],
  ['task', 'Task'],
  ['annotation_tool', 'Tool used'],
  ['task_details', 'Task details'],
  ['analysis_tool', 'Analysis tool'],
  ['analysis_settings', 'Settings used'],
  ['deconvolved', 'Deconvolution done'],
  ['deconvolution_method', 'Deconvolution method'],
];

/** A meta value as text (booleans as yes / no, lists comma-separated). */
const metaValue = (v: unknown): string =>
  typeof v === 'boolean' ? (v ? 'yes' : 'no') : Array.isArray(v) ? v.join(', ') : String(v);

/**
 * The user's shares; a row opens to its details and files. Files cannot be
 * downloaded (CaLab hosts no files), and only an unfinished upload can be
 * cancelled here: the CaLab team deletes a finished share on request.
 */
export function SharesTable(props: SharesTableProps): JSX.Element {
  const [open, setOpen] = createSignal<string | null>(null);
  // eslint-disable-next-line solid/reactivity -- a store object, fixed for the component's life
  const s = props.store;

  return (
    <section class="storage-shares" aria-label="Shares">
      <Show
        when={s.shares().length > 0}
        fallback={
          <div class="storage-empty" data-testid="shares-empty">
            <Show when={!s.loading()} fallback={<p class="storage-muted">Loading shares…</p>}>
              <p>You have no shares yet.</p>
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
                      <td>{formatDate(share.uploaded_at ?? share.created_at)}</td>
                    </tr>
                    <Show when={expanded()}>
                      <tr class="storage-table__details">
                        <td colSpan={5}>
                          <ShareDetails
                            share={share}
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

function ShareDetails(props: { share: Share; onDeleted: () => void }): JSX.Element {
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const uploading = () => props.share.status === 'uploading';
  const finished = () => props.share.status !== 'uploading' && props.share.status !== 'rejected';
  const meta = () =>
    META_LABELS.flatMap(([key, label]) => {
      const v = props.share.meta?.[key];
      return v === undefined || v === null || v === '' ? [] : [[label, metaValue(v)] as const];
    });
  const credit = () =>
    [props.share.credit_name, props.share.credit_lab].filter((x): x is string => !!x).join(', ');

  /** Cancel an unfinished upload: the files sent so far are deleted, the share removed. */
  async function cancel(): Promise<void> {
    setError(null);
    const sh = props.share;
    const ok = await confirmAction({
      title: 'Cancel this upload?',
      message: (
        <p>
          The files of “{sh.title}” uploaded so far are deleted from CaLab storage and the share is
          removed. This cannot be undone.
        </p>
      ),
      confirmLabel: 'Cancel upload',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.deleteShare(sh.id);
      showToast(`Cancelled “${sh.title}”.`);
      props.onDeleted();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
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
            </li>
          )}
        </For>
      </ul>
      <Show when={uploading()}>
        <p class="storage-muted">
          Unfinished uploads are removed after 48 hours without progress, and 7 days after they
          started.
        </p>
      </Show>
      <Show when={finished()}>
        <p class="storage-muted" data-testid="delete-note">
          To delete this share, contact the CaLab team.
        </p>
      </Show>
      <Show when={error()}>
        {(e) => (
          <p class="storage-error" role="alert" data-testid="share-error">
            {e()}
          </p>
        )}
      </Show>
      <Show when={uploading()}>
        <div class="storage-details__actions">
          <button
            type="button"
            class="btn-secondary btn-small storage-danger"
            disabled={busy()}
            data-testid="cancel-upload"
            onClick={() => void cancel()}
          >
            {busy() ? 'Cancelling…' : 'Cancel upload'}
          </button>
        </div>
      </Show>
    </div>
  );
}
