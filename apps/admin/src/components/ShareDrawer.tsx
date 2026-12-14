// Detail drawer for one share: metadata, files with download links, a preview
// (decoded CALARAW chunk, or the first lines of a text file), approve / reject,
// and delete.

import { type JSX, For, Show, createSignal } from 'solid-js';
import {
  DONATION_MAX_CHUNK_BYTES,
  type Share,
  type ShareFile,
  deleteShare,
  reviewShare,
  shareDownloadUrl,
} from '@calab/community';
import { Drawer } from '@calab/ui';
import {
  type DonationPreview,
  buildPreview,
  fetchPresigned,
  formatBytes,
  formatCredit,
} from '../lib/donations.ts';
import {
  type TextHead,
  canDeleteShare,
  canDownloadShare,
  labServerFolder,
  onLabServer,
  canReviewShare,
  expectedHeader,
  fetchHead,
  headLines,
  previewKind,
  statusLabel,
} from '../lib/shares.ts';
import { CalarawPreview } from './CalarawPreview.tsx';

interface Props {
  share: Share;
  onClose: () => void;
  /** Called after a write so the list reloads. */
  onChanged: () => void;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const orDash = (v: unknown) => (v === null || v === undefined || v === '' ? '-' : String(v));
const when = (t: string | null) => (t ? t.slice(0, 19).replace('T', ' ') : '-');
const yesNo = (v: boolean) => (v ? 'yes' : 'no');

// ---------------------------------------------------------------------------
// Metadata
// ---------------------------------------------------------------------------

/** The uploader's email as a mailto: link (else their user id), with the contact flag. */
function Uploader(props: { share: Share }): JSX.Element {
  return (
    <span data-testid="share-uploader">
      <Show when={props.share.uploader_email} fallback={props.share.user_id}>
        {(email) => <a href={`mailto:${email()}`}>{email()}</a>}
      </Show>{' '}
      <span class="share-contact">({props.share.contact_ok ? 'contact OK' : 'no contact'})</span>
    </span>
  );
}

function fields(s: Share): [string, string | JSX.Element][] {
  const meta = Object.entries(s.meta ?? {}).map(([k, v]): [string, string] => [
    k,
    typeof v === 'string'
      ? v
      : Array.isArray(v) && v.every((x) => typeof x === 'string')
        ? v.join(', ')
        : JSON.stringify(v),
  ]);
  return [
    ['ID', s.id],
    ['Title', s.title],
    ['Status', statusLabel(s.status)],
    ['App', s.app],
    ['Kinds', s.kinds.join(', ')],
    ['Uploader', <Uploader share={s} />],
    ['User ID', s.user_id],
    ['Created', when(s.created_at)],
    ['Uploaded', when(s.uploaded_at)],
    ['Reviewed', when(s.reviewed_at)],
    ['On the lab server since', when(s.backed_up_at)],
    ['Lab server folder', orDash(labServerFolder(s))],
    ['Deleted', when(s.deleted_at)],
    ['Declared size', `${formatBytes(s.declared_bytes)} in ${s.files.length} files`],
    ['Benchmark OK', yesNo(s.benchmark_ok)],
    ['Rights attested', yesNo(s.rights_attested)],
    ['Protocol attested', yesNo(s.protocol_attested)],
    ['Terms', orDash(s.terms_version)],
    [
      'Terms accepted',
      s.terms_accepted === null ? 'in the rights box (v1)' : yesNo(s.terms_accepted),
    ],
    ['Credit', formatCredit(s) || '-'],
    ['Notes', orDash(s.notes)],
    ['Review note', orDash(s.review_note)],
    ...meta,
  ];
}

// ---------------------------------------------------------------------------
// Files: download links and previews
// ---------------------------------------------------------------------------

type Preview =
  | { file: string; kind: 'calaraw'; result: DonationPreview }
  | { file: string; kind: 'text'; result: TextHead };

function FilesPanel(props: { share: Share }): JSX.Element {
  // Presigned GETs, by file name (valid 1 hour; the admin clicks the link).
  const [links, setLinks] = createSignal<Record<string, string>>({});
  const [busy, setBusy] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [preview, setPreview] = createSignal<Preview | null>(null);

  const downloadable = () => canDownloadShare(props.share);
  const rawPreview = () => {
    const p = preview();
    return p?.kind === 'calaraw' ? p.result : null;
  };
  const textPreview = () => {
    const p = preview();
    return p?.kind === 'text' ? p.result : null;
  };

  const getLink = async (f: ShareFile) => {
    setBusy(f.name);
    setError(null);
    try {
      const req = await shareDownloadUrl(props.share.id, f.name);
      setLinks((l) => ({ ...l, [f.name]: req.url }));
    } catch (e) {
      setError(`Could not get a download link for ${f.name}: ${errorText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const runPreview = async (f: ShareFile) => {
    const kind = previewKind(f.name);
    if (!kind) return;
    setBusy(f.name);
    setError(null);
    setPreview(null);
    try {
      const req = await shareDownloadUrl(props.share.id, f.name);
      if (kind === 'calaraw') {
        const gz = await fetchPresigned(req, DONATION_MAX_CHUNK_BYTES);
        const result = await buildPreview(gz, expectedHeader(props.share.meta));
        setPreview({ file: f.name, kind, result });
      } else {
        const head = await fetchHead(req);
        setPreview({ file: f.name, kind, result: headLines(head, f.bytes) });
      }
    } catch (e) {
      setError(`Preview of ${f.name} failed: ${errorText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section class="donation-section">
      <h4>Files</h4>
      <Show when={!downloadable()}>
        <p class="note" data-testid="share-files-note">
          {onLabServer(props.share)
            ? `The lab server holds these files, in ${labServerFolder(props.share)} under its backup folder. R2 no longer has them, so there is nothing to download or preview here.`
            : 'Downloads and previews are available once the upload has finished.'}
        </p>
      </Show>
      <ul class="share-files">
        <For each={props.share.files}>
          {(f) => (
            <li>
              <code>{f.name}</code>{' '}
              <span class="note">
                {f.kind}, {formatBytes(f.bytes)}
              </span>
              <Show when={downloadable()}>
                <span class="share-files__btns">
                  <Show
                    when={links()[f.name]}
                    fallback={
                      <button
                        class="btn-secondary btn-small"
                        disabled={busy() !== null}
                        onClick={() => void getLink(f)}
                      >
                        Download
                      </button>
                    }
                  >
                    {(url) => (
                      <a
                        class="btn-secondary btn-small"
                        href={url()}
                        target="_blank"
                        rel="noopener"
                      >
                        Open link (1 h)
                      </a>
                    )}
                  </Show>
                  <Show when={previewKind(f.name)}>
                    <button
                      class="btn-secondary btn-small"
                      disabled={busy() !== null}
                      onClick={() => void runPreview(f)}
                    >
                      {busy() === f.name ? 'Loading...' : 'Preview'}
                    </button>
                  </Show>
                </span>
              </Show>
            </li>
          )}
        </For>
      </ul>
      <Show when={error()}>
        <div class="banner banner--error" role="alert">
          {error()}
        </div>
      </Show>
      <Show when={preview()}>
        {(p) => (
          <div class="share-preview">
            <h4>Preview: {p().file}</h4>
            <Show when={rawPreview()}>{(r) => <CalarawPreview preview={r()} />}</Show>
            <Show when={textPreview()}>
              {(t) => (
                <>
                  <pre class="share-preview__text">{t().lines.join('\n')}</pre>
                  <p class="note">
                    {t().more
                      ? `First ${t().lines.length} lines; the file goes on.`
                      : `All ${t().lines.length} lines.`}
                  </p>
                </>
              )}
            </Show>
          </div>
        )}
      </Show>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Review and delete
// ---------------------------------------------------------------------------

function ReviewPanel(props: { share: Share; onChanged: () => void }): JSX.Element {
  const [note, setNote] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const decide = async (decision: 'approve' | 'reject') => {
    if (
      decision === 'reject' &&
      !confirm(`Reject share "${props.share.title}"? Its files are deleted.`)
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await reviewShare(props.share.id, decision, note().trim() || undefined);
      props.onChanged();
    } catch (e) {
      setError(`Could not ${decision}: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="donation-section">
      <h4>Review</h4>
      <label class="donation-field">
        <span>Note (optional, stored with the decision)</span>
        <textarea
          rows={2}
          maxLength={1000}
          value={note()}
          onInput={(e) => setNote(e.currentTarget.value)}
        />
      </label>
      <div class="donation-actions">
        <button
          class="btn-primary btn-small"
          disabled={busy()}
          onClick={() => void decide('approve')}
        >
          Approve
        </button>
        <button
          class="btn-secondary btn-small"
          disabled={busy()}
          onClick={() => void decide('reject')}
        >
          Reject
        </button>
      </div>
      <Show when={error()}>
        <div class="banner banner--error" role="alert">
          {error()}
        </div>
      </Show>
    </section>
  );
}

function DeletePanel(props: { share: Share; onChanged: () => void }): JSX.Element {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const remove = async () => {
    if (
      !confirm(
        `Delete share "${props.share.title}"? Its files are deleted from R2 and from the lab server; this cannot be undone.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await deleteShare(props.share.id);
      props.onChanged();
    } catch (e) {
      setError(`Could not delete: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="donation-section">
      <h4>Delete</h4>
      <div class="donation-actions">
        <button class="btn-secondary btn-small" disabled={busy()} onClick={() => void remove()}>
          Delete share
        </button>
      </div>
      <Show when={error()}>
        <div class="banner banner--error" role="alert">
          {error()}
        </div>
      </Show>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Drawer
// ---------------------------------------------------------------------------

export function ShareDrawer(props: Props): JSX.Element {
  return (
    <Drawer title={`Share ${props.share.id.slice(0, 8)}`} onClose={() => props.onClose()}>
      <dl class="coldocs">
        <For each={fields(props.share)}>
          {([k, v]) => (
            <>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </>
          )}
        </For>
      </dl>
      <FilesPanel share={props.share} />
      <Show when={canReviewShare(props.share)}>
        <ReviewPanel share={props.share} onChanged={() => props.onChanged()} />
      </Show>
      <Show when={canDeleteShare(props.share)}>
        <DeletePanel share={props.share} onChanged={() => props.onChanged()} />
      </Show>
    </Drawer>
  );
}
