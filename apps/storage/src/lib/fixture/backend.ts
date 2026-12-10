// Dev-only fake backend for the Storage page (`?fixture=1`, see flag.ts): a
// signed-in user with five shares in every status, limits with some usage, and an upload that advances on a
// timer (a paused large file resumes where it stopped). Its state is kept in
// localStorage so a reload can resume an upload; `&reset=1` starts afresh.
// Only reached through a dynamic import guarded by FIXTURE_MODE, so it is not
// in production bundles.

import { createSignal } from 'solid-js';
import {
  SHARE_TERMS_VERSION,
  type NewShare,
  type Share,
  type ShareLimits,
  type UploadShareFileOptions,
} from '@calab/community';
import { useBackend, type ApiUser } from '../api.ts';

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const LIMIT = 500 * GiB;
/** What the upload storage may hold at once, waiting for the lab server. */
const GLOBAL_CAP = 1024 * GiB;
/** Other users' shares waiting there (the fixture user does not see them). */
const OTHERS_USED = 300 * GiB;
const OPEN_MAX = 3;
const STATE_KEY = 'calab-storage-fixture-v3';

const ME: ApiUser = { id: 'fixture-me', email: 'you@example.org', app_metadata: {} };

interface State {
  shares: Share[];
  /** Bytes already stored per `<share id>/<file name>` (a paused upload resumes from here). */
  stored: Record<string, number>;
  nextId: number;
}

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString();
}

const hex = (seed: number) => seed.toString(16).padStart(8, '0').repeat(8);

function share(
  id: string,
  p: Partial<Share> & Pick<Share, 'title' | 'app' | 'kinds' | 'files' | 'status'>,
  age: number,
): Share {
  const declared = p.files.reduce((s, f) => s + f.bytes, 0);
  return {
    id,
    user_id: ME.id,
    uploader_email: ME.email!,
    notes: null,
    meta: null,
    declared_bytes: declared,
    benchmark_ok: true,
    rights_attested: true,
    protocol_attested: true,
    credit_name: 'A. You',
    credit_lab: 'Example Imaging Lab',
    contact_ok: true,
    terms_version: SHARE_TERMS_VERSION,
    terms_accepted: true,
    review_note: null,
    backup_removed: false,
    created_at: daysAgo(age),
    updated_at: daysAgo(age),
    uploaded_at: p.status === 'uploading' ? null : daysAgo(age),
    reviewed_at: ['approved', 'backed_up', 'rejected'].includes(p.status) ? daysAgo(age - 1) : null,
    backed_up_at: p.status === 'backed_up' ? daysAgo(age - 1) : null,
    deleted_at: null,
    ...p,
  };
}

function seed(): State {
  const avi = (i: number, bytes: number) => ({
    name: `${i}.avi`,
    bytes,
    sha256: hex(i + 1),
    kind: 'raw-imaging' as const,
  });
  return {
    nextId: 1,
    stored: {},
    shares: [
      share(
        'fx-1',
        {
          title: 'Mouse m7, CA1, session 3',
          app: 'cala',
          kinds: ['raw-imaging'],
          status: 'uploaded',
          notes: 'Miniscope V4, 30 Hz, 600 x 600. Some motion in the last minute.',
          meta: {
            indicator: 'GCaMP6f',
            species: 'mouse',
            brain_region: 'CA1',
            scope: 'UCLA Miniscope V4',
            fps: 30,
            depth_um: 1200,
            preparation: 'GRIN lens',
            expression: 'AAV1-Syn-GCaMP6f',
            led_power: '12 %',
            gain: 'High',
          },
          files: [
            avi(0, 1003 * MiB),
            avi(1, 1003 * MiB),
            avi(2, 612 * MiB),
            { name: 'timeStamps.csv', bytes: 410_112, sha256: hex(90), kind: 'raw-imaging' },
            { name: 'metaData.json', bytes: 1_203, sha256: hex(91), kind: 'raw-imaging' },
          ],
        },
        2,
      ),
      share(
        'fx-2',
        {
          title: 'CA1 traces, deconvolved',
          app: 'general',
          kinds: ['traces'],
          status: 'approved',
          meta: {
            data_types: ['analyzed'],
            analysis_tool: 'Minian',
            analysis_settings: 'Default Minian pipeline; CNMF with 3 iterations, noise freq 0.06.',
            deconvolved: true,
            deconvolution_method: 'CaTune/OASIS',
          },
          files: [{ name: 'traces_m7_s3.npz', bytes: 118 * MiB, sha256: hex(3), kind: 'traces' }],
        },
        9,
      ),
      share(
        'fx-3',
        {
          title: 'Open field, DeepLabCut pose and traces',
          app: 'general',
          kinds: ['behavior', 'traces'],
          status: 'backed_up',
          meta: {
            data_types: ['behavior', 'analyzed'],
            behavior_measures: ['position', 'pose keypoints'],
            task: 'open field',
            annotation_tool: 'DeepLabCut',
            task_details:
              '10 min free exploration in a 40 x 40 cm arena. Labels: nose, ears, tail base; 30 fps behavior camera synced to the scope by TTL.',
            analysis_tool: 'cala',
            deconvolved: false,
          },
          files: [
            {
              name: 'openfield_DLC_resnet50.h5',
              bytes: 23 * MiB,
              sha256: hex(4),
              kind: 'behavior',
            },
            { name: 'openfield_behavcam.mp4', bytes: 2150 * MiB, sha256: hex(5), kind: 'behavior' },
            { name: 'traces.npy', bytes: 64 * MiB, sha256: hex(6), kind: 'traces' },
          ],
        },
        21,
      ),
      share(
        'fx-4',
        {
          title: 'CaDecon results, batch 2',
          app: 'general',
          kinds: ['results'],
          meta: {
            data_types: ['analyzed'],
            analysis_tool: 'CaDecon',
            deconvolved: true,
            deconvolution_method: 'CaDecon',
          },
          status: 'rejected',
          review_note: 'Same files as an earlier share; please delete one of them.',
          files: [{ name: 'results.zip', bytes: 45 * MiB, sha256: hex(7), kind: 'results' }],
        },
        14,
      ),
      share(
        'fx-5',
        {
          title: 'Striatum session (upload not finished)',
          app: 'general',
          kinds: ['raw-imaging', 'other'],
          status: 'uploading',
          meta: {
            data_types: ['raw'],
            indicator: 'GCaMP7f',
            species: 'mouse',
            brain_region: 'dorsal striatum',
            scope: 'Inscopix nVista',
            fps: 20,
            pixel_size_um: 1.2,
            preparation: 'GRIN lens + prism',
          },
          files: [
            { name: 'striatum_session1.tif', bytes: 12 * GiB, sha256: hex(8), kind: 'raw-imaging' },
            { name: 'protocol.pdf', bytes: 2 * MiB, sha256: hex(9), kind: 'other' },
          ],
        },
        1,
      ),
    ],
  };
}

function load(): State {
  try {
    if (new URLSearchParams(location.search).get('reset') === '1') {
      localStorage.removeItem(STATE_KEY);
    }
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) return JSON.parse(raw) as State;
  } catch {
    // fall through to the seed
  }
  return seed();
}

const state: State = load();

function save(): void {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // only the reload-resume is lost
  }
}

/** Errors as the edge function words them, with an HTTP status. */
class FixtureError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A short network round trip. */
const rtt = () => wait(250 + Math.random() * 250);

const counts = (s: Share) => s.status !== 'rejected' && s.status !== 'deleted';

function used(filter: (s: Share) => boolean): number {
  return state.shares
    .filter((s) => counts(s) && filter(s))
    .reduce((a, s) => a + s.declared_bytes, 0);
}

function limits(): ShareLimits {
  // The lab server has pulled a share with backed_up_at: it left the upload storage.
  const total = used((s) => s.backed_up_at === null) + OTHERS_USED;
  return {
    tier: 'approved',
    max_share_bytes: LIMIT,
    open_max: OPEN_MAX,
    open_used: state.shares.filter(
      (s) => s.user_id === ME.id && (s.status === 'uploading' || s.status === 'uploaded'),
    ).length,
    user: { limit: LIMIT, used: used((s) => s.user_id === ME.id) },
    full_user_limit: LIMIT,
    new_pool_free: null,
    global_free: Math.max(0, GLOBAL_CAP - total),
    global_cap: GLOBAL_CAP,
    global_used: total,
  };
}

function findShare(id: string): Share {
  const s = state.shares.find((x) => x.id === id);
  if (!s) throw new FixtureError('share not found', 404);
  return s;
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The upload was aborted', 'AbortError');
}

/** Fake transfer: about 150 MB/s, at least 1.5 s and at most 8 s per file. */
async function fakeUpload(
  shareId: string,
  file: Blob & { name: string },
  opts: UploadShareFileOptions = {},
): Promise<void> {
  await rtt();
  const sh = findShare(shareId);
  if (sh.status !== 'uploading') throw new FixtureError('this share is not uploading', 409);
  const declared = sh.files.find((f) => f.name === file.name);
  if (!declared) throw new FixtureError(`${file.name} is not a file of this share`);
  if (declared.bytes !== file.size) throw new FixtureError(`${file.name}: size does not match`);
  const key = `${shareId}/${file.name}`;
  const total = file.size;
  // Small files start over; large ones (multipart) resume from the parts stored.
  let sent = total > 100 * MiB ? (state.stored[key] ?? 0) : 0;
  const seconds = Math.min(8, Math.max(1.5, total / (150 * 1e6)));
  const step = Math.max(1, total / (seconds * 10));
  opts.onProgress?.(sent, total);
  while (sent < total) {
    if (opts.signal?.aborted) throw abortError(opts.signal);
    await wait(100);
    if (opts.signal?.aborted) throw abortError(opts.signal);
    sent = Math.min(total, sent + step);
    state.stored[key] = sent;
    opts.onProgress?.(sent, total);
  }
  save();
}

const [user, setUser] = createSignal<ApiUser | null>(ME);

/** Swap the Storage page's backend for this fake one. */
export function installFixtureBackend(): void {
  console.info('[storage] fixture mode: fake backend, nothing is sent anywhere');
  useBackend({
    enabled: true,
    user,
    authLoading: () => false,
    signIn: async () => {
      setTimeout(() => setUser(ME), 1500);
      return { error: null };
    },
    signOut: async () => {
      setUser(null);
    },
    getShareLimits: async () => {
      await rtt();
      return limits();
    },
    listShares: async (opts: { includeDeleted?: boolean } = {}) => {
      await rtt();
      return state.shares
        .filter((s) => s.user_id === ME.id && (opts.includeDeleted || s.status !== 'deleted'))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
    },
    createShare: async (s: NewShare) => {
      await rtt();
      if (!s.credit_name?.trim()) {
        throw new FixtureError('credit_name is required: your name, for credit');
      }
      if (s.terms_accepted !== true) {
        throw new FixtureError('terms_accepted must be true: please agree to the sharing terms');
      }
      if (s.terms_version !== SHARE_TERMS_VERSION) {
        throw new FixtureError(
          `terms_version must be ${SHARE_TERMS_VERSION}: please agree to the current sharing terms`,
        );
      }
      if (!s.credit_lab?.trim()) {
        throw new FixtureError('credit_lab is required: the name of your lab, for credit');
      }
      const l = limits();
      const bytes = s.files.reduce((a, f) => a + f.bytes, 0);
      if (l.open_used >= l.open_max) {
        throw new FixtureError(
          `you already have ${l.open_used} shares uploading or awaiting review`,
          429,
        );
      }
      if (bytes > l.max_share_bytes)
        throw new FixtureError('this share is larger than the limit', 413);
      if (l.user.used + bytes > l.user.limit)
        throw new FixtureError('this share does not fit your storage', 413);
      const id = `fixture-share-${state.nextId++}`;
      const now = new Date().toISOString();
      state.shares.push({
        ...share(id, { ...s, status: 'uploading', files: s.files }, 0),
        notes: s.notes ?? null,
        meta: s.meta ?? null,
        credit_name: s.credit_name,
        credit_lab: s.credit_lab,
        created_at: now,
        updated_at: now,
      });
      save();
      return id;
    },
    uploadShareFile: fakeUpload,
    finishShare: async (id) => {
      await rtt();
      const sh = findShare(id);
      const missing = sh.files.filter((f) => (state.stored[`${id}/${f.name}`] ?? 0) < f.bytes);
      if (missing.length > 0) {
        throw new FixtureError(`not uploaded yet: ${missing.map((f) => f.name).join(', ')}`, 409);
      }
      sh.status = 'uploaded';
      sh.uploaded_at = sh.updated_at = new Date().toISOString();
      save();
      return 'uploaded';
    },
    deleteShare: async (id) => {
      await rtt();
      const sh = findShare(id);
      if (sh.user_id !== ME.id) throw new FixtureError('share not found', 404);
      if (sh.status === 'deleted') return;
      if (sh.status !== 'uploading') {
        throw new FixtureError(
          'only the CaLab team can delete a finished share; ask them to delete it',
          403,
        );
      }
      sh.status = 'deleted';
      sh.deleted_at = sh.updated_at = new Date().toISOString();
      save();
    },
  });
}
