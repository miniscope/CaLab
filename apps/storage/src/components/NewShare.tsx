import { createEffect, createSignal, createUniqueId, For, on, Show, type JSX } from 'solid-js';
import { createStore } from 'solid-js/store';
import { confirmAction } from '@calab/ui';
import {
  EXPRESSION_OPTIONS,
  fieldOptions,
  INDICATOR_OPTIONS,
  PREPARATION_OPTIONS,
  SCOPE_MODEL_OPTIONS,
  SHARE_CREDIT_LAB_MAX,
  SHARE_CREDIT_NAME_MAX,
  SHARE_NOTES_MAX,
  SHARE_PROTOCOL_TEXT,
  SHARE_RIGHTS_TEXT,
  SHARE_TITLE_MAX,
  SHARE_USE_TEXT,
  type ShareKind,
} from '@calab/community';
import { KIND_LABEL, formatBytes } from '../lib/format.ts';
import { fpsFromMiniscopeMeta, isMiniscopeMeta } from '../lib/miniscope-meta.ts';
import {
  ANALYSIS_TOOL_OPTIONS,
  ANNOTATION_TOOL_OPTIONS,
  BEHAVIOR_MEASURES,
  BEHAVIOR_MEASURE_HINT,
  DECONVOLUTION_METHOD_OPTIONS,
  LONG_TEXT_MAX,
  SECTION_LABEL,
  TASK_OPTIONS,
  WANTED,
  allowedKinds,
  consentReady,
  draftOf,
  emptyForm,
  formMissing,
  type FormState,
  type BehaviorMeasure,
  type YesNo,
  type Section,
} from '../lib/share-form.ts';
import {
  filesFromDataTransfer,
  filesFromInput,
  fitKinds,
  kindsWithin,
  stageFiles,
  stagedBytes,
  stagedFileError,
  stagedProblems,
  type IncomingFile,
  type StagedFile,
} from '../lib/staged.ts';
import type { StorageStore } from '../lib/storage-store.ts';
import type { UploadJob } from '../lib/upload-job.ts';
import { PresetField } from './PresetField.tsx';
import { TERMS_ID } from './Terms.tsx';
import { UploadPanel } from './UploadPanel.tsx';
import { KindList } from './KindList.tsx';

export interface NewShareProps {
  store: StorageStore;
  job: UploadJob;
  /** Show the shares (after an upload). */
  onDone: () => void;
}

type TextKey =
  'title' | 'credit_name' | 'credit_lab' | 'led_power' | 'gain' | 'animal_id' | 'session_label';
type NumberKey = 'pixel_size_um' | 'depth_um';
type LongKey = 'notes' | 'task_details' | 'analysis_settings';
type CheckKey = 'rights_attested' | 'protocol_attested' | 'contact_ok';
type YesNoKey = 'ephys' | 'synced' | 'curated' | 'deconvolved';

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
      setFpsFrom(null);
      setStaged([]);
      setSkipped([]);
      setTried(false);
    }),
  );

  /** Set when the frame rate was filled in from a Miniscope metaData.json. */
  const [fpsFrom, setFpsFrom] = createSignal<string | null>(null);

  /** Fill the frame rate from a dropped Miniscope metaData.json, unless one is typed. */
  async function prefillFps(incoming: IncomingFile[]): Promise<void> {
    const meta = incoming.find((f) => isMiniscopeMeta(f.file.name));
    if (!meta || form.fps.trim() !== '') return;
    let fps: number | null;
    try {
      fps = fpsFromMiniscopeMeta(await meta.file.text());
    } catch {
      return; // unreadable: the user types it
    }
    // Typed meanwhile: keep what the user typed.
    if (fps === null || form.fps.trim() !== '') return;
    setForm('fps', String(fps));
    setFpsFrom(meta.path);
  }

  const add = (incoming: IncomingFile[]) => {
    const r = stageFiles(staged(), incoming);
    setStaged(r.staged);
    setSkipped(r.skipped);
    void prefillFps(incoming);
  };
  const setKind = (id: number, kind: ShareKind) =>
    setStaged((list) => list.map((s) => (s.id === id ? { ...s, kind } : s)));
  const remove = (id: number) => setStaged((list) => list.filter((s) => s.id !== id));

  /** The staged files with their kinds fitted to the checked sections. */
  const allowed = () => allowedKinds(form);
  const fitted = () => fitKinds(staged(), allowed());
  const fileProblems = () => stagedProblems(fitted(), props.store.limits());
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
    if (blocked() || !consentReady(form)) return;
    await job.start(draftOf(form), fitted());
  }

  const text = (key: TextKey, label: string, max: number, required = false) => (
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
  const yesNo = (key: YesNoKey, label: string) => (
    <label class="storage-field">
      <span class="storage-field__label">{label}</span>
      <select
        value={form[key]}
        data-testid={`field-${key}`}
        onChange={(e) => setForm(key, e.currentTarget.value as YesNo)}
      >
        <option value="">not given</option>
        <option value="no">no</option>
        <option value="yes">yes</option>
      </select>
    </label>
  );
  const number = (key: NumberKey, label: string, min: string, max: string) => (
    <label class="storage-field">
      <span class="storage-field__label">{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        step="any"
        value={form[key]}
        data-testid={`field-${key}`}
        onInput={(e) => setForm(key, e.currentTarget.value)}
      />
    </label>
  );
  const long = (key: LongKey, label: string, max: number, placeholder: string) => (
    <label class="storage-field">
      <span class="storage-field__label">{label}</span>
      <textarea
        rows={3}
        value={form[key]}
        maxLength={max}
        placeholder={placeholder}
        data-testid={`field-${key}`}
        onInput={(e) => setForm(key, e.currentTarget.value)}
      />
    </label>
  );
  // Each checkbox carries its label text as aria-label too, so every reader
  // of the accessibility tree announces the text, not the bare value "on".
  const check = (key: CheckKey, label: string) => (
    <label class="storage-check">
      <input
        type="checkbox"
        checked={form[key]}
        aria-label={label}
        data-testid={`check-${key}`}
        onChange={(e) => setForm(key, e.currentTarget.checked)}
      />{' '}
      {label}
    </label>
  );
  const toggleMeasure = (m: BehaviorMeasure, on: boolean) =>
    setForm('measures', (list) =>
      on ? [...list.filter((x) => x !== m), m] : list.filter((x) => x !== m),
    );
  /** One section of "What are you sharing?": a checkbox that reveals its fields. */
  const section = (key: Section, hint: string, fields: () => JSX.Element) => {
    const hintId = createUniqueId();
    return (
      <div class="storage-section" classList={{ 'storage-section--open': form[key] }}>
        <label class="storage-check storage-section__toggle">
          <input
            type="checkbox"
            checked={form[key]}
            aria-label={SECTION_LABEL[key]}
            aria-describedby={hintId}
            data-testid={`section-${key}`}
            onChange={(e) => setForm(key, e.currentTarget.checked)}
          />{' '}
          <strong>{SECTION_LABEL[key]}</strong>{' '}
          <span id={hintId} class="storage-muted">
            {hint}
          </span>
        </label>
        <Show when={form[key]}>
          <div class="storage-section__fields" data-testid={`section-${key}-fields`}>
            {fields()}
          </div>
        </Show>
      </div>
    );
  };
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
            timestamps and the matching DeepLabCut file. Only you and the CaLab team see it.
          </p>

          <fieldset class="storage-group" data-testid="what">
            <legend>What are you sharing? *</legend>
            <div class="storage-wanted" data-testid="wanted">
              <p class="storage-wanted__title">What CaLab needs most</p>
              <ul>
                <For each={WANTED}>
                  {(w) => (
                    <li>
                      <strong>{w.title}</strong> ({w.detail})
                    </li>
                  )}
                </For>
              </ul>
            </div>
            <p class="storage-muted">Check every part this share holds.</p>
            {section('raw', 'as recorded, no processing', () => (
              <>
                <label class="storage-field">
                  <span class="storage-field__label">Frame rate (Hz) *</span>
                  <input
                    type="number"
                    min="0.1"
                    max="1000"
                    step="any"
                    value={form.fps}
                    aria-required="true"
                    data-testid="field-fps"
                    onInput={(e) => {
                      setForm('fps', e.currentTarget.value);
                      setFpsFrom(null);
                    }}
                  />
                </label>
                <Show when={fpsFrom()}>
                  {(from) => (
                    <p class="storage-muted storage-field__note" data-testid="fps-from">
                      Filled in from {from()}; change it if it is wrong.
                    </p>
                  )}
                </Show>
                <PresetField
                  label="Indicator"
                  required
                  value={form.indicator}
                  options={indicatorOptions()}
                  onChange={(v) => setForm('indicator', v)}
                />
                <PresetField
                  label="Species"
                  required
                  value={form.species}
                  options={fieldOptions().species}
                  onChange={(v) => setForm('species', v)}
                />
                <PresetField
                  label="Brain region"
                  required
                  value={form.brain_region}
                  options={fieldOptions().brainRegions}
                  onChange={(v) => setForm('brain_region', v)}
                />
                <PresetField
                  label="Scope"
                  required
                  value={form.scope}
                  options={scopeOptions()}
                  onChange={(v) => setForm('scope', v)}
                />
                {number('pixel_size_um', 'Pixel size (µm/pixel)', '0', '100')}
                {number('depth_um', 'Imaging depth (µm)', '0', '10000')}
                <PresetField
                  label="Preparation"
                  value={form.preparation}
                  options={PREPARATION_OPTIONS}
                  onChange={(v) => setForm('preparation', v)}
                />
                <PresetField
                  label="Expression"
                  value={form.expression}
                  options={EXPRESSION_OPTIONS}
                  onChange={(v) => setForm('expression', v)}
                />
                {text('led_power', 'LED power', 64)}
                {text('gain', 'Gain', 64)}
                <p class="storage-muted">
                  Several sessions of the same animal are especially useful. Several animals and
                  sessions can go into one share: choose or drop their folders (e.g. M1/day1,
                  M1/day2, M2/day1); the folder names are kept in the file names.
                </p>
                {text('animal_id', 'Animals (e.g. M1, M2, M3)', 200)}
                {text('session_label', 'Sessions (e.g. days 1 to 5)', 200)}
                {yesNo('ephys', 'Electrophysiology recorded at the same time?')}
                <Show when={form.ephys === 'yes'}>
                  <p class="storage-muted">
                    Very welcome: add the recordings (e.g. .abf, .nwb, .mat, .h5) and say in the
                    notes which cells they belong to.
                  </p>
                </Show>
              </>
            ))}
            {section('behavior', 'tracking, poses or labels, with the task', () => (
              <>
                <fieldset class="storage-measures" data-testid="behavior-measures">
                  <legend class="storage-field__label">What was extracted from the video?</legend>
                  <For each={BEHAVIOR_MEASURES}>
                    {(m) => (
                      <label class="storage-check">
                        <input
                          type="checkbox"
                          checked={form.measures.includes(m)}
                          aria-label={m}
                          data-testid={`measure-${m.replace(/ /g, '-')}`}
                          onChange={(e) => toggleMeasure(m, e.currentTarget.checked)}
                        />{' '}
                        {m} <span class="storage-muted">({BEHAVIOR_MEASURE_HINT[m]})</span>
                      </label>
                    )}
                  </For>
                </fieldset>
                <PresetField
                  label="Task"
                  value={form.task}
                  options={TASK_OPTIONS}
                  onChange={(v) => setForm('task', v)}
                />
                <PresetField
                  label="Tool used"
                  value={form.annotation_tool}
                  options={ANNOTATION_TOOL_OPTIONS}
                  onChange={(v) => setForm('annotation_tool', v)}
                />
                {long(
                  'task_details',
                  'Task details',
                  LONG_TEXT_MAX,
                  'Trial structure, stimuli, timing, arena size, what the labels and keypoints mean',
                )}
                <p class="storage-muted">
                  Include the timestamps of both the scope and the behavior camera: without them the
                  behavior cannot be aligned to the imaging.
                </p>
                {yesNo('synced', 'Timestamps of both cameras included?')}
              </>
            ))}
            {section('analyzed', 'with the tool and settings', () => (
              <>
                <PresetField
                  label="Analysis tool"
                  value={form.analysis_tool}
                  options={ANALYSIS_TOOL_OPTIONS}
                  onChange={(v) => setForm('analysis_tool', v)}
                />
                {long(
                  'analysis_settings',
                  'Settings used',
                  LONG_TEXT_MAX,
                  'The parameters you ran it with (a settings file can also be added to the files)',
                )}
                {yesNo('deconvolved', 'Deconvolution done?')}
                <Show when={form.deconvolved === 'yes'}>
                  <PresetField
                    label="Method"
                    value={form.deconvolution_method}
                    options={DECONVOLUTION_METHOD_OPTIONS}
                    onChange={(v) => setForm('deconvolution_method', v)}
                  />
                </Show>
                {yesNo('curated', 'Cells curated by hand?')}
              </>
            ))}
          </fieldset>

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
                  <For each={fitted()}>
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
                            when={kindsWithin(s.name, allowed()).length > 0}
                            fallback={<span class="storage-muted">none</span>}
                          >
                            <select
                              value={s.kind ?? ''}
                              aria-label={`Kind of ${s.name}`}
                              data-testid="kind-select"
                              onChange={(e) => setKind(s.id, e.currentTarget.value as ShareKind)}
                            >
                              <For each={kindsWithin(s.name, allowed())}>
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
            {text('title', 'Title', SHARE_TITLE_MAX, true)}
            {long(
              'notes',
              'Notes',
              SHARE_NOTES_MAX,
              'What is in it, anything the CaLab team should know',
            )}
          </fieldset>

          <fieldset class="storage-group">
            <legend>Credit *</legend>
            {text('credit_name', 'Your name', SHARE_CREDIT_NAME_MAX, true)}
            {text('credit_lab', 'Lab', SHARE_CREDIT_LAB_MAX, true)}
          </fieldset>

          <fieldset class="storage-group">
            <legend>Consent</legend>
            <p class="storage-muted storage-terms-link">
              <a href={`#${TERMS_ID}`} data-testid="terms-link">
                Read the CaLab Data Sharing Terms
              </a>
            </p>
            {check('rights_attested', `${SHARE_RIGHTS_TEXT} *`)}
            {check('protocol_attested', `${SHARE_PROTOCOL_TEXT} *`)}
            {check('contact_ok', 'The CaLab team may email me with questions about this share')}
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
          <p class="storage-disclaimer" data-testid="use-disclaimer">
            {SHARE_USE_TEXT}
          </p>
          <div class="storage-actions">
            <button
              type="submit"
              class="btn-primary"
              disabled={job.pending() !== null || !consentReady(form) || (tried() && blocked())}
              data-testid="submit-share"
            >
              Check files and upload
            </button>
            <Show when={!consentReady(form)}>
              <span class="storage-muted" data-testid="submit-hint">
                Fill in your name and lab and tick both confirmations to upload.
              </span>
            </Show>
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
            “{r().title}”: {r().done.length} of {r().files.length} files uploaded (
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
