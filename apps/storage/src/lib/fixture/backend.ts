// Dev-only fake backend for the Storage page (`?fixture=1`, see flag.ts): a
// signed-in user, a personal space and one lab with two members, shares in
// every status, limits with some usage, and an upload that advances on a
// timer (a paused large file resumes where it stopped). Its state is kept in
// localStorage so a reload can resume an upload; `&reset=1` starts afresh.
// Only reached through a dynamic import guarded by FIXTURE_MODE, so it is not
// in production bundles.

import { createSignal } from 'solid-js';
import type {
  Lab,
  LabMember,
  LabRole,
  NewShare,
  Share,
  ShareLimits,
  SharePresignedRequest,
  UploadShareFileOptions,
} from '@calab/community';
import { useBackend, type ApiUser } from '../api.ts';

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const LIMIT = 500 * GiB;
const GLOBAL_CAP = 3 * 1024 * GiB;
/** Space taken by labs the fixture user does not see. */
const OTHERS_USED = 1100 * GiB;
const OPEN_MAX = 3;
const STATE_KEY = 'calab-storage-fixture-v2';

const ME: ApiUser = { id: 'fixture-me', email: 'you@lab.example', app_metadata: {} };
const COLLEAGUE = { id: 'fixture-colleague', email: 'colleague@lab.example' };
/** Addresses that have "signed in once"; any other gets the server's 404 message. */
const KNOWN_ACCOUNTS: Record<string, string> = {
  'colleague@lab.example': COLLEAGUE.id,
  'student@lab.example': 'fixture-student',
  'pi@lab.example': 'fixture-pi',
};
const LAB_ID = 'fixture-lab';

interface State {
  labs: Lab[];
  members: LabMember[];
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
    uploader_email: p.user_id === COLLEAGUE.id ? COLLEAGUE.email : ME.email!,
    lab_id: null,
    notes: null,
    meta: null,
    declared_bytes: declared,
    benchmark_ok: true,
    rights_attested: true,
    protocol_attested: true,
    credit_name: p.user_id === COLLEAGUE.id ? 'B. Colleague' : 'A. You',
    credit_lab: 'Miniscope Lab',
    contact_ok: true,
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
    labs: [
      {
        id: LAB_ID,
        name: 'Miniscope Lab',
        pi: 'A. Researcher',
        institution: 'Example University',
        limit_bytes: null,
        created_by: ME.id,
        created_at: daysAgo(60),
      },
    ],
    members: [
      { lab_id: LAB_ID, user_id: ME.id, email: ME.email!, role: 'manager', added_at: daysAgo(60) },
      {
        lab_id: LAB_ID,
        user_id: COLLEAGUE.id,
        email: COLLEAGUE.email,
        role: 'member',
        added_at: daysAgo(40),
      },
    ],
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
          lab_id: LAB_ID,
          user_id: COLLEAGUE.id,
          meta: {
            data_types: ['behavior', 'analyzed'],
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
          lab_id: LAB_ID,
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
          },
          lab_id: LAB_ID,
          user_id: COLLEAGUE.id,
          files: [
            { name: 'striatum_session1.tif', bytes: 12 * GiB, sha256: hex(8), kind: 'raw-imaging' },
            { name: 'protocol.pdf', bytes: 2 * MiB, sha256: hex(9), kind: 'other' },
          ],
        },
        1,
      ),
      share(
        'fx-6',
        {
          title: 'mPFC, 4-day series',
          app: 'cala',
          kinds: ['raw-imaging'],
          status: 'uploaded',
          lab_id: LAB_ID,
          user_id: COLLEAGUE.id,
          meta: { indicator: 'jGCaMP8m', species: 'mouse', brain_region: 'mPFC', fps: 20 },
          files: [0, 1, 2, 3].map((i) => ({
            name: `day${i + 1}.avi`,
            bytes: 9.6 * GiB,
            sha256: hex(20 + i),
            kind: 'raw-imaging' as const,
          })),
        },
        4,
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
  const myLabs = state.labs.filter((l) =>
    state.members.some((m) => m.lab_id === l.id && m.user_id === ME.id),
  );
  const total = used(() => true) + OTHERS_USED;
  return {
    max_share_bytes: LIMIT,
    open_max: OPEN_MAX,
    open_used: state.shares.filter(
      (s) => s.user_id === ME.id && (s.status === 'uploading' || s.status === 'uploaded'),
    ).length,
    personal: { limit: LIMIT, used: used((s) => s.lab_id === null && s.user_id === ME.id) },
    labs: myLabs.map((l) => ({
      lab_id: l.id,
      limit: l.limit_bytes ?? LIMIT,
      used: used((s) => s.lab_id === l.id),
    })),
    global_free: Math.max(0, GLOBAL_CAP - total),
    lab_limit_default: LIMIT,
    global_cap: GLOBAL_CAP,
    global_used: total,
  };
}

function role(labId: string): LabRole | null {
  return state.members.find((m) => m.lab_id === labId && m.user_id === ME.id)?.role ?? null;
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
    listLabs: async () => {
      await rtt();
      return state.labs.filter((l) => role(l.id)).sort((a, b) => a.name.localeCompare(b.name));
    },
    listShares: async (filter = {}) => {
      await rtt();
      return state.shares
        .filter((s) =>
          filter.lab_id === null
            ? s.lab_id === null && s.user_id === ME.id
            : filter.lab_id === undefined
              ? true
              : s.lab_id === filter.lab_id,
        )
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
    },
    listLabMembers: async (labId) => {
      await rtt();
      return state.members.filter((m) => m.lab_id === labId);
    },
    createLab: async (lab) => {
      await rtt();
      const name = lab.name.trim();
      if (!name || name.length > 120)
        throw new FixtureError('lab name must be 1 to 120 characters');
      const id = `fixture-lab-${state.nextId++}`;
      const now = new Date().toISOString();
      state.labs.push({
        id,
        name,
        pi: lab.pi ?? null,
        institution: lab.institution ?? null,
        limit_bytes: null,
        created_by: ME.id,
        created_at: now,
      });
      state.members.push({
        lab_id: id,
        user_id: ME.id,
        email: ME.email!,
        role: 'manager',
        added_at: now,
      });
      save();
      return id;
    },
    addLabMember: async (labId, email, r) => {
      await rtt();
      if (role(labId) !== 'manager')
        throw new FixtureError('only the lab manager adds members', 403);
      const userId = KNOWN_ACCOUNTS[email.trim().toLowerCase()];
      if (!userId) throw new FixtureError('no CaLab account for this email yet', 404);
      if (state.members.some((m) => m.lab_id === labId && m.user_id === userId)) {
        throw new FixtureError('already a member of this lab', 409);
      }
      state.members.push({
        lab_id: labId,
        user_id: userId,
        email: email.trim().toLowerCase(),
        role: r ?? 'member',
        added_at: new Date().toISOString(),
      });
      save();
      return userId;
    },
    removeLabMember: async (labId, userId) => {
      await rtt();
      if (role(labId) !== 'manager')
        throw new FixtureError('only the lab manager removes members', 403);
      const managers = state.members.filter((m) => m.lab_id === labId && m.role === 'manager');
      if (managers.length === 1 && managers[0].user_id === userId) {
        throw new FixtureError('a lab needs at least one manager');
      }
      state.members = state.members.filter((m) => !(m.lab_id === labId && m.user_id === userId));
      save();
    },
    createShare: async (s: NewShare) => {
      await rtt();
      if (!s.credit_name?.trim()) {
        throw new FixtureError('credit_name is required: your name, for credit');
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
      const space = s.lab_id ? l.labs.find((x) => x.lab_id === s.lab_id) : l.personal;
      if (!space) throw new FixtureError('you are not a member of this lab', 403);
      if (space.used + bytes > space.limit)
        throw new FixtureError('not enough room in this space', 413);
      const id = `fixture-share-${state.nextId++}`;
      const now = new Date().toISOString();
      state.shares.push({
        ...share(id, { ...s, status: 'uploading', files: s.files }, 0),
        lab_id: s.lab_id ?? null,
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
    shareDownloadUrl: async (id, name): Promise<SharePresignedRequest> => {
      await rtt();
      const sh = findShare(id);
      if (!['uploaded', 'approved', 'backed_up'].includes(sh.status)) {
        throw new FixtureError('this share cannot be downloaded now', 409);
      }
      const text = `Fixture mode: this stands in for ${name} of "${sh.title}". Nothing was downloaded.\n`;
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      return { url, method: 'GET', headers: {}, expires_in: 3600 };
    },
    deleteShare: async (id) => {
      await rtt();
      const sh = findShare(id);
      const lab = sh.lab_id ? role(sh.lab_id) : null;
      if (sh.user_id !== ME.id && lab !== 'manager') {
        throw new FixtureError('only the uploader or the lab manager can delete this share', 403);
      }
      sh.status = 'deleted';
      sh.deleted_at = sh.updated_at = new Date().toISOString();
      save();
    },
  });
}
