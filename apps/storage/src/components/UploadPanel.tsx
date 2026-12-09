import { For, Match, Show, Switch, type JSX } from 'solid-js';
import { confirmAction, ProgressBar } from '@calab/ui';
import { formatBytes } from '../lib/format.ts';
import type { UploadJob } from '../lib/upload-job.ts';

/** Progress of the running upload: hashing, per-file and total progress, pause and resume. */
export function UploadPanel(props: { job: UploadJob; onDone: () => void }): JSX.Element {
  // eslint-disable-next-line solid/reactivity -- a store object, fixed for the component's life
  const j = props.job;
  const sentBytes = () => j.files.reduce((s, f) => s + f.sent, 0);

  async function discard(): Promise<void> {
    const ok = await confirmAction({
      title: 'Delete this share?',
      message: <p>The files uploaded so far are deleted, and the share is removed.</p>,
      confirmLabel: 'Delete share',
    });
    if (!ok) return;
    try {
      await j.discard();
    } catch {
      // The server removes unfinished uploads after 48 hours anyway.
      j.forget();
      j.reset();
    }
  }

  return (
    <section class="storage-card storage-upload" aria-live="polite" data-testid="upload-panel">
      <Switch>
        <Match when={j.phase() === 'hashing'}>
          <ProgressBar
            fraction={j.hashedFraction()}
            state="running"
            label="Checking files (SHA-256)"
            status="Each file's checksum lets the lab server confirm its copy is exact."
            testid="hash-progress"
          />
          <div class="storage-actions">
            <button type="button" class="btn-secondary" onClick={() => j.pause()}>
              Cancel
            </button>
          </div>
        </Match>
        <Match when={j.phase() === 'creating'}>
          <p>Registering the share…</p>
        </Match>
        <Match when={['uploading', 'paused', 'finishing', 'failed'].includes(j.phase())}>
          <ProgressBar
            fraction={j.sentFraction()}
            state={j.phase() === 'paused' ? 'paused' : j.phase() === 'failed' ? 'error' : 'running'}
            label={`Uploaded ${formatBytes(sentBytes())} of ${formatBytes(j.totalBytes())}`}
            status={
              j.phase() === 'paused'
                ? 'Paused. Resume picks up where it stopped.'
                : j.phase() === 'finishing'
                  ? 'Checking the uploaded files…'
                  : null
            }
            testid="upload-progress"
          />
          <ul class="storage-upload__files">
            <For each={j.files}>
              {(f) => (
                <li class="storage-upload__file">
                  <span class="storage-files__name">{f.name}</span>
                  <ProgressBar
                    fraction={f.bytes === 0 ? 1 : f.sent / f.bytes}
                    state={f.state === 'done' ? 'complete' : 'idle'}
                    showPct
                    aria-label={`Upload of ${f.name}`}
                  />
                  <span class="storage-muted num">{formatBytes(f.bytes)}</span>
                </li>
              )}
            </For>
          </ul>
        </Match>
      </Switch>
      <Show when={j.error()}>
        {(e) => (
          <p class="storage-error" role="alert" data-testid="upload-error">
            {e()}
          </p>
        )}
      </Show>
      <div class="storage-actions">
        <Show when={j.phase() === 'uploading'}>
          <button type="button" class="btn-secondary" data-testid="pause" onClick={() => j.pause()}>
            Pause
          </button>
        </Show>
        <Show when={j.phase() === 'paused' || (j.phase() === 'failed' && j.shareId())}>
          <button
            type="button"
            class="btn-primary"
            data-testid="resume"
            onClick={() => void j.resume()}
          >
            {j.phase() === 'paused' ? 'Resume' : 'Try again'}
          </button>
          <button type="button" class="btn-secondary storage-danger" onClick={() => void discard()}>
            Delete share
          </button>
        </Show>
        <Show when={j.phase() === 'failed' && !j.shareId()}>
          <button type="button" class="btn-secondary" onClick={() => j.reset()}>
            Back to the form
          </button>
        </Show>
      </div>
      <Show when={j.phase() === 'done'}>
        <p class="storage-ok" data-testid="upload-done">
          Uploaded. The CaLab team reviews it next; you see its status under Shares.
        </p>
        <div class="storage-actions">
          <button type="button" class="btn-primary" onClick={() => props.onDone()}>
            See your shares
          </button>
          <button type="button" class="btn-secondary" onClick={() => j.reset()}>
            Share more data
          </button>
        </div>
      </Show>
    </section>
  );
}
