/**
 * "Share data" (docs/data-sharing.md): share the open recording, lossless, with
 * its metadata, through CaLab storage (app `cala`, kind `raw-imaging`), into the
 * sharer's personal space or one of their labs. Collapsed to one button at the
 * bottom of the Run tab; nothing is encoded or uploaded until the sharer is
 * signed in, has filled the form and ticked both consent boxes.
 *
 * The share itself runs in the app-level `ShareUiStore` (so it keeps going
 * while the tab is hidden); this panel is its form, progress and the sharer's
 * "My shared recordings" list.
 */
import { createEffect, createSignal, For, on, Show, type JSX } from 'solid-js';
import { createStore } from 'solid-js/store';
import { calabHomeUrl, ProgressBar } from '@calab/ui';
import { AuthGate } from '@calab/community-ui';
import {
  donationAuthLoading,
  donationUser,
  fieldOptions,
  loadFieldOptions,
  signInForDonation,
  signOutDonation,
  type Share,
  type ShareStatus,
  BEHAVIOR_OPTIONS,
  EXPRESSION_OPTIONS,
  PREPARATION_OPTIONS,
  SCOPE_MODEL_OPTIONS,
  SHARE_NOTES_MAX,
  SHARE_TITLE_MAX,
} from '@calab/community';
import type { FrameSourceInfo } from '../lib/frame-source.ts';
import { PresetField } from './PresetField.tsx';
import { recordingSidecars } from '../lib/frame-source.ts';
import { bytesPerPixelFor } from '../lib/share-encode.ts';
import {
  buildMetaJson,
  estimateShareBytes,
  formatBytes,
  limitsError,
  type RecordingMeta,
  type ShareJob,
  type SharePhase,
} from '../lib/share-runner.ts';
import {
  BENCHMARK_OK_TEXT,
  WHO_SEES_TEXT,
  emptyForm,
  missingFields,
  type ShareForm,
} from '../lib/share-form.ts';
import { DELETABLE, type ShareUiStore } from '../lib/share-store.ts';
import type { ShareSource } from '../workers/share-types.ts';

/** Status labels of the "My shared recordings" list. */
export const STATUS_LABEL: Record<ShareStatus, string> = {
  uploading: 'uploading',
  uploaded: 'awaiting review',
  approved: 'approved',
  backed_up: 'backed up',
  rejected: 'rejected',
  deleted: 'deleted',
};

/** The Storage page, beside this app on every CaLab site (`../Storage/` past a release folder). */
export function storagePageUrl(): string {
  return `${calabHomeUrl(window.location.href, import.meta.env.BASE_URL)}Storage/`;
}

const optional = (s: string): string | null => (s.trim() === '' ? null : s.trim());

export interface SharePanelProps {
  share: ShareUiStore;
  info: FrameSourceInfo;
  /** The open recording's files (null: nothing that can be shared). */
  source: ShareSource | null;
  label: string;
  version: string;
}

function signedInUser() {
  const u = donationUser();
  return u && !u.is_anonymous ? u : null;
}

function SignIn(props: { prompt: string }): JSX.Element {
  return (
    <div class="cala-share__auth">
      <p class="cala-muted">{props.prompt}</p>
      <AuthGate
        user={donationUser}
        authLoading={donationAuthLoading}
        signInWithEmail={signInForDonation}
        signOut={signOutDonation}
        prompt="Sign in to share or to see your shared recordings"
      />
    </div>
  );
}

export function SharePanel(props: SharePanelProps): JSX.Element {
  const [open, setOpen] = createSignal(false);

  // Field options, and the sharer's list, labs and limits, once the panel is open and someone is signed in.
  createEffect(
    on([open, signedInUser], ([o, u]) => {
      if (!o) return;
      void loadFieldOptions();
      if (u) void props.share.refresh();
    }),
  );

  const expanded = () => open() || props.share.phase().kind !== 'idle';

  return (
    <section class="cala-share" aria-labelledby="cala-share-title" data-testid="share">
      <div class="cala-share__cta">
        <h2 id="cala-share-title" class="cala-share__title">
          Share data
        </h2>
        <p class="cala-share__lead">
          Share this recording with the CaLab team through CaLab storage (only after you fill in a
          form). A single recording is enough: the raw video as recorded, no processing needed.
        </p>
        <ul class="cala-share__why">
          <li>
            <strong>cala gets better on your kind of data.</strong> If you allow it, the CaLab team
            develops and benchmarks the tools on your recording.
          </li>
          <li>
            <strong>Private.</strong> Only you, your lab (if you pick one) and the CaLab team see
            it. Nothing is public.
          </li>
          <li>
            <strong>Credit.</strong> Our own papers acknowledge every lab whose data they use.
          </li>
        </ul>
        <Show when={!expanded()}>
          <button
            type="button"
            class="cala-share__button"
            data-testid="share-open"
            onClick={() => setOpen(true)}
          >
            Share data
          </button>
        </Show>
      </div>
      <Show when={expanded()}>
        <p class="cala-muted">
          The raw frames are compressed without loss in this browser and uploaded with the metadata
          below. File paths are never sent, only file names. Delete a share at any time under "My
          shared recordings" below or on the Storage page.
        </p>
        <Show
          when={signedInUser()}
          fallback={
            <SignIn prompt="Sharing needs a sign-in with your email address (separate from other CaLab sign-ins)." />
          }
        >
          <Show
            when={props.share.phase().kind === 'idle'}
            fallback={<ShareProgress share={props.share} />}
          >
            <ShareFormView
              info={props.info}
              source={props.source}
              label={props.label}
              version={props.version}
              share={props.share}
              onClose={() => setOpen(false)}
            />
          </Show>
          <MyShares share={props.share} />
        </Show>
      </Show>
    </section>
  );
}

/**
 * "My shared recordings" on the start page: a sharer can check their cala
 * shares (status, delete) without opening a recording.
 */
export function MySharesEntry(props: { share: ShareUiStore }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  createEffect(
    on([open, signedInUser], ([o, u]) => {
      if (o && u) void props.share.refresh();
    }),
  );
  return (
    <section class="cala-share-entry" data-testid="my-shares-entry">
      <button type="button" class="cala-share__link" onClick={() => setOpen((v) => !v)}>
        {open() ? 'Hide my shared recordings' : 'My shared recordings'}
      </button>
      <Show when={open()}>
        <Show
          when={signedInUser()}
          fallback={<SignIn prompt="Sign in with the email you shared with." />}
        >
          <MyShares share={props.share} />
        </Show>
      </Show>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------

export function ShareFormView(props: SharePanelProps & { onClose: () => void }): JSX.Element {
  // eslint-disable-next-line solid/reactivity -- initial values only
  const fpsKnown = props.info.fps;
  // eslint-disable-next-line solid/reactivity -- initial values only
  const [form, setForm] = createStore<ShareForm>(emptyForm(fpsKnown, props.label));
  const [submitError, setSubmitError] = createSignal<string | null>(null);

  const bpp = (): 1 | 2 | null => {
    try {
      return bytesPerPixelFor(props.info.bitDepth);
    } catch {
      return null;
    }
  };
  const estimate = () =>
    estimateShareBytes(props.info.frameCount, props.info.width, props.info.height, bpp() ?? 1);
  const labId = (): string | null => (form.lab_id === '' ? null : form.lab_id);
  const space = () => {
    const l = props.share.limits();
    if (!l) return null;
    const id = labId();
    return id === null ? l.personal : (l.labs.find((x) => x.lab_id === id) ?? null);
  };
  const limitsBlock = (): string | null => {
    const l = props.share.limits();
    return l ? limitsError(l, labId(), estimate(), true) : null;
  };
  const fps = () => Number(form.fps);
  const missing = (): string[] => missingFields(form);
  const blocked = (): string | null => {
    if (!props.source) return 'This recording cannot be shared (no files to read).';
    if (bpp() === null) return `${props.info.bitDepth}-bit video cannot be shared.`;
    const refused = limitsBlock();
    if (refused) return refused;
    if (props.share.active()) return 'Another share is running.';
    return null;
  };

  async function timestampsOf(source: ShareSource): Promise<Uint8Array | undefined> {
    const entries =
      'entries' in source
        ? source.entries
        : source.sessions.length === 1
          ? source.sessions[0].entries
          : null;
    // Several sessions: their timestamps are separate files; none is sent.
    if (!entries) return undefined;
    const { timeStamps } = recordingSidecars(entries);
    return timeStamps ? new Uint8Array(await timeStamps.arrayBuffer()) : undefined;
  }

  async function submit(e: Event): Promise<void> {
    e.preventDefault();
    setSubmitError(null);
    const source = props.source;
    const b = bpp();
    if (!source || b === null || blocked() || missing().length > 0) return;
    const i = props.info;
    const meta: RecordingMeta = {
      indicator: form.indicator.trim(),
      species: form.species.trim(),
      brain_region: form.brain_region.trim(),
      scope: form.scope.trim(),
      expression: optional(form.expression),
      preparation: optional(form.preparation),
      behavior: optional(form.behavior),
      depth_um: form.depth_um.trim() === '' ? null : Number(form.depth_um),
      led_power: optional(form.led_power),
      fps: fps(),
      width: i.width,
      height: i.height,
      n_frames: i.frameCount,
      bytes_per_pixel: b,
      cala_version: props.version,
      dataset_hash: null,
    };
    try {
      const job: ShareJob = {
        share: {
          lab_id: labId(),
          title: form.title.trim(),
          notes: optional(form.notes),
          meta,
          benchmark_ok: form.benchmark_ok,
          rights_attested: form.rights_attested,
          protocol_attested: form.protocol_attested,
          credit_name: optional(form.credit_name),
          credit_lab: optional(form.credit_lab),
          // Signing in with an email already lets the team reach the sharer (no separate opt-in).
          contact_ok: true,
        },
        encode: {
          source,
          fps: fps(),
          expect: {
            width: i.width,
            height: i.height,
            frameCount: i.frameCount,
            bitDepth: i.bitDepth,
          },
        },
        timestamps: await timestampsOf(source),
        metaJson: buildMetaJson(i, props.version, fps()),
      };
      await props.share.start(job, props.label);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    }
  }

  const text = (
    key: 'title' | 'led_power' | 'credit_name' | 'credit_lab',
    label: string,
    opts: { required?: boolean; max?: number; placeholder?: string } = {},
  ) => (
    <label class="cala-share__field">
      <span>
        {label}
        {opts.required ? ' *' : ''}
      </span>
      <input
        type="text"
        value={form[key]}
        maxLength={opts.max ?? 128}
        placeholder={opts.placeholder}
        required={opts.required}
        onInput={(e) => setForm(key, e.currentTarget.value)}
      />
    </label>
  );

  /** Fields with presets: a dropdown, or "Other…" for a custom value. */
  type PresetKey =
    'indicator' | 'species' | 'brain_region' | 'expression' | 'preparation' | 'behavior' | 'scope';
  const preset = (
    key: PresetKey,
    label: string,
    options: readonly string[],
    opts: { required?: boolean; max?: number; placeholder?: string } = {},
  ) => (
    <PresetField
      label={label}
      value={form[key]}
      options={options}
      required={opts.required}
      max={opts.max}
      placeholder={opts.placeholder}
      onChange={(v) => setForm(key, v)}
    />
  );
  /** Specific models first, then the generic types. */
  const scopeOptions = () => [
    ...SCOPE_MODEL_OPTIONS,
    ...fieldOptions().microscopeTypes.filter((t) => !SCOPE_MODEL_OPTIONS.includes(t)),
  ];

  return (
    <form class="cala-share__form" onSubmit={(e) => void submit(e)} data-testid="share-form">
      <fieldset class="cala-share__group">
        <legend>Recording</legend>
        <dl class="cala-info">
          <dt>Frame size</dt>
          <dd>
            {props.info.width} x {props.info.height} px, {props.info.bitDepth}-bit
            {bpp() ? ` (${bpp()} byte${bpp() === 1 ? '' : 's'} per pixel)` : ''}
          </dd>
          <dt>Frames</dt>
          <dd>{props.info.frameCount.toLocaleString()}</dd>
          <dt>Frame rate</dt>
          <dd>
            <Show
              when={fpsKnown === null}
              fallback={`${fpsKnown!.toFixed(2)} Hz (from ${props.info.fpsSource})`}
            >
              <input
                class="cala-share__fps"
                type="number"
                min="0.1"
                max="1000"
                step="any"
                required
                value={form.fps}
                aria-label="Frame rate, Hz"
                onInput={(e) => setForm('fps', e.currentTarget.value)}
              />{' '}
              Hz <span class="cala-muted">(not in the files: please enter it)</span>
            </Show>
          </dd>
          <dt>Upload</dt>
          <dd data-testid="share-estimate">
            about {formatBytes(estimate())}{' '}
            <span class="cala-muted">(lossless, ~1.65x smaller than the raw frames)</span>
          </dd>
        </dl>
      </fieldset>

      <fieldset class="cala-share__group">
        <legend>Share</legend>
        {text('title', 'Title', { required: true, max: SHARE_TITLE_MAX })}
        <label class="cala-share__field">
          <span>Space</span>
          <select
            value={form.lab_id}
            aria-label="Space"
            data-testid="share-space"
            onChange={(e) => setForm('lab_id', e.currentTarget.value)}
          >
            <option value="">Personal</option>
            <For each={props.share.labs()}>
              {(lab) => <option value={lab.id}>{lab.name}</option>}
            </For>
          </select>
        </label>
        <Show when={props.share.limits()}>
          {(l) => (
            <p class="cala-muted" data-testid="share-usage">
              <Show when={space()}>
                {(s) => (
                  <>
                    {formatBytes(s().used)} of {formatBytes(s().limit)} used in this space.{' '}
                  </>
                )}
              </Show>
              Shares uploading or awaiting review: {l().open_used} of {l().open_max}.
            </p>
          )}
        </Show>
        <p class="cala-muted">
          Create a lab or add members on the{' '}
          <a href={storagePageUrl()} target="_blank" rel="noopener">
            Storage page
          </a>
          .
        </p>
      </fieldset>

      <fieldset class="cala-share__group">
        <legend>Biology</legend>
        {preset('indicator', 'Indicator', fieldOptions().indicators, { required: true })}
        {preset('species', 'Species', fieldOptions().species, { required: true })}
        {preset('brain_region', 'Brain region', fieldOptions().brainRegions, { required: true })}
        {preset('expression', 'Expression', EXPRESSION_OPTIONS, {
          placeholder: 'virus or transgenic line',
        })}
        {preset('preparation', 'Preparation', PREPARATION_OPTIONS)}
        {preset('behavior', 'Behavior', BEHAVIOR_OPTIONS, { max: 256 })}
      </fieldset>

      <fieldset class="cala-share__group">
        <legend>Optics</legend>
        {preset('scope', 'Scope', scopeOptions(), { required: true })}
        <label class="cala-share__field">
          <span>Depth (um)</span>
          <input
            type="number"
            min="0"
            max="10000"
            step="any"
            value={form.depth_um}
            onInput={(e) => setForm('depth_um', e.currentTarget.value)}
          />
        </label>
        {text('led_power', 'LED power', { max: 64 })}
      </fieldset>

      <fieldset class="cala-share__group" data-testid="share-who">
        <legend>Who sees it?</legend>
        <p class="cala-share__note" data-testid="share-who-text">
          {WHO_SEES_TEXT}
        </p>
        <label class="cala-share__check">
          <input
            type="checkbox"
            checked={form.benchmark_ok}
            data-testid="share-benchmark"
            onChange={(e) => setForm('benchmark_ok', e.currentTarget.checked)}
          />{' '}
          {BENCHMARK_OK_TEXT}
        </label>
      </fieldset>

      <fieldset class="cala-share__group">
        <legend>Consent</legend>
        <label class="cala-share__check">
          <input
            type="checkbox"
            checked={form.rights_attested}
            data-testid="share-rights"
            onChange={(e) => setForm('rights_attested', e.currentTarget.checked)}
          />{' '}
          I have the right to share this data with the CaLab team. *
        </label>
        <label class="cala-share__check">
          <input
            type="checkbox"
            checked={form.protocol_attested}
            data-testid="share-protocol"
            onChange={(e) => setForm('protocol_attested', e.currentTarget.checked)}
          />{' '}
          The recordings were made under an approved animal protocol. *
        </label>
      </fieldset>

      <fieldset class="cala-share__group">
        <legend>Credit</legend>
        {text('credit_name', 'Name', { required: true, max: 100 })}
        {text('credit_lab', 'Lab', {
          required: true,
          max: 100,
          placeholder: 'lab name, institution',
        })}
        <label class="cala-share__field">
          <span>Notes</span>
          <textarea
            maxLength={SHARE_NOTES_MAX}
            rows={2}
            value={form.notes}
            onInput={(e) => setForm('notes', e.currentTarget.value)}
          />
        </label>
      </fieldset>

      <Show when={blocked()}>
        {(b) => (
          <p class="cala-warning" data-testid="share-blocked">
            {b()}
          </p>
        )}
      </Show>
      <Show when={!blocked() && missing().length > 0}>
        <p class="cala-muted">Still needed: {missing().join(', ')}.</p>
      </Show>
      <Show when={submitError()}>
        {(m) => (
          <div class="error-card" role="alert">
            {m()}
          </div>
        )}
      </Show>
      <p class="cala-share__actions">
        <button
          type="submit"
          class="btn-primary btn-small"
          data-testid="share-submit"
          disabled={blocked() !== null || missing().length > 0}
        >
          Compress and upload
        </button>{' '}
        <button type="button" class="btn-secondary btn-small" onClick={() => props.onClose()}>
          Close
        </button>
      </p>
      <p class="cala-muted">
        The recording is first compressed into this browser's storage (it needs about the upload
        size free on disk), then uploaded. Keep this tab open until it is done.
      </p>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

function phaseText(p: SharePhase): { text: string; fraction: number | null } {
  switch (p.kind) {
    case 'checking':
      return { text: 'Checking your storage limits...', fraction: null };
    case 'encoding':
      return {
        text: `Compressing: frame ${p.frames.toLocaleString()} of ${p.totalFrames.toLocaleString()}, ${p.chunks} chunk${p.chunks === 1 ? '' : 's'} (${formatBytes(p.bytes)})`,
        fraction: p.totalFrames > 0 ? p.frames / p.totalFrames : 0,
      };
    case 'hashing':
      return {
        text: `Checksumming file ${p.index + 1} of ${p.count} (${p.name}): ${formatBytes(p.doneBytes)} of ${formatBytes(p.totalBytes)}`,
        fraction: p.totalBytes > 0 ? p.doneBytes / p.totalBytes : 0,
      };
    case 'creating':
      return {
        text: `Registering the share (${formatBytes(p.bytes)})...`,
        fraction: null,
      };
    case 'uploading':
      return {
        text: `Uploading file ${p.index + 1} of ${p.count} (${p.name}): ${formatBytes(p.sentBytes)} of ${formatBytes(p.totalBytes)}`,
        fraction: p.totalBytes > 0 ? p.sentBytes / p.totalBytes : 0,
      };
    case 'finishing':
      return { text: 'Checking the uploaded files...', fraction: 1 };
    default:
      return { text: '', fraction: null };
  }
}

function ShareProgress(props: { share: ShareUiStore }): JSX.Element {
  const d = () => props.share;
  const p = () => d().phase();
  return (
    <div class="cala-share__progress" data-testid="share-progress">
      <Show when={d().label()}>
        {(l) => (
          <p class="cala-muted">
            Recording: <span class="cala-share__label">{l()}</span>
          </p>
        )}
      </Show>
      <Show when={d().active()}>
        <ProgressBar
          fraction={phaseText(p()).fraction ?? 0}
          state="running"
          label={phaseText(p()).text}
          showPct={phaseText(p()).fraction !== null}
          testid="share-progress-bar"
        />
        <p class="cala-share__actions">
          <button
            type="button"
            class="btn-secondary btn-small"
            data-testid="share-cancel"
            onClick={() => d().cancel()}
          >
            Cancel
          </button>
        </p>
      </Show>
      <Show when={p().kind === 'done' ? (p() as { bytes: number }) : null}>
        {(done) => (
          <p class="cala-share__done" role="status">
            Thank you! Your share ({formatBytes(done().bytes)}) arrived and awaits review by the
            CaLab team.{' '}
            <button type="button" class="btn-secondary btn-small" onClick={() => d().reset()}>
              Done
            </button>
          </p>
        )}
      </Show>
      <Show when={p().kind === 'cancelled'}>
        <p class="cala-muted" role="status">
          Cancelled; nothing was kept.{' '}
          <button type="button" class="btn-secondary btn-small" onClick={() => d().reset()}>
            Back to the form
          </button>
        </p>
      </Show>
      <Show when={p().kind === 'error' ? (p() as { message: string; resumable: boolean }) : null}>
        {(err) => (
          <div class="error-card" role="alert" data-testid="share-error">
            <span>{err().message}</span>
            <p class="cala-share__actions">
              <Show
                when={err().resumable}
                fallback={
                  <button type="button" class="btn-secondary btn-small" onClick={() => d().reset()}>
                    Back to the form
                  </button>
                }
              >
                <button
                  type="button"
                  class="btn-primary btn-small"
                  data-testid="share-resume"
                  onClick={() => void d().resume()}
                >
                  Try again
                </button>{' '}
                <button
                  type="button"
                  class="btn-secondary btn-small"
                  onClick={() => void d().discard()}
                >
                  Discard
                </button>
              </Show>
            </p>
          </div>
        )}
      </Show>
    </div>
  );
}

// ---------------------------------------------------------------------------
// My shared recordings
// ---------------------------------------------------------------------------

/** A short description of a cala share from its meta: indicator, region, scope. */
function describe(row: Share): string {
  const m = row.meta ?? {};
  return ['indicator', 'brain_region', 'scope']
    .map((k) => m[k])
    .filter((v): v is string => typeof v === 'string' && v !== '')
    .join(', ');
}

export function MyShares(props: { share: ShareUiStore }): JSX.Element {
  const d = () => props.share;
  const [showDeleted, setShowDeleted] = createSignal(false);
  const deletedCount = () =>
    d()
      .shares()
      .filter((r) => r.status === 'deleted').length;
  const shown = () =>
    d()
      .shares()
      .filter((r) => showDeleted() || r.status !== 'deleted');
  /** The share this tab is uploading right now (its row says "uploading"). */
  const liveId = () => {
    const p = d().phase();
    return p.kind === 'uploading' || p.kind === 'finishing' ? p.shareId : null;
  };
  const statusLabel = (row: Share): string =>
    row.status === 'uploading' && row.id !== liveId()
      ? 'upload not finished (delete to remove it)'
      : (STATUS_LABEL[row.status] ?? row.status);
  function remove(row: Share): void {
    const ok = window.confirm(
      `Delete the share "${row.title}" of ${row.created_at.slice(0, 10)}? Its files are deleted from CaLab storage and from the lab server's backup.`,
    );
    if (ok) void d().remove(row.id);
  }
  return (
    <section class="cala-share__mine" aria-label="My shared recordings" data-testid="my-shares">
      <h3 class="cala-share__subtitle">
        My shared recordings{' '}
        <button
          type="button"
          class="btn-secondary btn-small"
          disabled={d().listState().loading}
          onClick={() => void d().refresh()}
        >
          Refresh
        </button>
      </h3>
      <Show when={d().listState().error}>
        {(m) => (
          <div class="error-card" role="alert">
            {m()}
          </div>
        )}
      </Show>
      <Show
        when={shown().length > 0}
        fallback={
          <p class="cala-muted">
            {d().listState().loading ? 'Loading...' : 'No shared recordings yet.'}
          </p>
        }
      >
        <ul class="cala-share__list">
          <For each={shown()}>
            {(row) => (
              <li class="cala-share__item" data-testid="my-share">
                <span>
                  {row.created_at.slice(0, 10)}: {row.title}{' '}
                  <span class="cala-muted">
                    ({[describe(row), formatBytes(row.declared_bytes)].filter(Boolean).join(', ')})
                  </span>
                </span>
                <span class="cala-share__status">
                  <span title={row.review_note ?? undefined} data-testid="my-share-status">
                    {statusLabel(row)}
                  </span>
                  <Show when={DELETABLE.has(row.status)}>
                    {' '}
                    <button
                      type="button"
                      class="btn-secondary btn-small"
                      onClick={() => remove(row)}
                    >
                      Delete
                    </button>
                  </Show>
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={deletedCount() > 0}>
        <button type="button" class="cala-share__link" onClick={() => setShowDeleted((v) => !v)}>
          {showDeleted() ? 'Hide' : 'Show'} deleted ({deletedCount()})
        </button>
      </Show>
      <p class="cala-muted">
        <a href={storagePageUrl()} target="_blank" rel="noopener" data-testid="storage-link">
          Manage all your shares on the Storage page
        </a>
      </p>
    </section>
  );
}
