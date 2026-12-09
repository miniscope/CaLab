import { createEffect, createSignal, For, on, Show, type JSX } from 'solid-js';
import { createStore } from 'solid-js/store';
import { confirmAction } from '@calab/ui';
import {
  fieldOptions,
  kindsFor,
  INDICATOR_OPTIONS,
  SCOPE_MODEL_OPTIONS,
  SHARE_APPS,
  SHARE_NOTES_MAX,
  SHARE_TITLE_MAX,
  type ShareApp,
  type ShareKind,
} from '@calab/community';
import { KIND_LABEL, formatBytes } from '../lib/format.ts';
import {
  filesFromDataTransfer,
  filesFromInput,
  stageFiles,
  stagedBytes,
  stagedFileError,
  stagedProblems,
  type IncomingFile,
  type StagedFile,
} from '../lib/staged.ts';
import type { StorageStore } from '../lib/storage-store.ts';
import type { ShareDraft, UploadJob } from '../lib/upload-job.ts';
import { PresetField } from './PresetField.tsx';
import { UploadPanel } from './UploadPanel.tsx';
import { KindList } from './KindList.tsx';

interface FormState {
  app: ShareApp | '';
  title: string;
  notes: string;
  indicator: string;
  species: string;
  brain_region: string;
  scope: string;
  fps: string;
  credit_name: string;
  credit_lab: string;
  rights_attested: boolean;
  protocol_attested: boolean;
  contact_ok: boolean;
  benchmark_ok: boolean;
}

const emptyForm = (): FormState => ({
  app: '',
  title: '',
  notes: '',
  indicator: '',
  species: '',
  brain_region: '',
  scope: '',
  fps: '',
  credit_name: '',
  credit_lab: '',
  rights_attested: false,
  protocol_attested: false,
  contact_ok: false,
  benchmark_ok: false,
});

const APP_HINT: Record<ShareApp, string> = {
  cala: 'cala (raw recordings)',
  cabana: 'CaBaNA (behavior and traces)',
  cadecon: 'CaDecon',
  catune: 'CaTune',
  general: 'General (not for one tool)',
};

const optional = (s: string): string | null => (s.trim() === '' ? null : s.trim());

/** Why the form (apart from the files) cannot be sent yet. */
export function formMissing(f: FormState): string[] {
  const out: string[] = [];
  if (!f.app) out.push('choose the app the data is for');
  if (f.title.trim() === '') out.push('give the share a title');
  if (f.fps.trim() !== '' && !(Number(f.fps) > 0 && Number(f.fps) <= 1000)) {
    out.push('the frame rate must be a number between 0 and 1000');
  }
  if (!f.rights_attested) out.push('confirm that you may share the data');
  if (!f.protocol_attested) out.push('confirm the animal protocol');
  return out;
}

function draftOf(f: FormState, labId: string | null): ShareDraft {
  const meta: Record<string, unknown> = {};
  for (const key of ['indicator', 'species', 'brain_region', 'scope'] as const) {
    const v = optional(f[key]);
    if (v) meta[key] = v;
  }
  if (f.fps.trim() !== '') meta.fps = Number(f.fps);
  return {
    lab_id: labId,
    app: f.app as ShareApp,
    title: f.title.trim(),
    notes: optional(f.notes),
    meta: Object.keys(meta).length > 0 ? meta : null,
    benchmark_ok: f.benchmark_ok,
    rights_attested: f.rights_attested,
    protocol_attested: f.protocol_attested,
    credit_name: optional(f.credit_name),
    credit_lab: optional(f.credit_lab),
    contact_ok: f.contact_ok,
  };
}

export interface NewShareProps {
  store: StorageStore;
  job: UploadJob;
  /** Show the shares (after an upload). */
  onDone: () => void;
}

/** The "New share" tab: resume an unfinished upload, the form, and the upload's progress. */
export function NewShare(props: NewShareProps): JSX.Element {
  const [form, setForm] = createStore<FormState>(emptyForm());
  const [staged, setStaged] = createSignal<StagedFile[]>([]);
  const [skipped, setSkipped] = createSignal<string[]>([]);
  const [tried, setTried] = createSignal(false);
  // eslint-disable-next-line solid/reactivity -- a store object, fixed for the component's life
  const job = props.job;

  // A finished upload clears the form for the next share.
  createEffect(
    on(job.phase, (p) => {
      if (p !== 'done') return;
      setForm(emptyForm());
      setStaged([]);
      setSkipped([]);
      setTried(false);
    }),
  );

  const add = (incoming: IncomingFile[]) => {
    const r = stageFiles(staged(), incoming);
    setStaged(r.staged);
    setSkipped(r.skipped);
  };
  const setKind = (id: number, kind: ShareKind) =>
    setStaged((list) => list.map((s) => (s.id === id ? { ...s, kind } : s)));
  const remove = (id: number) => setStaged((list) => list.filter((s) => s.id !== id));

  const fileProblems = () => stagedProblems(staged(), props.store.spaceLimits());
  const missing = () => formMissing(form);
  const blocked = () =>
    job.pending() !== null ||
    job.phase() !== 'idle' ||
    staged().length === 0 ||
    fileProblems().length > 0 ||
    missing().length > 0;

  async function submit(e: Event): Promise<void> {
    e.preventDefault();
    setTried(true);
    if (blocked()) return;
    await job.start(draftOf(form, props.store.space()), staged(), props.store.spaceName());
  }

  const text = (
    key: 'title' | 'credit_name' | 'credit_lab',
    label: string,
    max: number,
    required = false,
  ) => (
    <label class="storage-field">
      <span class="storage-field__label">
        {label}
        {required ? ' *' : ''}
      </span>
      <input
        type="text"
        value={form[key]}
        maxLength={max}
        required={required}
        data-testid={`field-${key}`}
        onInput={(e) => setForm(key, e.currentTarget.value)}
      />
    </label>
  );
  const check = (
    key: 'rights_attested' | 'protocol_attested' | 'contact_ok' | 'benchmark_ok',
    label: JSX.Element,
  ) => (
    <label class="storage-check">
      <input
        type="checkbox"
        checked={form[key]}
        data-testid={`check-${key}`}
        onChange={(e) => setForm(key, e.currentTarget.checked)}
      />{' '}
      {label}
    </label>
  );
  const scopeOptions = () => [
    ...SCOPE_MODEL_OPTIONS,
    ...fieldOptions().microscopeTypes.filter((t) => !SCOPE_MODEL_OPTIONS.includes(t)),
  ];
  const indicatorOptions = () => {
    const fromDb = fieldOptions().indicators;
    return fromDb.length > 0 ? fromDb : INDICATOR_OPTIONS;
  };

  return (
    <div class="storage-new" data-testid="new-share">
      <Show when={job.pending()}>
        <ResumeSaved job={job} />
      </Show>
      <Show when={job.phase() !== 'idle'}>
        <UploadPanel job={job} onDone={() => props.onDone()} />
      </Show>
      <Show when={job.phase() === 'idle'}>
        <form class="storage-form" onSubmit={(e) => void submit(e)} data-testid="share-form">
          <p class="storage-muted">
            One share holds the files of one session that belong together, e.g. a recording with its
            timestamps and the matching DeepLabCut file. It goes into{' '}
            <strong data-testid="form-space">{props.store.spaceName()}</strong> (change it above).
          </p>

          <fieldset class="storage-group">
            <legend>Files *</legend>
            <FilePicker onFiles={add} />
            <Show when={skipped().length > 0}>
              <p class="storage-muted">
                Left out {skipped().length} hidden or system file{skipped().length === 1 ? '' : 's'}
                .
              </p>
            </Show>
            <Show when={staged().length > 0}>
              <table class="storage-table storage-table--files" data-testid="staged-files">
                <thead>
                  <tr>
                    <th scope="col">File</th>
                    <th scope="col" class="num">
                      Size
                    </th>
                    <th scope="col">Kind</th>
                    <th scope="col">
                      <span class="sr-only">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <For each={staged()}>
                    {(s) => (
                      <tr data-testid="staged-row">
                        <td>
                          <span class="storage-files__name">{s.name}</span>
                          <Show when={s.path !== s.name}>
                            <span class="storage-muted storage-files__path">from {s.path}</span>
                          </Show>
                          <Show when={stagedFileError(s)}>
                            {(e) => <span class="storage-error storage-files__path">{e()}</span>}
                          </Show>
                        </td>
                        <td class="num">{formatBytes(s.file.size)}</td>
                        <td>
                          <Show
                            when={kindsFor(s.name).length > 0}
                            fallback={<span class="storage-muted">none</span>}
                          >
                            <select
                              value={s.kind ?? ''}
                              aria-label={`Kind of ${s.name}`}
                              data-testid="kind-select"
                              onChange={(e) => setKind(s.id, e.currentTarget.value as ShareKind)}
                            >
                              <For each={kindsFor(s.name)}>
                                {(k) => <option value={k}>{KIND_LABEL[k]}</option>}
                              </For>
                            </select>
                          </Show>
                        </td>
                        <td>
                          <button
                            type="button"
                            class="btn-secondary btn-small"
                            aria-label={`Remove ${s.name}`}
                            onClick={() => remove(s.id)}
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
              <p class="storage-muted" data-testid="staged-total">
                {staged().length} file{staged().length === 1 ? '' : 's'},{' '}
                {formatBytes(stagedBytes(staged()))}.{' '}
                <button type="button" class="storage-link" onClick={() => setStaged([])}>
                  Remove all
                </button>
              </p>
            </Show>
            <details class="storage-help">
              <summary>Which files are accepted?</summary>
              <KindList />
            </details>
          </fieldset>

          <fieldset class="storage-group">
            <legend>About the share</legend>
            <label class="storage-field">
              <span class="storage-field__label">For app *</span>
              <select
                value={form.app}
                data-testid="field-app"
                onChange={(e) => setForm('app', e.currentTarget.value as ShareApp | '')}
              >
                <option value="">choose</option>
                <For each={SHARE_APPS}>{(a) => <option value={a}>{APP_HINT[a]}</option>}</For>
              </select>
            </label>
            {text('title', 'Title', SHARE_TITLE_MAX, true)}
            <label class="storage-field">
              <span class="storage-field__label">Notes</span>
              <textarea
                rows={3}
                value={form.notes}
                maxLength={SHARE_NOTES_MAX}
                placeholder="What is in it, anything the CaLab team should know"
                data-testid="field-notes"
                onInput={(e) => setForm('notes', e.currentTarget.value)}
              />
            </label>
          </fieldset>

          <fieldset class="storage-group">
            <legend>Recording (optional)</legend>
            <PresetField
              label="Indicator"
              value={form.indicator}
              options={indicatorOptions()}
              onChange={(v) => setForm('indicator', v)}
            />
            <PresetField
              label="Species"
              value={form.species}
              options={fieldOptions().species}
              onChange={(v) => setForm('species', v)}
            />
            <PresetField
              label="Brain region"
              value={form.brain_region}
              options={fieldOptions().brainRegions}
              onChange={(v) => setForm('brain_region', v)}
            />
            <PresetField
              label="Scope"
              value={form.scope}
              options={scopeOptions()}
              onChange={(v) => setForm('scope', v)}
            />
            <label class="storage-field">
              <span class="storage-field__label">Frame rate (Hz)</span>
              <input
                type="number"
                min="0.1"
                max="1000"
                step="any"
                value={form.fps}
                data-testid="field-fps"
                onInput={(e) => setForm('fps', e.currentTarget.value)}
              />
            </label>
          </fieldset>

          <fieldset class="storage-group">
            <legend>Credit (optional)</legend>
            {text('credit_name', 'Your name', 120)}
            {text('credit_lab', 'Lab', 200)}
          </fieldset>

          <fieldset class="storage-group">
            <legend>Consent</legend>
            {check('rights_attested', <>I may share this data with the CaLab team. *</>)}
            {check(
              'protocol_attested',
              <>The animal work was done under an approved animal protocol. *</>,
            )}
            {check('contact_ok', <>The CaLab team may email me about this share.</>)}
            {check(
              'benchmark_ok',
              <>The CaLab team may use this to develop and benchmark the CaLab tools.</>,
            )}
          </fieldset>

          <Show when={staged().length > 0 && fileProblems().length > 0}>
            <ul class="storage-problems" role="alert" data-testid="file-problems">
              <For each={fileProblems()}>{(p) => <li>{p}</li>}</For>
            </ul>
          </Show>
          <Show when={tried() && (missing().length > 0 || staged().length === 0)}>
            <p class="storage-error" data-testid="form-missing">
              Still needed:{' '}
              {[...(staged().length === 0 ? ['add files'] : []), ...missing()].join('; ')}.
            </p>
          </Show>
          <Show when={job.pending()}>
            <p class="storage-muted">Resume or delete the unfinished upload above first.</p>
          </Show>
          <div class="storage-actions">
            <button
              type="submit"
              class="btn-primary"
              disabled={job.pending() !== null || (tried() && blocked())}
              data-testid="submit-share"
            >
              Check files and upload
            </button>
          </div>
        </form>
      </Show>
    </div>
  );
}

/** Drop zone plus "Choose files" and "Choose a folder". */
function FilePicker(props: { onFiles: (files: IncomingFile[]) => void }): JSX.Element {
  const [over, setOver] = createSignal(false);
  let filesInput!: HTMLInputElement;
  let folderInput!: HTMLInputElement;
  return (
    <div
      class="storage-drop"
      classList={{ 'storage-drop--over': over() }}
      data-testid="drop-zone"
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (e.dataTransfer) void filesFromDataTransfer(e.dataTransfer).then(props.onFiles);
      }}
    >
      <p>Drag files or a folder here, or</p>
      <div class="storage-actions">
        <button type="button" class="btn-secondary" onClick={() => filesInput.click()}>
          Choose files
        </button>
        <button type="button" class="btn-secondary" onClick={() => folderInput.click()}>
          Choose a folder
        </button>
      </div>
      <input
        ref={filesInput}
        type="file"
        multiple
        hidden
        data-testid="file-input"
        onChange={(e) => {
          props.onFiles(filesFromInput(e.currentTarget.files));
          e.currentTarget.value = '';
        }}
      />
      <input
        ref={(el) => {
          folderInput = el;
          el.setAttribute('webkitdirectory', '');
        }}
        type="file"
        hidden
        data-testid="folder-input"
        onChange={(e) => {
          props.onFiles(filesFromInput(e.currentTarget.files));
          e.currentTarget.value = '';
        }}
      />
    </div>
  );
}

/** An upload that did not finish before the page was reloaded: pick the files again, or delete it. */
function ResumeSaved(props: { job: UploadJob }): JSX.Element {
  const [missing, setMissing] = createSignal<string[]>([]);
  const record = () => props.job.pending();
  const total = () => record()?.files.reduce((s, f) => s + f.bytes, 0) ?? 0;

  async function picked(files: IncomingFile[]): Promise<void> {
    setMissing(await props.job.resumeSaved(files));
  }

  async function discard(): Promise<void> {
    const ok = await confirmAction({
      title: 'Delete the unfinished share?',
      message: <p>The files uploaded so far are deleted, and the share is removed.</p>,
      confirmLabel: 'Delete share',
    });
    if (!ok) return;
    try {
      await props.job.discard();
    } catch {
      props.job.forget();
    }
  }

  return (
    <Show when={record()}>
      {(r) => (
        <section class="storage-card storage-resume" data-testid="resume-saved">
          <h3 class="storage-card__title">An upload did not finish</h3>
          <p>
            “{r().title}” in {r().space}: {r().done.length} of {r().files.length} files uploaded (
            {formatBytes(total())} in all). Pick the same files again to continue; files already
            uploaded are skipped and large files resume where they stopped.
          </p>
          <FilePicker onFiles={(f) => void picked(f)} />
          <Show when={missing().length > 0}>
            <p class="storage-error" role="alert" data-testid="resume-missing">
              Not found among the picked files (name and size must match): {missing().join(', ')}
            </p>
          </Show>
          <div class="storage-actions">
            <button
              type="button"
              class="btn-secondary storage-danger"
              onClick={() => void discard()}
            >
              Delete it
            </button>
          </div>
        </section>
      )}
    </Show>
  );
}
