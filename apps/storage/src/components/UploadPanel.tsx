import { For, Match, Show, Switch, type JSX } from 'solid-js';
import { transferStatsText } from '@calab/community';
import { confirmAction, ProgressBar } from '@calab/ui';
import { formatBytes } from '../lib/format.ts';
import type { FileProgress, UploadJob } from '../lib/upload-job.ts';

const pct = (done: number, total: number): number =>
  total <= 0 ? 100 : Math.round(Math.min(1, Math.max(0, done / total)) * 100);

/** "1.2 GB of 4.0 GB · 4.2 MB/s, about 5 min left" (speed only while it moves). */
function transferLine(
  done: number,
  total: number,
  rate: number | null,
  eta: number | null,
  moving: boolean,
): string {
  const bytes = `${formatBytes(done)} of ${formatBytes(total)}`;
  return moving ? `${bytes} · ${transferStatsText(rate, eta)}` : bytes;
}

/** One file: name, bar, percent and bytes; speed and time left while it is the one moving. */
function FileRow(props: {
  file: FileProgress;
  done: number;
  active: boolean;
  verb: string;
  rate: number | null;
  eta: number | null;
}): JSX.Element {
  const f = () => props.file;
  return (
    <li class="storage-upload__file" data-testid="upload-file">
      <span class="storage-files__name">{f().name}</span>
      <ProgressBar
        fraction={f().bytes === 0 ? 1 : props.done / f().bytes}
        state={props.done >= f().bytes && !props.active ? 'complete' : 'idle'}
        aria-label={`${props.verb} ${f().name}`}
      />
      <span class="storage-muted num storage-upload__bytes">
        {pct(props.done, f().bytes)}% · {formatBytes(props.done)} of {formatBytes(f().bytes)}
      </span>
      <Show when={props.active}>
        <span class="storage-muted storage-upload__rate" data-testid="upload-file-rate">
          {transferStatsText(props.rate, props.eta)}
        </span>
      </Show>
    </li>
  );
}

/** Progress of the running upload: hashing, per-file and total progress, pause and resume. */
export function UploadPanel(props: { job: UploadJob; onDone: () => void }): JSX.Element {
  // eslint-disable-next-line solid/reactivity -- a store object, fixed for the component's life
  const j = props.job;
  const sentBytes = () => j.files.reduce((s, f) => s + f.sent, 0);
  const hashedBytes = () => j.files.reduce((s, f) => s + f.hashed, 0);
  const fileList = (field: 'hashed' | 'sent', state: FileProgress['state'], verb: string) => (
    <ul class="storage-upload__files">
      <For each={j.files}>
        {(f) => (
          <FileRow
            file={f}
            done={f[field]}
            active={f.state === state && j.phase() !== 'paused'}
            verb={verb}
            rate={j.rate()}
            eta={j.etaFor(f.bytes - f[field])}
          />
        )}
      </For>
    </ul>
  );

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
            phase={transferLine(
              hashedBytes(),
              j.totalBytes(),
              j.rate(),
              j.etaFor(j.totalBytes() - hashedBytes()),
              true,
            )}
            status="Each file's checksum lets the lab server confirm its copy is exact."
            testid="hash-progress"
          />
          {fileList('hashed', 'hashing', 'Checksum of')}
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
            label="Uploading"
            phase={transferLine(
              sentBytes(),
              j.totalBytes(),
              j.rate(),
              j.etaFor(j.totalBytes() - sentBytes()),
              j.phase() === 'uploading',
            )}
            status={
              j.phase() === 'paused'
                ? 'Paused. Resume picks up where it stopped.'
                : j.phase() === 'finishing'
                  ? 'Checking the uploaded files…'
                  : null
            }
            testid="upload-progress"
          />
          {fileList('sent', 'uploading', 'Upload of')}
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
