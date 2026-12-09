/**
 * Deno tests for the share edge function.
 *
 * The handler runs against in-memory fakes of the database and the object
 * store (createHandler deps); the R2 client is checked against a recording
 * fetch. RLS on shares is covered by supabase/tests/rls/.
 *
 * Run with: deno test --allow-env --allow-net index.test.ts
 */

import {
  assert,
  assertEquals,
  assertMatch,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from 'https://deno.land/std@0.224.0/assert/mod.ts';
import {
  cleanTitle,
  completeXml,
  type CompletedPart,
  type CreateLimits,
  type CreateOutcome,
  createHandler,
  downloadQuery,
  fileAllowed,
  GET_URL_EXPIRES_S,
  INLINE_PART_URLS,
  multiLine,
  MAX_FILE_BYTES,
  type NewShare,
  notificationText,
  type ObjectStore,
  PART_SIZE,
  partBytes,
  partCount,
  type PresignedRequest,
  PURGE_AFTER_MS,
  PUT_URL_EXPIRES_S,
  r2AccountId,
  r2Store,
  readBodyCapped,
  readEnv,
  readNotifyConfig,
  resendNotifier,
  resumableParts,
  S3Error,
  type ShareDb,
  type ShareEnv,
  type SharePatch,
  type ShareRow,
  type ShareStatus,
  type ShareUser,
  singleLine,
  type StoredPart,
  STORED_UPLOAD_ID,
  timingSafeEqual,
  validFileName,
  xmlText,
  xmlUnescape,
} from './index.ts';

// ── fakes ──────────────────────────────────────────────────────────────────

const T0 = Date.UTC(2026, 0, 1);
const HOUR = 3_600_000;

/** A mutable clock shared by the fake db and the handler. */
class Clock {
  t = T0 + HOUR;
  now = () => this.t;
  iso = () => new Date(this.t).toISOString();
}

const COUNTED = (s: ShareStatus) => s !== 'rejected' && s !== 'deleted';

class FakeDb implements ShareDb {
  shares = new Map<string, ShareRow>();
  private seq = 0;

  constructor(private clock: Clock) {}

  private id(prefix: string): string {
    return `${prefix}-0000-4000-8000-${String(++this.seq).padStart(12, '0')}`;
  }

  /** Calls of createShare (to check the limits passed from the env). */
  createCalls: CreateLimits[] = [];

  /** Mirrors share_create (migration 023): the same checks in the same order. */
  createShare(row: NewShare, limits: CreateLimits): Promise<CreateOutcome> {
    this.createCalls.push(limits);
    const mine = [...this.shares.values()].filter((r) => r.user_id === row.user_id);
    const open = mine.filter((r) => r.status === 'uploading' || r.status === 'uploaded').length;
    if (open >= limits.maxOpen) return Promise.resolve({ reason: 'open', open });
    const dayAgo = this.clock.now() - 24 * HOUR;
    const count = mine.filter((r) => Date.parse(r.created_at) > dayAgo).length;
    if (count >= limits.maxCreatesPerDay) return Promise.resolve({ reason: 'daily', count });
    const used = this.sum((r) => r.user_id === row.user_id);
    if (used + row.declared_bytes > limits.userLimitBytes) {
      return Promise.resolve({ reason: 'user', used });
    }
    if (this.sum(() => true) + row.declared_bytes > limits.globalCapBytes) {
      return Promise.resolve({ reason: 'global' });
    }
    return Promise.resolve({ id: this.insert({ ...row, status: 'uploading' }) });
  }

  /** Put a row straight in (tests). */
  insert(row: NewShare): string {
    const id = this.id('00000000');
    const now = this.clock.iso();
    this.shares.set(id, {
      ...structuredClone(row),
      id,
      review_note: null,
      backup_removed: false,
      uploads: {},
      objects_purged: false,
      created_at: now,
      updated_at: now,
      uploaded_at: null,
      reviewed_at: null,
      backed_up_at: null,
      deleted_at: null,
    });
    return id;
  }
  getShare(id: string) {
    const r = this.shares.get(id);
    return Promise.resolve(r ? structuredClone(r) : null);
  }
  transition(id: string, from: ShareStatus[], patch: SharePatch) {
    const r = this.shares.get(id);
    if (!r || !from.includes(r.status)) return Promise.resolve(false);
    Object.assign(r, patch, { updated_at: this.clock.iso() });
    return Promise.resolve(true);
  }
  touch(id: string) {
    const r = this.shares.get(id);
    if (r && r.status === 'uploading') r.updated_at = this.clock.iso();
    return Promise.resolve();
  }
  claimUpload(id: string, name: string, uploadId: string): Promise<string | null> {
    const r = this.shares.get(id);
    if (!r || r.status !== 'uploading') return Promise.resolve(null);
    if (!(name in r.uploads)) {
      r.uploads[name] = uploadId;
      r.updated_at = this.clock.iso();
    }
    return Promise.resolve(r.uploads[name]);
  }
  releaseUpload(id: string, name: string, uploadId: string) {
    const r = this.shares.get(id);
    if (!r || r.uploads[name] !== uploadId) return Promise.resolve(false);
    delete r.uploads[name];
    r.updated_at = this.clock.iso();
    return Promise.resolve(true);
  }
  countOpenByUser(userId: string) {
    return Promise.resolve(
      [...this.shares.values()].filter(
        (r) => r.user_id === userId && (r.status === 'uploading' || r.status === 'uploaded'),
      ).length,
    );
  }
  private sum(pred: (r: ShareRow) => boolean) {
    return [...this.shares.values()]
      .filter((r) => COUNTED(r.status) && pred(r))
      .reduce((s, r) => s + r.declared_bytes, 0);
  }
  userUsage(userId: string) {
    return Promise.resolve(this.sum((r) => r.user_id === userId));
  }
  totalUsage() {
    return Promise.resolve(this.sum(() => true));
  }
  listStale(idleBefore: string, createdBefore: string, userId: string | null, limit: number) {
    return Promise.resolve(
      [...this.shares.values()]
        .filter(
          (r) =>
            r.status === 'uploading' && (r.updated_at < idleBefore || r.created_at < createdBefore),
        )
        .filter((r) => userId === null || r.user_id === userId)
        .sort((a, b) => (a.updated_at < b.updated_at ? -1 : 1))
        .slice(0, limit)
        .map((r) => structuredClone(r)),
    );
  }
  listPurgePending(before: string, limit: number) {
    const when = (r: ShareRow) => (r.status === 'deleted' ? r.deleted_at : r.reviewed_at) ?? '';
    return Promise.resolve(
      [...this.shares.values()]
        .filter((r) => (r.status === 'deleted' || r.status === 'rejected') && !r.objects_purged)
        .filter((r) => when(r) < before)
        .sort((a, b) => when(a).localeCompare(when(b)))
        .slice(0, limit)
        .map((r) => structuredClone(r)),
    );
  }
  listByStatus(status: ShareStatus) {
    return Promise.resolve(
      [...this.shares.values()].filter((r) => r.status === status).map((r) => structuredClone(r)),
    );
  }
  listDeletedPendingRemoval() {
    return Promise.resolve(
      [...this.shares.values()]
        .filter((r) => r.status === 'deleted' && !r.backup_removed)
        .map((r) => structuredClone(r)),
    );
  }
}

interface FakeUpload {
  key: string;
  parts: Map<number, { etag: string; size: number }>;
}

class FakeStore implements ObjectStore {
  /** key -> size */
  objects = new Map<string, number>();
  uploads = new Map<string, FakeUpload>();
  presigned: {
    method: string;
    key: string;
    contentLength?: number;
    query?: Record<string, string>;
  }[] = [];
  aborted: string[] = [];
  deleted: string[] = [];
  heads: string[] = [];
  private seq = 0;

  presign(
    method: 'GET' | 'PUT',
    key: string,
    opts: { expiresIn: number; contentLength?: number; query?: Record<string, string> },
  ): Promise<PresignedRequest> {
    this.presigned.push({ method, key, contentLength: opts.contentLength, query: opts.query });
    const headers: Record<string, string> = {};
    if (opts.contentLength !== undefined) headers['content-length'] = String(opts.contentLength);
    const q = new URLSearchParams(opts.query ?? {});
    q.set('X-Amz-Signature', 'fake');
    return Promise.resolve({
      url: `https://r2.test/${key}?${q}`,
      method,
      headers,
      expires_in: opts.expiresIn,
    });
  }
  head(key: string) {
    this.heads.push(key);
    return Promise.resolve(this.objects.get(key) ?? null);
  }
  delete(key: string) {
    this.deleted.push(key);
    this.objects.delete(key);
    return Promise.resolve();
  }
  putEmpty(key: string) {
    this.objects.set(key, 0);
    return Promise.resolve();
  }
  createMultipart(key: string) {
    const id = `up-${++this.seq}`;
    this.uploads.set(id, { key, parts: new Map() });
    return Promise.resolve(id);
  }
  listParts(key: string, uploadId: string): Promise<StoredPart[] | null> {
    const u = this.uploads.get(uploadId);
    if (!u || u.key !== key) return Promise.resolve(null);
    return Promise.resolve(
      [...u.parts.entries()].map(([part, p]) => ({ part, etag: p.etag, size: p.size })),
    );
  }
  completeMultipart(key: string, uploadId: string, parts: CompletedPart[]) {
    const u = this.uploads.get(uploadId);
    if (!u || u.key !== key) {
      return Promise.reject(new S3Error('NoSuchUpload', 404, 'no such upload'));
    }
    let size = 0;
    for (const p of parts) {
      const stored = u.parts.get(p.part);
      if (!stored || stored.etag !== p.etag) {
        return Promise.reject(new S3Error('InvalidPart', 400, 'invalid part'));
      }
      size += stored.size;
    }
    this.uploads.delete(uploadId);
    this.objects.set(key, size);
    return Promise.resolve();
  }
  abortMultipart(_key: string, uploadId: string) {
    this.aborted.push(uploadId);
    this.uploads.delete(uploadId);
    return Promise.resolve();
  }
  listMultipartUploads(prefix: string) {
    return Promise.resolve(
      [...this.uploads.entries()]
        .filter(([, u]) => u.key.startsWith(prefix))
        .map(([uploadId, u]) => ({ key: u.key, uploadId })),
    );
  }

  /** What the browser does with a presigned part URL. */
  putPart(uploadId: string, part: number, size: number): string {
    const etag = `"etag-${uploadId}-${part}-${size}"`;
    this.uploads.get(uploadId)!.parts.set(part, { etag, size });
    return etag;
  }
  keys(): string[] {
    return [...this.objects.keys()].sort();
  }
}

const user = (
  id: string,
  email: string | null,
  isAdmin = false,
  isAnonymous = false,
): ShareUser => ({
  id,
  email,
  isAdmin,
  isAnonymous,
});
const ALICE = user('aaaaaaaa-0000-4000-8000-000000000001', 'alice@lab.org');
const BOB = user('bbbbbbbb-0000-4000-8000-000000000002', 'bob@lab.org');
const CAROL = user('cccccccc-0000-4000-8000-000000000005', 'carol@other.org');
const ADMIN = user('dddddddd-0000-4000-8000-000000000003', 'admin@calab.org', true);
const GUEST = user('eeeeeeee-0000-4000-8000-000000000004', null, false, true);
const USERS: Record<string, ShareUser> = {
  alice: ALICE,
  bob: BOB,
  carol: CAROL,
  admin: ADMIN,
  guest: GUEST,
};

const INGEST_TOKEN = 'i'.repeat(40);
const ALLOWED_ORIGIN = 'http://localhost:5173';
const SHA = 'ab'.repeat(32);

function setup(envOverrides: Partial<ShareEnv> = {}, notify?: (row: ShareRow) => Promise<void>) {
  const clock = new Clock();
  const db = new FakeDb(clock);
  const store = new FakeStore();
  const env: ShareEnv = {
    ...readEnv((k) => (k === 'INGEST_TOKEN' ? INGEST_TOKEN : undefined)),
    ...envOverrides,
  };
  const handler = createHandler({
    db,
    store,
    env,
    // "Bearer <name>" stands in for a verified Supabase session.
    resolveUser: (auth) =>
      Promise.resolve(auth ? (USERS[auth.replace('Bearer ', '')] ?? null) : null),
    now: clock.now,
    notify,
  });
  const call = async (body: unknown, opts: RequestOpts = {}) => {
    const res = await handler(request(body, opts));
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  /** Call and require 200. */
  const ok = async (body: unknown, opts: RequestOpts = {}) => {
    const r = await call(body, opts);
    assertEquals(
      r.status,
      200,
      `${JSON.stringify(body).slice(0, 120)} -> ${JSON.stringify(r.json)}`,
    );
    return r.json;
  };
  return { clock, db, store, env, handler, call, ok };
}

type Env = ReturnType<typeof setup>;

interface RequestOpts {
  as?: string;
  origin?: string | null;
  method?: string;
  headers?: Record<string, string>;
}

function request(body: unknown, opts: RequestOpts = {}): Request {
  const headers = new Headers(opts.headers ?? {});
  if (opts.as) headers.set('authorization', `Bearer ${opts.as}`);
  if (opts.origin) headers.set('origin', opts.origin);
  return new Request('https://edge.local/share', {
    method: opts.method ?? 'POST',
    headers,
    body: opts.method === 'OPTIONS' || opts.method === 'GET' ? null : JSON.stringify(body),
  });
}

const ingestAs = (token = INGEST_TOKEN): RequestOpts => ({ headers: { 'x-ingest-token': token } });

// ── fixtures ───────────────────────────────────────────────────────────────

const BIG = 2 * PART_SIZE + 1000; // 3 parts, the last 1000 bytes

const file = (name: string, bytes: unknown, kind = 'raw-imaging') => ({
  name,
  bytes,
  sha256: SHA,
  kind,
});

function createBody(extra: Record<string, unknown> = {}) {
  return {
    action: 'create',
    app: 'cala',
    kinds: ['raw-imaging', 'behavior'],
    title: 'Mouse 7, open field',
    notes: 'first session',
    meta: { indicator: 'GCaMP6f', fps: 20 },
    files: [
      file('0.avi', 5000),
      file('timeStamps.csv', 300),
      file('dlc tracking.h5', 1234, 'behavior'),
    ],
    benchmark_ok: true,
    terms_accepted: true,
    rights_attested: true,
    protocol_attested: true,
    credit_name: 'A. Uploader',
    credit_lab: 'Some Lab',
    contact_ok: false,
    terms_version: '2026-12-v2',
    ...extra,
  };
}

async function createShare(env: Env, as = 'alice', extra: Record<string, unknown> = {}) {
  return (await env.ok(createBody(extra), { as })).share_id as string;
}

/** Put every declared file of a share into the fake store. */
function storeAll(env: Env, id: string) {
  for (const f of env.db.shares.get(id)!.files)
    env.store.objects.set(`shares/${id}/${f.name}`, f.bytes);
}

async function uploaded(env: Env, as = 'alice', extra: Record<string, unknown> = {}) {
  const id = await createShare(env, as, extra);
  storeAll(env, id);
  await env.ok({ action: 'finish', share_id: id }, { as });
  return id;
}

async function approved(env: Env, extra: Record<string, unknown> = {}) {
  const id = await uploaded(env, 'alice', extra);
  await env.ok({ action: 'review', share_id: id, decision: 'approve' }, { as: 'admin' });
  return id;
}

/** Upload every part of a multipart file through the fake store. */
function putAllParts(env: Env, uploadId: string, bytes: number, from = 1): CompletedPart[] {
  const parts: CompletedPart[] = [];
  for (let p = from; p <= partCount(bytes); p++) {
    parts.push({ part: p, etag: env.store.putPart(uploadId, p, partBytes(bytes, p)) });
  }
  return parts;
}

// ── HTTP surface ───────────────────────────────────────────────────────────

Deno.test('OPTIONS answers CORS for an allowed origin, incl. x-ingest-token', async () => {
  const { handler } = setup();
  for (const origin of [
    ALLOWED_ORIGIN,
    'https://miniscope.github.io',
    'https://calab.miniscope.org',
  ]) {
    const res = await handler(request(null, { method: 'OPTIONS', origin }));
    assertEquals(res.status, 200);
    assertEquals(res.headers.get('access-control-allow-origin'), origin);
    assertStringIncludes(res.headers.get('access-control-allow-headers') ?? '', 'x-ingest-token');
    await res.body?.cancel();
  }
});

Deno.test('non-POST is 405, disallowed origin is 403 with no ACAO', async () => {
  const { handler } = setup();
  const get = await handler(request(null, { method: 'GET' }));
  assertEquals(get.status, 405);
  await get.body?.cancel();
  const evil = await handler(
    request({ action: 'limits' }, { origin: 'http://evil.example.com', as: 'alice' }),
  );
  assertEquals(evil.status, 403);
  assertEquals(evil.headers.get('access-control-allow-origin'), '');
  await evil.body?.cancel();
});

Deno.test('SHARE_EXTRA_ORIGINS adds allowed origins', async () => {
  const { handler } = setup({ extraOrigins: ['https://preview.example.com'] });
  const res = await handler(
    request(null, { method: 'OPTIONS', origin: 'https://preview.example.com' }),
  );
  assertEquals(res.headers.get('access-control-allow-origin'), 'https://preview.example.com');
  await res.body?.cancel();
});

Deno.test('bad JSON, missing and unknown actions are 400', async () => {
  const env = setup();
  const bad = await env.handler(
    new Request('https://edge.local/share', { method: 'POST', body: '{not json' }),
  );
  assertEquals(bad.status, 400);
  await bad.body?.cancel();
  assertEquals((await env.call({}, { as: 'alice' })).status, 400);
  assertEquals((await env.call([1], { as: 'alice' })).status, 400);
  assertEquals((await env.call({ action: 'nope' }, { as: 'alice' })).status, 400);
  // The old donation action names are not part of this function.
  assertEquals((await env.call({ action: 'withdraw' }, { as: 'alice' })).status, 400);
});

Deno.test('every user action needs a real sign-in: none is 401, anonymous is 403', async () => {
  const env = setup();
  for (const action of [
    'limits',
    'create',
    'upload_start',
    'upload_parts',
    'upload_complete',
    'finish',
    'download_url',
    'delete',
    'review',
  ]) {
    assertEquals((await env.call({ action })).status, 401, action);
    const guest = await env.call({ action }, { as: 'guest' });
    assertEquals(guest.status, 403, action);
    assertStringIncludes(guest.json.error as string, 'email');
    // The ingest token is not a sign-in.
    assertEquals((await env.call({ action }, ingestAs())).status, 401, action);
  }
  assertEquals(env.db.shares.size, 0);
});

Deno.test('the old lab actions are gone', async () => {
  const env = setup();
  for (const action of ['lab_create', 'lab_add_member', 'lab_remove_member', 'set_lab_limit']) {
    const r = await env.call({ action }, { as: 'admin' });
    assertEquals(r.status, 400, action);
    assertStringIncludes(r.json.error as string, 'unknown action', action);
  }
});

Deno.test('review is admin only', async () => {
  const env = setup();
  const id = await uploaded(env);
  const r = await env.call(
    { action: 'review', share_id: id, decision: 'approve' },
    { as: 'alice' },
  );
  assertEquals(r.status, 403);
  assertEquals(r.json.error, 'admin only');
  assertEquals(env.db.shares.get(id)!.status, 'uploaded');
});

// ── limits ─────────────────────────────────────────────────────────────────

Deno.test('limits reports the caller usage and the free bucket space', async () => {
  const env = setup({ globalCapBytes: 1_000_000 });
  await createShare(env, 'alice'); // 6534 bytes
  await createShare(env, 'bob');

  const r = await env.ok({ action: 'limits' }, { as: 'alice' });
  assertEquals(r, {
    max_share_bytes: env.env.maxBytes,
    open_max: 3,
    open_used: 1,
    user: { limit: env.env.userLimitBytes, used: 6534 },
    global_free: 1_000_000 - 2 * 6534,
    global_cap: 1_000_000,
    global_used: 2 * 6534,
  });
  const carol = await env.ok({ action: 'limits' }, { as: 'carol' });
  assertEquals(carol.open_used, 0);
  assertEquals(carol.user, { limit: env.env.userLimitBytes, used: 0 });
});

Deno.test('limits: global_free never goes negative', async () => {
  const env = setup({ globalCapBytes: 10_000 });
  await createShare(env);
  env.env.globalCapBytes = 1;
  const r = await env.ok({ action: 'limits' }, { as: 'alice' });
  assertEquals([r.global_free, r.global_cap, r.global_used], [0, 1, 6534]);
});

// ── create ─────────────────────────────────────────────────────────────────

Deno.test('create stores the row, status uploading, total and normalised fields', async () => {
  const env = setup();
  const id = await createShare(env, 'alice', {
    files: [
      file('0.avi', 5000),
      { name: 'b.csv', bytes: 0, sha256: SHA.toUpperCase(), kind: 'behavior' },
    ],
    credit_name: '  A. Uploader ',
    credit_lab: ' Some Lab  ',
  });
  assertMatch(id, /^[0-9a-f-]{36}$/);
  const row = env.db.shares.get(id)!;
  assertEquals(row.user_id, ALICE.id);
  assertEquals(row.uploader_email, 'alice@lab.org');
  assert(!('lab_id' in row));
  assertEquals(row.status, 'uploading');
  assertEquals(row.declared_bytes, 5000);
  assertEquals(row.kinds, ['raw-imaging', 'behavior']);
  assertEquals(row.files[1], { name: 'b.csv', bytes: 0, sha256: SHA, kind: 'behavior' });
  assertEquals(row.meta, { indicator: 'GCaMP6f', fps: 20 });
  assertEquals([row.benchmark_ok, row.contact_ok], [true, false]);
  assertEquals([row.credit_name, row.credit_lab], ['A. Uploader', 'Some Lab']);
  assertEquals(row.terms_version, '2026-12-v2');
  assertEquals(row.terms_accepted, true);
  assertEquals(row.uploads, {});
});

Deno.test('create rejects bad fields', async () => {
  const env = setup();
  const cases: [Record<string, unknown>, number, string][] = [
    [{ evil: 1 }, 400, 'evil is not a known field'],
    [{ uploader_email: 'spoof@x.org' }, 400, 'uploader_email is not a known field'],
    [{ app: 'imagej' }, 400, 'app'],
    [{ kinds: [] }, 400, 'kinds'],
    [{ kinds: 'behavior' }, 400, 'kinds'],
    [{ kinds: ['raw-imaging', 'raw-imaging'] }, 400, 'twice'],
    [{ kinds: ['raw-imaging', 'video'] }, 400, 'video'],
    [{ title: '' }, 400, 'title'],
    [{ title: '   ' }, 400, 'title'],
    [{ title: 'x'.repeat(201) }, 400, 'title'],
    [{ notes: 'x'.repeat(4001) }, 400, 'notes'],
    [{ meta: [1, 2] }, 400, 'meta'],
    [{ meta: { fps: 0 } }, 400, 'meta.fps'],
    [{ meta: { fps: -5 } }, 400, 'meta.fps'],
    [{ meta: { fps: '30FPS' } }, 400, 'meta.fps'],
    [{ meta: { blob: 'x'.repeat(17000) } }, 413, 'meta'],
    [{ benchmark_ok: undefined }, 400, 'benchmark_ok'],
    [{ benchmark_ok: 'yes' }, 400, 'benchmark_ok'],
    [{ contact_ok: null }, 400, 'contact_ok'],
    [{ rights_attested: false }, 400, 'rights_attested'],
    [{ protocol_attested: 'true' }, 400, 'protocol_attested'],
    [{ terms_accepted: undefined }, 400, 'terms_accepted must be true'],
    [{ terms_accepted: false }, 400, 'agree to the sharing terms'],
    [{ terms_version: '2026-12-v1' }, 400, 'please reload: the sharing terms changed'],
    [{ credit_name: 'x'.repeat(121) }, 400, 'credit_name'],
    [{ credit_lab: 'x'.repeat(201) }, 400, 'credit_lab'],
    [{ credit_name: undefined }, 400, 'credit_name is required: your name'],
    [{ credit_name: null }, 400, 'credit_name is required'],
    [{ credit_name: '   ' }, 400, 'credit_name is required'],
    [{ credit_name: 7 }, 400, 'credit_name must be text'],
    [{ credit_lab: undefined }, 400, 'credit_lab is required: the name of your lab'],
    [{ credit_lab: '' }, 400, 'credit_lab is required'],
    [{ terms_version: undefined }, 400, 'sharing terms changed'],
    [{ terms_version: '2026-01-v0' }, 400, 'please reload: the sharing terms changed'],
    [{ lab_id: 'lab-1' }, 400, 'lab_id'],
    [{ files: [] }, 400, 'files'],
    [{ files: {} }, 400, 'files'],
  ];
  for (const [extra, status, needle] of cases) {
    const r = await env.call(createBody(extra), { as: 'alice' });
    assertEquals(r.status, status, `${JSON.stringify(extra).slice(0, 60)} -> ${r.json.error}`);
    assertStringIncludes(r.json.error as string, needle);
  }
  assertEquals(env.db.shares.size, 0);
});

Deno.test('create validates file names, sizes, hashes and kinds', async () => {
  const env = setup();
  const cases: [unknown, number, string][] = [
    [[file('.hidden.avi', 1)], 400, 'not allowed'],
    [[file('../x.avi', 1)], 400, 'not allowed'],
    [[file('a/b.avi', 1)], 400, 'not allowed'],
    [[file('a\\b.avi', 1)], 400, 'not allowed'],
    [[file('ümlaut.avi', 1)], 400, 'not allowed'],
    [[file('', 1)], 400, 'not allowed'],
    [[file(`${'x'.repeat(197)}.avi`, 1)], 400, 'not allowed'],
    [[file('a.avi', 1), file('A.AVI', 1)], 400, 'twice'],
    [[file('a.avi', -1)], 400, 'size'],
    [[file('a.avi', 1.5)], 400, 'size'],
    [[file('a.avi', '1')], 400, 'size'],
    [[file('a.avi', MAX_FILE_BYTES + 1)], 413, 'per-file limit'],
    [[{ ...file('a.avi', 1), sha256: 'abc' }], 400, 'SHA-256'],
    [[{ ...file('a.avi', 1), sha256: undefined }], 400, 'SHA-256'],
    [[{ ...file('a.avi', 1), extra: 1 }], 400, 'extra'],
    [[file('a.avi', 1, 'traces')], 400, "not one of the share's kinds"],
    [[file('a.avi', 1, 'video')], 400, "not one of the share's kinds"],
    [[file('script.sh', 1)], 400, 'not an accepted raw-imaging file'],
    [[file('movie.mp4', 1)], 400, 'not an accepted raw-imaging file'],
    [[file('notes.txt', 1, 'behavior')], 400, 'not an accepted behavior file'],
    [[file('a.avi', 0)], 400, 'empty'],
    ['nope', 400, 'files'],
    [[42], 400, 'each file'],
  ];
  for (const [files, status, needle] of cases) {
    const r = await env.call(createBody({ files }), { as: 'alice' });
    assertEquals(r.status, status, `${JSON.stringify(files).slice(0, 80)} -> ${r.json.error}`);
    assertStringIncludes(r.json.error as string, needle);
  }
  // A name of exactly 200 allowed characters with spaces is fine.
  const long = `${'x y'.repeat(65)}x.avi`.slice(-200);
  assertEquals(long.length, 200);
  assertEquals(
    (await env.call(createBody({ files: [file(long, 1)] }), { as: 'alice' })).status,
    200,
  );
});

Deno.test('create: accepted extensions per kind, case-insensitive', async () => {
  const env = setup({ maxOpenPerUser: 100, maxCreatesPerDay: 100 });
  const accepted: [string, string][] = [
    ['raw-imaging', 'rec.AVI'],
    ['raw-imaging', 'stack.tif'],
    ['raw-imaging', 'stack.TIFF'],
    ['raw-imaging', 'rec.mkv'],
    ['raw-imaging', 'frames-0000.calaraw.gz'],
    ['raw-imaging', 'timeStamps.csv'],
    ['raw-imaging', 'metaData.json'],
    ['raw-imaging', 'timestamps.csv'],
    ['raw-imaging', 'meta.json'],
    ['behavior', 'dlc.csv'],
    ['behavior', 'dlc.h5'],
    ['behavior', 'boris.tsv'],
    ['behavior', 'project.boris'],
    ['behavior', 'cam.mp4'],
    ['behavior', 'cam.avi'],
    ['traces', 'C.npz'],
    ['traces', 'C.npy'],
    ['traces', 'session.nwb'],
    ['results', 'results.zip'],
    ['results', 'summary.json'],
    ['other', 'README.md'],
    ['other', 'protocol.pdf'],
    ['other', 'config.yaml'],
    ['other', 'notes.txt'],
  ];
  for (const [kind, name] of accepted) {
    const r = await env.call(createBody({ kinds: [kind], files: [file(name, 10, kind)] }), {
      as: 'alice',
    });
    assertEquals(r.status, 200, `${kind} ${name} -> ${r.json.error}`);
  }
  for (const [kind, name] of [
    ['raw-imaging', 'other.csv'],
    ['raw-imaging', 'other.json'],
    ['traces', 'x.avi'],
    ['other', 'x.yml'],
    ['other', 'x.exe'],
    ['results', 'x.gz'],
  ]) {
    const r = await env.call(createBody({ kinds: [kind], files: [file(name, 10, kind)] }), {
      as: 'alice',
    });
    assertEquals(r.status, 400, `${kind} ${name}`);
  }
});

Deno.test('create enforces the per-share limit', async () => {
  const env = setup({ maxBytes: 6000 });
  const r = await env.call(createBody(), { as: 'alice' }); // 6534 bytes
  assertEquals(r.status, 413);
  assertStringIncludes(r.json.error as string, 'per-share limit');
});

Deno.test('create enforces open shares per user (uploading + uploaded)', async () => {
  const env = setup();
  const a = await createShare(env);
  const b = await uploaded(env);
  await createShare(env);
  const fourth = await env.call(createBody(), { as: 'alice' });
  assertEquals(fourth.status, 429);
  assertStringIncludes(fourth.json.error as string, 'at most 3');
  // Bob is unaffected; approved, rejected and deleted shares free a slot.
  assertEquals((await env.call(createBody(), { as: 'bob' })).status, 200);
  await env.ok({ action: 'review', share_id: b, decision: 'approve' }, { as: 'admin' });
  await createShare(env);
  await env.ok({ action: 'delete', share_id: a }, { as: 'alice' });
  await createShare(env);
  assertEquals((await env.call(createBody(), { as: 'alice' })).status, 429);
});

Deno.test('create enforces the per-user storage limit; rejected/deleted do not count', async () => {
  const env = setup({ userLimitBytes: 10_000, maxOpenPerUser: 10 });
  const first = await uploaded(env);
  const full = await env.call(createBody(), { as: 'alice' });
  assertEquals(full.status, 507);
  assertStringIncludes(full.json.error as string, 'does not fit your storage');
  // Every user has their own storage.
  await createShare(env, 'bob');
  await env.ok({ action: 'review', share_id: first, decision: 'reject' }, { as: 'admin' });
  const second = await createShare(env);
  await env.ok({ action: 'delete', share_id: second }, { as: 'alice' });
  await createShare(env);
});

Deno.test('create passes the env limits to the atomic share_create', async () => {
  const env = setup({
    maxOpenPerUser: 4,
    userLimitBytes: 5_000_000,
    globalCapBytes: 9_000_000,
    maxCreatesPerDay: 7,
  });
  await createShare(env);
  assertEquals(env.db.createCalls, [
    { maxOpen: 4, userLimitBytes: 5_000_000, globalCapBytes: 9_000_000, maxCreatesPerDay: 7 },
  ]);
});

Deno.test(
  'create: at most SHARE_MAX_CREATES_PER_DAY per user in 24 h, deleted ones count',
  async () => {
    const env = setup({ maxCreatesPerDay: 3 });
    for (let i = 0; i < 3; i++) {
      const id = await createShare(env);
      await env.ok({ action: 'delete', share_id: id }, { as: 'alice' }); // frees the open slot
    }
    const r = await env.call(createBody(), { as: 'alice' });
    assertEquals(r.status, 429);
    assertEquals(
      r.json.error,
      'too many shares today (at most 3 in 24 h); please try again tomorrow',
    );
    // Others are unaffected; 24 h later alice can create again.
    await createShare(env, 'bob');
    env.clock.t += 24 * HOUR + 1;
    await createShare(env);
  },
);

Deno.test('create strips control characters; the title becomes one line', async () => {
  const env = setup();
  const id = await createShare(env, 'alice', {
    title: '  Mouse\t7,\r\n open\u0000 field \u001b[31m\u0085 ',
    notes: 'line 1\r\nline 2\rline\t3\u0007\u009b',
    credit_name: 'A.\nUploader\u0000',
    credit_lab: 'Some\u007fLab',
  });
  const row = env.db.shares.get(id)!;
  assertEquals(row.title, 'Mouse 7, open field [31m');
  assertEquals(row.notes, 'line 1\nline 2\nline 3');
  assertEquals([row.credit_name, row.credit_lab], ['A. Uploader', 'SomeLab']);
  // Nothing but control characters is no title.
  const r = await env.call(createBody({ title: '\u0000\u0001\n' }), { as: 'alice' });
  assertEquals([r.status, r.json.error], [400, 'title is required']);
  assertEquals(cleanTitle(' a \u2028 b\u00a0\u00a0c '), 'a b c');
  assertEquals(singleLine('a\u200bb'), 'a\u200bb'); // format characters are not controls
  assertEquals(multiLine('a\n\n\u0000b'), 'a\n\nb');
});

Deno.test('create enforces the global bucket cap', async () => {
  const env = setup({ globalCapBytes: 15_000 });
  await createShare(env, 'alice');
  await createShare(env, 'bob');
  const full = await env.call(createBody(), { as: 'carol' });
  assertEquals(full.status, 507);
  assertStringIncludes(full.json.error as string, 'CaLab storage is full');
});

// ── upload: every file is a multipart upload ────────────────────────────────

Deno.test(
  'upload_start: a small file is a one-part multipart upload with its URL inline',
  async () => {
    const env = setup();
    const id = await createShare(env);
    const r = await env.ok(
      { action: 'upload_start', share_id: id, name: 'dlc tracking.h5' },
      { as: 'alice' },
    );
    assertEquals(r.mode, 'multipart');
    assertEquals([r.n_parts, r.part_size, r.done], [1, PART_SIZE, []]);
    const uploadId = r.upload_id as string;
    assertEquals(env.db.shares.get(id)!.uploads, { 'dlc tracking.h5': uploadId });
    const requests = r.requests as { part: number; request: PresignedRequest }[];
    assertEquals(requests.length, 1);
    assertEquals(requests[0].part, 1);
    assertEquals(requests[0].request.method, 'PUT');
    assertEquals(requests[0].request.headers, { 'content-length': '1234' });
    assertEquals(requests[0].request.expires_in, PUT_URL_EXPIRES_S);
    assertEquals(PUT_URL_EXPIRES_S, 15 * 60);
    assertEquals(env.store.presigned.at(-1), {
      method: 'PUT',
      key: `shares/${id}/dlc tracking.h5`,
      contentLength: 1234,
      query: { partNumber: '1', uploadId },
    });
    // No presigned URL ever stores an object by itself: every PUT is a part.
    assert(env.store.presigned.every((p) => p.query?.partNumber !== undefined));

    const part = env.store.putPart(uploadId, 1, 1234);
    await env.ok(
      {
        action: 'upload_complete',
        share_id: id,
        name: 'dlc tracking.h5',
        upload_id: uploadId,
        parts: [{ part: 1, etag: part }],
      },
      { as: 'alice' },
    );
    assertEquals(env.store.objects.get(`shares/${id}/dlc tracking.h5`), 1234);

    // Exactly one part size is still one part; one byte more is two.
    const edge = await createShare(env, 'bob', {
      files: [file('a.avi', PART_SIZE), file('b.avi', PART_SIZE + 1)],
    });
    const a = await env.ok(
      { action: 'upload_start', share_id: edge, name: 'a.avi' },
      { as: 'bob' },
    );
    const b = await env.ok(
      { action: 'upload_start', share_id: edge, name: 'b.avi' },
      { as: 'bob' },
    );
    assertEquals([a.n_parts, b.n_parts], [1, 2]);
    assertEquals((b.requests as unknown[]).length, 2);
  },
);

Deno.test('upload_start signs at most INLINE_PART_URLS parts up front', async () => {
  const env = setup();
  const id = await createShare(env, 'alice', {
    files: [file('huge.avi', 10 * PART_SIZE)],
  });
  const r = await env.ok(
    { action: 'upload_start', share_id: id, name: 'huge.avi' },
    { as: 'alice' },
  );
  assertEquals(
    (r.requests as { part: number }[]).map((q) => q.part),
    Array.from({ length: INLINE_PART_URLS }, (_, i) => i + 1),
  );
});

Deno.test('upload_start: an empty file is written by the function, no URL', async () => {
  const env = setup();
  const id = await createShare(env, 'alice', {
    files: [file('0.avi', 5000), file('empty.csv', 0, 'behavior')],
  });
  const before = env.store.presigned.length;
  const r = await env.ok(
    { action: 'upload_start', share_id: id, name: 'empty.csv' },
    { as: 'alice' },
  );
  assertEquals([r.upload_id, r.n_parts, r.done, r.requests], [STORED_UPLOAD_ID, 0, [], []]);
  assertEquals(env.store.presigned.length, before);
  assertEquals(env.store.objects.get(`shares/${id}/empty.csv`), 0);
  assertEquals(env.store.uploads.size, 0);
  await env.ok(
    {
      action: 'upload_complete',
      share_id: id,
      name: 'empty.csv',
      upload_id: STORED_UPLOAD_ID,
      parts: [],
    },
    { as: 'alice' },
  );
});

Deno.test(
  'upload actions are for the uploader only, while uploading, declared files only',
  async () => {
    const env = setup();
    const id = await createShare(env, 'alice');
    for (const as of ['bob', 'carol', 'admin']) {
      for (const action of ['upload_start', 'upload_parts', 'upload_complete', 'finish']) {
        const r = await env.call({ action, share_id: id, name: '0.avi' }, { as });
        assertEquals(r.status, 404, `${as} ${action}`);
      }
    }
    assertEquals(
      (await env.call({ action: 'upload_start', share_id: id, name: 'x.avi' }, { as: 'alice' }))
        .status,
      404,
    );
    assertEquals(
      (await env.call({ action: 'upload_start', share_id: id, name: 5 }, { as: 'alice' })).status,
      400,
    );
    assertEquals(
      (await env.call({ action: 'upload_start', share_id: 'nope', name: '0.avi' }, { as: 'alice' }))
        .status,
      400,
    );
    assertEquals(
      (
        await env.call(
          {
            action: 'upload_start',
            share_id: '00000000-0000-4000-8000-999999999999',
            name: '0.avi',
          },
          { as: 'alice' },
        )
      ).status,
      404,
    );
    storeAll(env, id);
    await env.ok({ action: 'finish', share_id: id }, { as: 'alice' });
    const late = await env.call(
      { action: 'upload_start', share_id: id, name: '0.avi' },
      { as: 'alice' },
    );
    assertEquals(late.status, 409);
  },
);

// ── upload: multipart ──────────────────────────────────────────────────────

async function bigShare(env: Env, as = 'alice', extra: Record<string, unknown> = {}) {
  return await createShare(env, as, {
    files: [file('big movie.avi', BIG), file('timeStamps.csv', 300)],
    ...extra,
  });
}

Deno.test('multipart: start, sign parts with exact lengths, complete, finish', async () => {
  const env = setup();
  const id = await bigShare(env);
  const key = `shares/${id}/big movie.avi`;
  const start = await env.ok(
    { action: 'upload_start', share_id: id, name: 'big movie.avi' },
    { as: 'alice' },
  );
  assertEquals(start.mode, 'multipart');
  assertEquals(start.part_size, PART_SIZE);
  assertEquals(start.n_parts, 3);
  assertEquals(start.done, []);
  const uploadId = start.upload_id as string;
  assertEquals(
    (start.requests as { part: number; request: PresignedRequest }[]).map((r) => [
      r.part,
      r.request.headers['content-length'],
      r.request.expires_in,
    ]),
    [
      [1, String(PART_SIZE), PUT_URL_EXPIRES_S],
      [2, String(PART_SIZE), PUT_URL_EXPIRES_S],
      [3, '1000', PUT_URL_EXPIRES_S],
    ],
  );
  assertEquals(env.db.shares.get(id)!.uploads, { 'big movie.avi': uploadId });
  assertEquals(env.store.uploads.get(uploadId)!.key, key);

  const signed = await env.ok(
    {
      action: 'upload_parts',
      share_id: id,
      name: 'big movie.avi',
      upload_id: uploadId,
      parts: [3, 1, 2],
    },
    { as: 'alice' },
  );
  const requests = signed.requests as { part: number; request: PresignedRequest }[];
  assertEquals(
    requests.map((r) => [r.part, r.request.method, r.request.headers['content-length']]),
    [
      [3, 'PUT', '1000'],
      [1, 'PUT', String(PART_SIZE)],
      [2, 'PUT', String(PART_SIZE)],
    ],
  );
  assertEquals(env.store.presigned.at(-3)!.query, { partNumber: '3', uploadId });
  assertStringIncludes(requests[0].request.url, `uploadId=${uploadId}`);
  assertEquals(
    (
      await env.ok(
        {
          action: 'upload_parts',
          share_id: id,
          name: 'big movie.avi',
          upload_id: uploadId,
          parts: [],
        },
        { as: 'alice' },
      )
    ).requests,
    [],
  );

  const parts = putAllParts(env, uploadId, BIG);
  await env.ok(
    {
      action: 'upload_complete',
      share_id: id,
      name: 'big movie.avi',
      upload_id: uploadId,
      parts: [...parts].reverse(),
    },
    { as: 'alice' },
  );
  assertEquals(env.store.objects.get(key), BIG);
  assertEquals(env.db.shares.get(id)!.uploads, {});
  // A retried complete (answer lost) is harmless.
  await env.ok(
    { action: 'upload_complete', share_id: id, name: 'big movie.avi', upload_id: uploadId, parts },
    { as: 'alice' },
  );

  env.store.objects.set(`shares/${id}/timeStamps.csv`, 300);
  assertEquals(await env.ok({ action: 'finish', share_id: id }, { as: 'alice' }), {
    status: 'uploaded',
  });
});

Deno.test('multipart: upload_parts and upload_complete validate their input', async () => {
  const env = setup();
  const id = await bigShare(env);
  const uploadId = (
    await env.ok({ action: 'upload_start', share_id: id, name: 'big movie.avi' }, { as: 'alice' })
  ).upload_id as string;
  const parts = (p: unknown, upload_id: unknown = uploadId, name = 'big movie.avi') =>
    env.call({ action: 'upload_parts', share_id: id, name, upload_id, parts: p }, { as: 'alice' });

  assertEquals((await parts([0])).status, 400);
  assertEquals((await parts([4])).status, 400);
  assertEquals((await parts([1.5])).status, 400);
  assertEquals((await parts([1, 1])).status, 400);
  assertEquals((await parts('1')).status, 400);
  assertEquals((await parts([1], 42)).status, 400);
  assertEquals((await parts([1], '')).status, 400);
  const tooMany = await env.call(
    {
      action: 'upload_parts',
      share_id: id,
      name: 'big movie.avi',
      upload_id: uploadId,
      parts: Array.from({ length: 101 }, (_, i) => i + 1),
    },
    { as: 'alice' },
  );
  assertEquals(tooMany.status, 400);
  const stale = await parts([1], 'up-999');
  assertEquals(stale.status, 409);
  assertStringIncludes(stale.json.error as string, 'start it again');
  // Another file's upload id is not this file's.
  assertEquals((await parts([1], uploadId, 'timeStamps.csv')).status, 409);

  const done = putAllParts(env, uploadId, BIG);
  const complete = (p: unknown, upload_id: unknown = uploadId) =>
    env.call(
      { action: 'upload_complete', share_id: id, name: 'big movie.avi', upload_id, parts: p },
      {
        as: 'alice',
      },
    );
  assertEquals((await complete(done.slice(0, 2))).status, 400); // not all parts
  assertEquals((await complete([done[0], done[0], done[2]])).status, 400); // duplicate
  assertEquals((await complete([done[0], done[1], { part: 3 }])).status, 400); // no etag
  assertEquals((await complete([done[0], done[1], { part: 3, etag: 'a b' }])).status, 400);
  assertEquals((await complete([1, 2, 3])).status, 400);
  // S3 refuses a wrong etag: 422, the upload stays recorded for another try.
  const wrong = await complete([done[0], done[1], { part: 3, etag: '"wrong"' }]);
  assertEquals(wrong.status, 422);
  assertStringIncludes(wrong.json.error as string, 'InvalidPart');
  assertEquals(env.db.shares.get(id)!.uploads['big movie.avi'], uploadId);
  // An unknown upload id with no stored object.
  assertEquals((await complete(done, 'up-999')).status, 409);
  assertEquals((await complete(done)).status, 200);
});

Deno.test('multipart: upload_start resumes from the parts already stored', async () => {
  const env = setup();
  const id = await bigShare(env);
  const start = () =>
    env.ok({ action: 'upload_start', share_id: id, name: 'big movie.avi' }, { as: 'alice' });
  const uploadId = (await start()).upload_id as string;
  const p1 = env.store.putPart(uploadId, 1, PART_SIZE);
  env.store.putPart(uploadId, 2, 12345); // wrong size: not resumable, upload again
  const p3 = env.store.putPart(uploadId, 3, 1000);

  const again = await start();
  assertEquals(again.upload_id, uploadId);
  assertEquals(again.done, [
    { part: 1, etag: p1 },
    { part: 3, etag: p3 },
  ]);
  // URLs only for what is still missing.
  assertEquals(
    (again.requests as { part: number }[]).map((r) => r.part),
    [2],
  );
  assertEquals(env.store.uploads.size, 1); // no second upload created

  const p2 = env.store.putPart(uploadId, 2, PART_SIZE);
  await env.ok(
    {
      action: 'upload_complete',
      share_id: id,
      name: 'big movie.avi',
      upload_id: uploadId,
      parts: [
        { part: 1, etag: p1 },
        { part: 2, etag: p2 },
        { part: 3, etag: p3 },
      ],
    },
    { as: 'alice' },
  );

  // After a reload the completed file needs nothing more.
  const after = await start();
  assertEquals(after.upload_id, STORED_UPLOAD_ID);
  assertEquals(after.requests, []);
  assertEquals(
    (after.done as CompletedPart[]).map((p) => p.part),
    [1, 2, 3],
  );
  assertEquals(env.store.uploads.size, 0);
  await env.ok(
    {
      action: 'upload_complete',
      share_id: id,
      name: 'big movie.avi',
      upload_id: STORED_UPLOAD_ID,
      parts: after.done,
    },
    { as: 'alice' },
  );
  // ... and no part URLs for the pseudo id.
  assertEquals(
    (
      await env.call(
        {
          action: 'upload_parts',
          share_id: id,
          name: 'big movie.avi',
          upload_id: STORED_UPLOAD_ID,
          parts: [1],
        },
        { as: 'alice' },
      )
    ).status,
    409,
  );
});

Deno.test('multipart: an upload gone from S3 is replaced by a new one', async () => {
  const env = setup();
  const id = await bigShare(env);
  const first = (
    await env.ok({ action: 'upload_start', share_id: id, name: 'big movie.avi' }, { as: 'alice' })
  ).upload_id as string;
  env.store.uploads.delete(first); // aborted by the lifecycle rule
  const second = await env.ok(
    { action: 'upload_start', share_id: id, name: 'big movie.avi' },
    { as: 'alice' },
  );
  assert(second.upload_id !== first);
  assertEquals(second.done, []);
  assertEquals(env.db.shares.get(id)!.uploads, { 'big movie.avi': second.upload_id as string });
});

Deno.test(
  'multipart: a concurrent start that loses the claim adopts the recorded upload',
  async () => {
    const env = setup();
    const id = await bigShare(env);
    // Another request recorded its upload between our read and our claim.
    const realClaim = env.db.claimUpload.bind(env.db);
    let raced = false;
    env.db.claimUpload = async (shareId, name, uploadId) => {
      if (!raced) {
        raced = true;
        const other = await env.store.createMultipart(`shares/${id}/${name}`);
        env.store.putPart(other, 1, PART_SIZE);
        await realClaim(shareId, name, other);
      }
      return await realClaim(shareId, name, uploadId);
    };
    const r = await env.ok(
      { action: 'upload_start', share_id: id, name: 'big movie.avi' },
      { as: 'alice' },
    );
    const recorded = env.db.shares.get(id)!.uploads['big movie.avi'];
    assertEquals(r.upload_id, recorded);
    assertEquals((r.done as CompletedPart[]).length, 1);
    assertEquals(env.store.aborted.length, 1);
    assertEquals(env.store.uploads.size, 1);
  },
);

Deno.test(
  'multipart: complete answers NoSuchUpload as done when the object is stored',
  async () => {
    const env = setup();
    const id = await bigShare(env);
    const uploadId = (
      await env.ok({ action: 'upload_start', share_id: id, name: 'big movie.avi' }, { as: 'alice' })
    ).upload_id as string;
    const parts = putAllParts(env, uploadId, BIG);
    // S3 completed it, but the answer was lost before we released the id.
    await env.store.completeMultipart(`shares/${id}/big movie.avi`, uploadId, parts);
    await env.ok(
      {
        action: 'upload_complete',
        share_id: id,
        name: 'big movie.avi',
        upload_id: uploadId,
        parts,
      },
      { as: 'alice' },
    );
    assertEquals(env.db.shares.get(id)!.uploads, {});
  },
);

// ── finish ─────────────────────────────────────────────────────────────────

Deno.test('finish: missing or wrong-size objects are 422 and leave status uploading', async () => {
  const env = setup();
  const id = await createShare(env);
  storeAll(env, id);
  env.store.objects.delete(`shares/${id}/timeStamps.csv`);
  let r = await env.call({ action: 'finish', share_id: id }, { as: 'alice' });
  assertEquals(r.status, 422);
  assertStringIncludes(r.json.error as string, 'timeStamps.csv has not been uploaded');
  env.store.objects.set(`shares/${id}/timeStamps.csv`, 3);
  r = await env.call({ action: 'finish', share_id: id }, { as: 'alice' });
  assertEquals(r.status, 422);
  assertStringIncludes(r.json.error as string, 'declared 300');
  assertEquals(env.db.shares.get(id)!.status, 'uploading');
});

Deno.test('finish marks uploaded, notifies once; a failing mail is harmless', async () => {
  const sent: ShareRow[] = [];
  const env = setup({}, (row) => {
    sent.push(row);
    return Promise.reject(new Error('mail down'));
  });
  const id = await createShare(env, 'bob');
  storeAll(env, id);
  assertEquals(await env.ok({ action: 'finish', share_id: id }, { as: 'bob' }), {
    status: 'uploaded',
  });
  const row = env.db.shares.get(id)!;
  assertEquals(row.status, 'uploaded');
  assertEquals(row.uploaded_at, env.clock.iso());
  assertEquals(sent.length, 1);
  assertEquals(sent[0].status, 'uploaded');
  // The idempotent retry sends no second email.
  assertEquals(await env.ok({ action: 'finish', share_id: id }, { as: 'bob' }), {
    status: 'uploaded',
  });
  assertEquals(sent.length, 1);
});

Deno.test('a failed finish check sends no notification', async () => {
  const sent: ShareRow[] = [];
  const env = setup({}, (row) => {
    sent.push(row);
    return Promise.resolve();
  });
  const id = await createShare(env);
  assertEquals((await env.call({ action: 'finish', share_id: id }, { as: 'alice' })).status, 422);
  assertEquals(sent.length, 0);
});

// ── download_url ───────────────────────────────────────────────────────────

Deno.test('download_url: admins only (no file hosting); stored statuses only', async () => {
  const env = setup();
  const id = await createShare(env, 'alice');
  const dl = (as: string, name = '0.avi') =>
    env.call({ action: 'download_url', share_id: id, name }, { as });

  assertEquals((await dl('admin')).status, 409); // still uploading
  storeAll(env, id);
  await env.ok({ action: 'finish', share_id: id }, { as: 'alice' });

  const r = await dl('admin');
  assertEquals(r.status, 200);
  const req = r.json.request as PresignedRequest;
  assertEquals([req.method, req.expires_in, req.headers], ['GET', GET_URL_EXPIRES_S, {}]);
  assertEquals(env.store.presigned.at(-1), {
    method: 'GET',
    key: `shares/${id}/0.avi`,
    contentLength: undefined,
    query: {
      'response-content-disposition': 'attachment; filename="0.avi"',
      'response-content-type': 'application/octet-stream',
    },
  });
  // Not even the uploader downloads, in any status: it looks like a missing share.
  for (const as of ['alice', 'bob', 'carol']) {
    const no = await dl(as);
    assertEquals([no.status, no.json.error], [404, 'share not found'], as);
  }
  assertEquals((await dl('admin', 'nope.avi')).status, 404);

  await env.ok({ action: 'review', share_id: id, decision: 'approve' }, { as: 'admin' });
  assertEquals((await dl('admin')).status, 200);
  assertEquals((await dl('alice')).status, 404);
  await env.ok({ action: 'ingest_done', share_id: id }, ingestAs());
  assertEquals((await dl('admin')).status, 200);
  assertEquals((await dl('alice')).status, 404);
  await env.ok({ action: 'delete', share_id: id }, { as: 'admin' });
  assertEquals((await dl('admin')).status, 409);
});

Deno.test('downloadQuery: attachment under the declared name, as octet-stream', () => {
  assertEquals(downloadQuery('My Session 01.avi'), {
    'response-content-disposition': 'attachment; filename="My Session 01.avi"',
    'response-content-type': 'application/octet-stream',
  });
  assertThrows(() => downloadQuery('a"b.avi'));
  assertThrows(() => downloadQuery('x.avi\r\nSet-Cookie: a=b'));
});

// ── delete ─────────────────────────────────────────────────────────────────

Deno.test(
  'delete: an uploader only cancels an unfinished upload; admins delete any share',
  async () => {
    const env = setup({ maxOpenPerUser: 10 });
    const del = (id: string, as: string) => env.call({ action: 'delete', share_id: id }, { as });

    const bobs = await uploaded(env, 'bob');
    assertEquals((await del(bobs, 'carol')).status, 404);
    assertEquals((await del(bobs, 'alice')).status, 404);
    const own = await del(bobs, 'bob');
    assertEquals(own.status, 403);
    assertEquals(
      own.json.error,
      'only the CaLab team can delete a finished share; ask them to delete it',
    );
    assertEquals(env.db.shares.get(bobs)!.status, 'uploaded');
    assertEquals(env.store.keys().length, 3);

    const approvedId = await approved(env);
    const rejectedId = await uploaded(env);
    await env.ok({ action: 'review', share_id: rejectedId, decision: 'reject' }, { as: 'admin' });
    for (const id of [approvedId, rejectedId]) assertEquals((await del(id, 'alice')).status, 403);

    // Cancelling an unfinished upload frees the slot and the storage.
    const open = await createShare(env, 'bob');
    assertEquals((await del(open, 'bob')).status, 200);
    assertEquals(env.db.shares.get(open)!.status, 'deleted');

    assertEquals((await del(bobs, 'admin')).status, 200);
    assertEquals((await del(approvedId, 'admin')).status, 200);
    assertEquals(env.db.shares.get(bobs)!.status, 'deleted');
    assertEquals(env.store.keys(), []);
  },
);

Deno.test(
  'delete aborts recorded and listed multiparts, deletes objects; a repeat does nothing',
  async () => {
    const env = setup();
    const id = await bigShare(env);
    const recorded = (
      await env.ok({ action: 'upload_start', share_id: id, name: 'big movie.avi' }, { as: 'alice' })
    ).upload_id as string;
    // An upload S3 has but the row lost (crash between create and claim).
    const orphan = await env.store.createMultipart(`shares/${id}/big movie.avi`);
    // Someone else's upload is left alone.
    const other = await env.store.createMultipart('shares/another/x.avi');
    env.store.objects.set(`shares/${id}/timeStamps.csv`, 300);

    assertEquals(await env.ok({ action: 'delete', share_id: id }, { as: 'alice' }), {});
    const row = env.db.shares.get(id)!;
    assertEquals(row.status, 'deleted');
    assertEquals(row.deleted_at, env.clock.iso());
    assertEquals(row.backup_removed, true); // never reached solaris
    assertEquals(row.objects_purged, false); // the follow-up purge is still to come
    assertEquals(env.store.aborted.sort(), [orphan, recorded].sort());
    assertEquals([...env.store.uploads.keys()], [other]);
    assertEquals(env.store.keys(), []);
    // Upload actions stop; a repeated delete succeeds without cleaning up again.
    assertEquals(
      (
        await env.call(
          { action: 'upload_start', share_id: id, name: 'big movie.avi' },
          { as: 'alice' },
        )
      ).status,
      409,
    );
    const deletes = env.store.deleted.length;
    assertEquals(await env.ok({ action: 'delete', share_id: id }, { as: 'alice' }), {});
    assertEquals(await env.ok({ action: 'delete', share_id: id }, { as: 'admin' }), {});
    assertEquals(env.store.deleted.length, deletes);
  },
);

Deno.test('delete of approved / backed-up shares asks solaris to remove its copy', async () => {
  const env = setup();
  const a = await approved(env);
  const b = await approved(env);
  await env.ok({ action: 'ingest_done', share_id: b }, ingestAs());
  const rejected = await uploaded(env);
  await env.ok({ action: 'review', share_id: rejected, decision: 'reject' }, { as: 'admin' });
  for (const id of [a, b, rejected])
    await env.ok({ action: 'delete', share_id: id }, { as: 'admin' });
  assertEquals(env.db.shares.get(a)!.backup_removed, false);
  assertEquals(env.db.shares.get(b)!.backup_removed, false);
  assertEquals(env.db.shares.get(rejected)!.backup_removed, true);
  const list = await env.ok({ action: 'ingest_list' }, ingestAs());
  assertEquals((list.deleted as { id: string }[]).map((d) => d.id).sort(), [a, b].sort());
});

// ── review ─────────────────────────────────────────────────────────────────

Deno.test('review approve keeps the objects and stores note and time', async () => {
  const env = setup();
  const id = await createShare(env);
  // Only uploaded shares can be reviewed.
  assertEquals(
    (await env.call({ action: 'review', share_id: id, decision: 'approve' }, { as: 'admin' }))
      .status,
    409,
  );
  storeAll(env, id);
  await env.ok({ action: 'finish', share_id: id }, { as: 'alice' });
  env.clock.t += HOUR;
  assertEquals(
    await env.ok(
      { action: 'review', share_id: id, decision: 'approve', note: 'nice' },
      { as: 'admin' },
    ),
    {},
  );
  const row = env.db.shares.get(id)!;
  assertEquals(
    [row.status, row.review_note, row.reviewed_at],
    ['approved', 'nice', env.clock.iso()],
  );
  assertEquals(env.store.keys().length, 3);
  assertEquals(
    (await env.call({ action: 'review', share_id: id, decision: 'reject' }, { as: 'admin' }))
      .status,
    409,
  );
});

Deno.test('review reject deletes objects; bad decision or note is 400', async () => {
  const env = setup();
  const id = await uploaded(env);
  const review = (extra: Record<string, unknown>) =>
    env.call({ action: 'review', share_id: id, ...extra }, { as: 'admin' });
  assertEquals((await review({ decision: 'maybe' })).status, 400);
  assertEquals((await review({ decision: 'reject', note: 'x'.repeat(1001) })).status, 400);
  assertEquals((await review({ decision: 'reject', note: 5 })).status, 400);
  assertEquals((await review({ decision: 'reject', note: 'not imaging' })).status, 200);
  const row = env.db.shares.get(id)!;
  assertEquals([row.status, row.review_note], ['rejected', 'not imaging']);
  assertEquals(env.store.keys(), []);
  assertEquals(
    (
      await env.call(
        { action: 'review', share_id: '00000000-0000-4000-8000-999999999999', decision: 'approve' },
        { as: 'admin' },
      )
    ).status,
    404,
  );
});

// ── solaris backup (ingest) ────────────────────────────────────────────────

Deno.test('ingest actions need the right token; a user session is not enough', async () => {
  const env = setup();
  const id = await approved(env);
  for (const body of [
    { action: 'ingest_list' },
    { action: 'ingest_download_url', share_id: id, name: '0.avi' },
    { action: 'ingest_done', share_id: id },
    { action: 'ingest_removed', share_id: id },
  ]) {
    assertEquals((await env.call(body)).status, 401);
    assertEquals((await env.call(body, { as: 'admin' })).status, 401);
    assertEquals((await env.call(body, ingestAs('i'.repeat(39) + 'x'))).status, 401);
    assertEquals((await env.call(body, ingestAs('short'))).status, 401);
  }
  assertEquals(env.db.shares.get(id)!.status, 'approved');
});

Deno.test('ingest is disabled when INGEST_TOKEN is unset or too short', async () => {
  for (const token of [undefined, 'too-short']) {
    const env = setup({
      ingestToken: readEnv((k) => (k === 'INGEST_TOKEN' ? token : undefined)).ingestToken,
    });
    assertEquals((await env.call({ action: 'ingest_list' }, ingestAs(token ?? ''))).status, 503);
  }
});

Deno.test(
  'ingest_list: approved shares with their uploader, deleted shares pending removal',
  async () => {
    const env = setup({ maxOpenPerUser: 10 });
    const alices = await approved(env);
    const bobs = await uploaded(env, 'bob');
    await env.ok({ action: 'review', share_id: bobs, decision: 'approve' }, { as: 'admin' });
    await uploaded(env); // awaiting review: not listed
    const gone = await approved(env);
    await env.ok({ action: 'delete', share_id: gone }, { as: 'admin' });

    const list = await env.ok({ action: 'ingest_list' }, ingestAs());
    const rows = list.approved as Record<string, unknown>[];
    assertEquals(rows.map((r) => r.id).sort(), [alices, bobs].sort());
    const alicesRow = rows.find((r) => r.id === alices)!;
    assertEquals(Object.keys(alicesRow).sort(), ['files', 'id', 'user_id']);
    assertEquals(alicesRow.user_id, ALICE.id);
    assertEquals((alicesRow.files as unknown[]).length, 3);
    assertEquals(rows.find((r) => r.id === bobs)!.user_id, BOB.id);
    assertEquals(list.deleted, [{ id: gone, user_id: ALICE.id }]);
  },
);

Deno.test('ingest_download_url, ingest_done, ingest_removed', async () => {
  const env = setup();
  const id = await approved(env);
  const dl = await env.ok(
    { action: 'ingest_download_url', share_id: id, name: 'timeStamps.csv' },
    ingestAs(),
  );
  assertEquals((dl.request as PresignedRequest).method, 'GET');
  assertEquals(env.store.presigned.at(-1)!.key, `shares/${id}/timeStamps.csv`);
  assertEquals(env.store.presigned.at(-1)!.query, downloadQuery('timeStamps.csv'));
  assertEquals(
    (await env.call({ action: 'ingest_download_url', share_id: id, name: 'x.avi' }, ingestAs()))
      .status,
    404,
  );
  assertEquals(
    (await env.call({ action: 'ingest_removed', share_id: id }, ingestAs())).status,
    409,
  );

  assertEquals(await env.ok({ action: 'ingest_done', share_id: id }, ingestAs()), {});
  const row = env.db.shares.get(id)!;
  assertEquals([row.status, row.backed_up_at], ['backed_up', env.clock.iso()]);
  assertEquals(env.store.keys().length, 3); // the R2 copy is kept
  assertEquals(await env.ok({ action: 'ingest_done', share_id: id }, ingestAs()), {}); // retry
  // Only approved shares can be downloaded by the backup job.
  assertEquals(
    (await env.call({ action: 'ingest_download_url', share_id: id, name: '0.avi' }, ingestAs()))
      .status,
    409,
  );

  await env.ok({ action: 'delete', share_id: id }, { as: 'admin' });
  assertEquals(await env.ok({ action: 'ingest_removed', share_id: id }, ingestAs()), {});
  assertEquals(env.db.shares.get(id)!.backup_removed, true);
  assertEquals(await env.ok({ action: 'ingest_removed', share_id: id }, ingestAs()), {});
  assertEquals((await env.ok({ action: 'ingest_list' }, ingestAs())).deleted, []);

  const pending = await uploaded(env);
  assertEquals(
    (await env.call({ action: 'ingest_done', share_id: pending }, ingestAs())).status,
    409,
  );
  assertEquals(
    (
      await env.call(
        { action: 'ingest_done', share_id: '00000000-0000-4000-8000-999999999999' },
        ingestAs(),
      )
    ).status,
    404,
  );
  assertEquals((await env.call({ action: 'ingest_done', share_id: 'x' }, ingestAs())).status, 400);
});

// ── stale sweep ────────────────────────────────────────────────────────────

Deno.test(
  'any call of a user deletes their uploads idle for 48 h, aborting multiparts',
  async () => {
    const env = setup({ maxOpenPerUser: 1 });
    const id = await bigShare(env);
    const uploadId = (
      await env.ok({ action: 'upload_start', share_id: id, name: 'big movie.avi' }, { as: 'alice' })
    ).upload_id as string;
    env.store.objects.set(`shares/${id}/timeStamps.csv`, 300);

    env.clock.t += 47 * HOUR;
    assertEquals((await env.call(createBody(), { as: 'alice' })).status, 429);
    // Bob's calls do not sweep alice's uploads.
    env.clock.t += 2 * HOUR;
    await env.ok({ action: 'limits' }, { as: 'bob' });
    assertEquals(env.db.shares.get(id)!.status, 'uploading');

    await env.ok({ action: 'limits' }, { as: 'alice' });
    const row = env.db.shares.get(id)!;
    assertEquals(row.status, 'deleted');
    assertEquals(row.backup_removed, true);
    assertStringIncludes(row.review_note ?? '', '48 h');
    assertEquals(env.store.aborted, [uploadId]);
    assertEquals(env.store.keys(), []);
    await createShare(env);
  },
);

Deno.test('upload activity keeps a long upload alive', async () => {
  const env = setup();
  const id = await bigShare(env);
  const uploadId = (
    await env.ok({ action: 'upload_start', share_id: id, name: 'big movie.avi' }, { as: 'alice' })
  ).upload_id as string;
  for (let day = 0; day < 4; day++) {
    env.clock.t += 40 * HOUR;
    await env.ok(
      {
        action: 'upload_parts',
        share_id: id,
        name: 'big movie.avi',
        upload_id: uploadId,
        parts: [1],
      },
      { as: 'alice' },
    );
  }
  assertEquals(env.db.shares.get(id)!.status, 'uploading');
});

Deno.test('an upload still unfinished 7 days after create is deleted, however active', async () => {
  const env = setup();
  const id = await bigShare(env);
  const uploadId = (
    await env.ok({ action: 'upload_start', share_id: id, name: 'big movie.avi' }, { as: 'alice' })
  ).upload_id as string;
  const keepAlive = () =>
    env.call(
      {
        action: 'upload_parts',
        share_id: id,
        name: 'big movie.avi',
        upload_id: uploadId,
        parts: [1],
      },
      { as: 'alice' },
    );
  // Active every 40 h: fine until the deadline ...
  for (let t = 40; t < 168; t += 40) {
    env.clock.t += 40 * HOUR;
    assertEquals((await keepAlive()).status, 200);
  }
  assertEquals(env.db.shares.get(id)!.status, 'uploading');
  // ... and gone after it, even though it was active an hour ago.
  env.clock.t = Date.parse(env.db.shares.get(id)!.created_at) + 168 * HOUR + 1;
  assertEquals((await keepAlive()).status, 409);
  const row = env.db.shares.get(id)!;
  assertEquals(row.status, 'deleted');
  assertStringIncludes(row.review_note ?? '', 'within 168 h of its start');
  assertEquals(env.store.aborted, [uploadId]);
});

Deno.test('SHARE_UPLOAD_DEADLINE_HOURS sets the deadline; ingest_list sweeps it too', async () => {
  const env = setup({ uploadDeadlineHours: 10 });
  const id = await createShare(env);
  env.clock.t += 9 * HOUR;
  await env.ok({ action: 'upload_start', share_id: id, name: '0.avi' }, { as: 'alice' });
  env.clock.t += 2 * HOUR;
  await env.ok({ action: 'ingest_list' }, ingestAs());
  assertEquals(env.db.shares.get(id)!.status, 'deleted');
});

Deno.test("ingest_list deletes everyone's stale uploads, never finished ones", async () => {
  const env = setup();
  const a = await createShare(env, 'alice');
  const b = await uploaded(env, 'bob');
  env.clock.t += 72 * HOUR;
  await env.ok({ action: 'ingest_list' }, ingestAs());
  assertEquals(env.db.shares.get(a)!.status, 'deleted');
  assertEquals(env.db.shares.get(b)!.status, 'uploaded');
  // Stale deletions never reached solaris: not in the deleted list.
  assertEquals((await env.ok({ action: 'ingest_list' }, ingestAs())).deleted, []);
});

// ── follow-up purge ────────────────────────────────────────────────────────

Deno.test('ingest_list purges deleted / rejected shares again once every URL expired', async () => {
  const env = setup({ maxOpenPerUser: 10 });
  // A cancelled upload, a rejected share, an admin-deleted one.
  const cancelled = await bigShare(env);
  const uploadId = (
    await env.ok(
      { action: 'upload_start', share_id: cancelled, name: 'big movie.avi' },
      { as: 'alice' },
    )
  ).upload_id as string;
  await env.ok({ action: 'delete', share_id: cancelled }, { as: 'alice' });
  const rejected = await uploaded(env);
  await env.ok({ action: 'review', share_id: rejected, decision: 'reject' }, { as: 'admin' });
  const removed = await approved(env);
  await env.ok({ action: 'delete', share_id: removed }, { as: 'admin' });
  const kept = await approved(env);
  for (const id of [cancelled, rejected, removed]) {
    assertEquals(env.db.shares.get(id)!.objects_purged, false, id);
  }

  // Leftovers: an object written late (a lost cleanup) and an upload S3 still lists.
  env.store.objects.set(`shares/${rejected}/0.avi`, 5000);
  const late = await env.store.createMultipart(`shares/${cancelled}/big movie.avi`);

  // Too early: a URL handed out before the delete may still be valid.
  env.clock.t += PURGE_AFTER_MS - 1000;
  await env.ok({ action: 'ingest_list' }, ingestAs());
  assert(env.store.objects.has(`shares/${rejected}/0.avi`));
  assertEquals(env.db.shares.get(rejected)!.objects_purged, false);

  env.clock.t += 2000;
  await env.ok({ action: 'ingest_list' }, ingestAs());
  assert(!env.store.objects.has(`shares/${rejected}/0.avi`));
  assert(env.store.aborted.includes(late));
  assert(env.store.aborted.includes(uploadId)); // aborted on the delete already
  for (const id of [cancelled, rejected, removed]) {
    assertEquals(env.db.shares.get(id)!.objects_purged, true, id);
  }
  assertEquals(env.db.shares.get(kept)!.objects_purged, false); // approved: untouched
  assertEquals(env.store.keys().length, 3); // only the approved share's files

  // Purged once: the next calls leave them alone.
  const deletes = env.store.deleted.length;
  await env.ok({ action: 'ingest_list' }, ingestAs());
  assertEquals(env.store.deleted.length, deletes);
});

Deno.test('the follow-up purge is bounded per call and survives a failing share', async () => {
  const env = setup({ maxOpenPerUser: 100, maxCreatesPerDay: 100 });
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) {
    const id = await createShare(env);
    await env.ok({ action: 'delete', share_id: id }, { as: 'alice' });
    ids.push(id);
  }
  env.clock.t += PURGE_AFTER_MS + 1000;
  const realDelete = env.store.delete.bind(env.store);
  env.store.delete = (key: string) =>
    key.startsWith(`shares/${ids[0]}/`) ? Promise.reject(new Error('R2 down')) : realDelete(key);
  await env.ok({ action: 'ingest_list' }, ingestAs());
  const purged = () => ids.filter((id) => env.db.shares.get(id)!.objects_purged).length;
  assertEquals(purged(), 9); // 10 per call, the failing one stays pending
  assertEquals(env.db.shares.get(ids[0])!.objects_purged, false);
  env.store.delete = realDelete;
  await env.ok({ action: 'ingest_list' }, ingestAs());
  assertEquals(purged(), 12);
});

// ── finish: early exit ─────────────────────────────────────────────────────

Deno.test('finish stops HEADing at the first batch with a missing file', async () => {
  const env = setup();
  const files = Array.from({ length: 100 }, (_, i) =>
    file(`f${String(i).padStart(3, '0')}.avi`, 10),
  );
  const id = await createShare(env, 'alice', { files });
  storeAll(env, id);
  env.store.objects.delete(`shares/${id}/f020.avi`);
  const r = await env.call({ action: 'finish', share_id: id }, { as: 'alice' });
  assertEquals([r.status, r.json.error], [422, 'f020.avi has not been uploaded']);
  assertEquals(env.store.heads.length, 32); // two batches of 16, not 100
});

// ── request body ───────────────────────────────────────────────────────────

Deno.test('a body above 4 MiB is 413: by Content-Length, or counted in bytes', async () => {
  const env = setup();
  const declared = await env.handler(
    new Request('https://edge.local/share', {
      method: 'POST',
      headers: { authorization: 'Bearer alice', 'content-length': String(5 * 1024 * 1024) },
      body: '{}',
    }),
  );
  assertEquals(declared.status, 413);
  // 1.5 M three-byte characters: under 4 Mi UTF-16 units, above 4 MiB of UTF-8.
  const big = JSON.stringify({ action: 'limits', pad: '€'.repeat(1_500_000) });
  assert(big.length < 4 * 1024 * 1024);
  const streamed = await env.handler(
    new Request('https://edge.local/share', {
      method: 'POST',
      headers: { authorization: 'Bearer alice' },
      body: new Blob([big]).stream(),
    }),
  );
  assertEquals(streamed.status, 413);
  assertEquals((await streamed.json()).error, 'request body too large');
  // readBodyCapped stops reading as soon as the cap is passed.
  let pulled = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(c) {
      pulled++;
      c.enqueue(new Uint8Array(1024 * 1024));
    },
  });
  await assertRejects(() =>
    readBodyCapped(new Request('https://x', { method: 'POST', body: endless }), 4 * 1024 * 1024),
  );
  assert(pulled <= 8, `pulled ${pulled} chunks`);
  assertEquals(
    await readBodyCapped(new Request('https://x', { method: 'POST', body: '{"a":"ü"}' }), 100),
    '{"a":"ü"}',
  );
});

// ── helpers ────────────────────────────────────────────────────────────────

Deno.test('file names and extensions', () => {
  for (const ok of ['a.avi', 'My Session 01.avi', 'x_y-z.calaraw.gz', 'a'.repeat(196) + '.tif']) {
    assert(validFileName(ok), ok);
  }
  for (const bad of ['', '.avi', 'a/b', 'a\\b', 'a:b', 'ä.avi', 'a'.repeat(201), 5, null]) {
    assert(!validFileName(bad), String(bad));
  }
  assert(fileAllowed('TimeStamps.CSV', 'raw-imaging'));
  assert(fileAllowed('frames-0003.CALARAW.GZ', 'raw-imaging'));
  assert(!fileAllowed('x.gz', 'raw-imaging'));
  assert(!fileAllowed('foo.csv', 'raw-imaging'));
  assert(fileAllowed('foo.csv', 'behavior'));
  assert(!fileAllowed('foo.mp4', 'traces'));
});

Deno.test('part arithmetic and resumable parts', () => {
  assertEquals(partCount(BIG), 3);
  assertEquals(partCount(PART_SIZE * 2), 2);
  assertEquals([partBytes(BIG, 1), partBytes(BIG, 3)], [PART_SIZE, 1000]);
  assertEquals(partBytes(PART_SIZE * 2, 2), PART_SIZE);
  assertEquals(
    resumableParts(
      [
        { part: 3, etag: 'c', size: 1000 },
        { part: 1, etag: 'a', size: PART_SIZE },
        { part: 2, etag: 'b', size: 5 },
        { part: 4, etag: 'd', size: 1000 },
      ],
      BIG,
    ),
    [
      { part: 1, etag: 'a' },
      { part: 3, etag: 'c' },
    ],
  );
  assert(MAX_FILE_BYTES > 500 * 1024 ** 3);
});

Deno.test('timingSafeEqual', async () => {
  assertEquals(await timingSafeEqual('abc', 'abc'), true);
  assertEquals(await timingSafeEqual('abc', 'abd'), false);
  assertEquals(await timingSafeEqual('abc', 'abcd'), false);
});

Deno.test('readEnv: defaults per the plan, SHARE_* overrides, junk ignored', () => {
  const d = readEnv(() => undefined);
  assertEquals(d.maxBytes, 500 * 1024 ** 3);
  assertEquals(d.userLimitBytes, 500 * 1024 ** 3);
  assertEquals(d.maxOpenPerUser, 3);
  assertEquals(d.globalCapBytes, 3 * 1024 ** 4);
  assertEquals(d.staleUploadHours, 48);
  assertEquals(d.uploadDeadlineHours, 168);
  assertEquals(d.maxCreatesPerDay, 10);
  assertEquals(d.ingestToken, null);
  const env = readEnv(
    (k) =>
      ({
        SHARE_MAX_BYTES: '1000',
        SHARE_USER_LIMIT_BYTES: '2000',
        SHARE_GLOBAL_CAP_BYTES: 'lots',
        SHARE_MAX_OPEN_PER_USER: '5',
        SHARE_STALE_HOURS: '-1',
        SHARE_UPLOAD_DEADLINE_HOURS: '72',
        SHARE_MAX_CREATES_PER_DAY: '0',
        SHARE_EXTRA_ORIGINS: ' https://a.example , ,https://b.example',
        INGEST_TOKEN: ` ${'t'.repeat(32)} `,
      })[k],
  );
  assertEquals(env.maxBytes, 1000);
  assertEquals(env.userLimitBytes, 2000);
  assertEquals(env.globalCapBytes, 3 * 1024 ** 4);
  assertEquals(env.maxOpenPerUser, 5);
  assertEquals(env.staleUploadHours, 48);
  assertEquals(env.uploadDeadlineHours, 72);
  assertEquals(env.maxCreatesPerDay, 10);
  assertEquals(env.extraOrigins, ['https://a.example', 'https://b.example']);
  assertEquals(env.ingestToken, 't'.repeat(32));
});

Deno.test('XML helpers', () => {
  assertEquals(xmlUnescape('&quot;a&amp;b&quot; &lt;&gt; &apos; &#65;&#x42;'), '"a&b" <> \' AB');
  assertEquals(xmlText('<R><UploadId>x&amp;y</UploadId></R>', 'UploadId'), 'x&y');
  assertEquals(xmlText('<R></R>', 'UploadId'), null);
  assertEquals(
    completeXml([{ part: 1, etag: '"a<b"' }]),
    '<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>&quot;a&lt;b&quot;</ETag></Part></CompleteMultipartUpload>',
  );
});

// ── notification email ─────────────────────────────────────────────────────

Deno.test('notification config, text and Resend request', async () => {
  assertEquals(
    readNotifyConfig(() => undefined),
    null,
  );
  assertEquals(
    readNotifyConfig((k) => (k === 'RESEND_API_KEY' ? 're_x' : undefined)),
    null,
  );
  // The old DONATION_* names are not read.
  assertEquals(
    readNotifyConfig((k) => ({ RESEND_API_KEY: 're_x', DONATION_NOTIFY_EMAILS: 'a@lab.edu' })[k]),
    null,
  );
  const cfg = readNotifyConfig(
    (k) =>
      ({
        RESEND_API_KEY: 're_x',
        SHARE_NOTIFY_EMAILS: 'a@lab.edu, b@lab.edu, nope',
        SHARE_ADMIN_URL: 'https://admin.test/shares',
      })[k],
  )!;
  assertEquals(cfg.to, ['a@lab.edu', 'b@lab.edu']);
  assertStringIncludes(cfg.from, 'onboarding@resend.dev');
  assertEquals(cfg.adminUrl, 'https://admin.test/shares');

  const env = setup();
  const id = await createShare(env, 'alice');
  const row = env.db.shares.get(id)!;
  const { subject, text } = notificationText(row, cfg.adminUrl);
  assertStringIncludes(subject, 'New CaLab share: Mouse 7, open field (cala, ');
  assertStringIncludes(text, 'From:       alice@lab.org (contact OK: no)');
  assertStringIncludes(text, 'App:        cala');
  assertStringIncludes(text, 'Data types: raw-imaging, behavior');
  assertStringIncludes(text, 'Credit:     A. Uploader, Some Lab');
  assertStringIncludes(text, 'Terms:      2026-12-v2');
  assertStringIncludes(text, 'in 3 file(s)');
  assertStringIncludes(text, 'https://admin.test/shares');
  assertEquals(text.includes('Benchmark'), false);
  assertEquals(text.includes('Task:'), false);
  assertEquals(notificationText(row, null).text.includes('Review:'), false);

  // A Storage-page share: task and analysis tool instead of the app.
  const general = notificationText(
    {
      ...row,
      app: 'general',
      uploader_email: null,
      contact_ok: true,
      meta: {
        task: 'open field',
        analysis_tool: 'CaImAn',
        fps: 20,
        behavior_measures: ['position', 'head direction'],
      },
    },
    null,
  );
  assertStringIncludes(general.subject, '(raw-imaging, behavior, ');
  assertStringIncludes(general.text, 'From:       - (contact OK: yes)');
  assertStringIncludes(general.text, 'Behavior:   position, head direction');
  assertStringIncludes(general.text, 'Task:       open field');
  assertStringIncludes(general.text, 'Analysis:   CaImAn');
  assertEquals(general.text.includes('App:'), false);

  let seen: { url: string; init: RequestInit } | null = null;
  const notify = resendNotifier(cfg, ((url: string, init: RequestInit) => {
    seen = { url, init };
    return Promise.resolve(new Response('{"id":"x"}', { status: 200 }));
  }) as typeof fetch);
  await notify(row);
  assertEquals(seen!.url, 'https://api.resend.com/emails');
  const body = JSON.parse(seen!.init.body as string);
  assertEquals(body.to, ['a@lab.edu', 'b@lab.edu']);
  assertEquals((seen!.init.headers as Record<string, string>).authorization, 'Bearer re_x');

  const failing = resendNotifier(cfg, (() =>
    Promise.resolve(new Response('bad', { status: 422 }))) as typeof fetch);
  await assertRejects(() => failing(row), Error, 'Resend 422');
});

// ── R2 client ──────────────────────────────────────────────────────────────

const R2 = {
  accountId: 'acct',
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'secret',
  bucket: 'shares-bucket',
};

Deno.test('r2Store.presign: SigV4 query signature that covers content-length', async () => {
  const store = r2Store(R2, () => Promise.reject(new Error('presign must not fetch')));
  const put = await store.presign('PUT', 'shares/x/my file.avi', {
    expiresIn: 3600,
    contentLength: 1234,
  });
  const u = new URL(put.url);
  assertEquals(u.origin, 'https://acct.r2.cloudflarestorage.com');
  assertEquals(u.pathname, '/shares-bucket/shares/x/my%20file.avi');
  assertMatch(u.searchParams.get('X-Amz-Signature') ?? '', /^[0-9a-f]{64}$/);
  assertEquals(u.searchParams.get('X-Amz-Expires'), '3600');
  assertEquals(u.searchParams.get('X-Amz-SignedHeaders'), 'content-length;host');
  assertStringIncludes(u.searchParams.get('X-Amz-Credential') ?? '', '/auto/s3/aws4_request');
  assertEquals(put.method, 'PUT');
  assertEquals(put.headers, { 'content-length': '1234' });
  assertEquals(put.expires_in, 3600);

  const other = await store.presign('PUT', 'shares/x/my file.avi', {
    expiresIn: 3600,
    contentLength: 1235,
  });
  assert(
    new URL(other.url).searchParams.get('X-Amz-Signature') !==
      u.searchParams.get('X-Amz-Signature'),
  );

  const get = await store.presign('GET', 'shares/x/meta.json', { expiresIn: 3600 });
  assertEquals(get.method, 'GET');
  assertEquals(new URL(get.url).searchParams.get('X-Amz-SignedHeaders'), 'host');
});

Deno.test('r2Store.presign: an UploadPart URL signs partNumber and uploadId', async () => {
  const store = r2Store(R2, () => Promise.reject(new Error('presign must not fetch')));
  const sign = (part: string) =>
    store.presign('PUT', 'shares/x/big.avi', {
      expiresIn: 3600,
      contentLength: PART_SIZE,
      query: { partNumber: part, uploadId: 'abc~123' },
    });
  const a = new URL((await sign('1')).url);
  assertEquals(a.searchParams.get('partNumber'), '1');
  assertEquals(a.searchParams.get('uploadId'), 'abc~123');
  assertEquals(a.searchParams.get('X-Amz-SignedHeaders'), 'content-length;host');
  const b = new URL((await sign('2')).url);
  assert(a.searchParams.get('X-Amz-Signature') !== b.searchParams.get('X-Amz-Signature'));
});

/**
 * Recompute a presigned URL's SigV4 signature the way S3 checks it (decode
 * the query, re-encode RFC 3986, sort; UNSIGNED-PAYLOAD), independent of
 * aws4fetch. Only `host` may be signed (GET URLs).
 */
async function verifyPresignedGet(url: string, secret: string): Promise<boolean> {
  const u = new URL(url);
  const enc = (x: string) =>
    encodeURIComponent(x).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  // S3 reads the raw query: split on & and =, percent-decode (no '+' rule).
  const pairs = u.search
    .slice(1)
    .split('&')
    .map((kv) => kv.split('=').map((x) => decodeURIComponent(x)) as [string, string]);
  const given = pairs.find(([k]) => k === 'X-Amz-Signature')![1];
  const canonicalQuery = pairs
    .filter(([k]) => k !== 'X-Amz-Signature')
    .map(([k, v]) => [enc(k), enc(v)])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const get = (k: string) => pairs.find(([key]) => key === k)![1];
  assertEquals(get('X-Amz-SignedHeaders'), 'host');
  const canonical = [
    'GET',
    u.pathname,
    canonicalQuery,
    `host:${u.host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const te = new TextEncoder();
  const hex = (b: ArrayBuffer) =>
    [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
  const hmac = async (key: BufferSource, data: string) =>
    await crypto.subtle.sign(
      'HMAC',
      await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
      te.encode(data),
    );
  const date = get('X-Amz-Date');
  const scope = get('X-Amz-Credential').split('/').slice(1).join('/');
  const toSign = [
    'AWS4-HMAC-SHA256',
    date,
    scope,
    hex(await crypto.subtle.digest('SHA-256', te.encode(canonical))),
  ].join('\n');
  const [day, region, service] = scope.split('/');
  let key = await hmac(te.encode(`AWS4${secret}`), day);
  for (const part of [region, service, 'aws4_request']) key = await hmac(key, part);
  return hex(await hmac(key, toSign)) === given;
}

Deno.test(
  'r2Store.presign: a download URL signs response-content-disposition / -type',
  async () => {
    const store = r2Store(R2, () => Promise.reject(new Error('presign must not fetch')));
    const get = await store.presign('GET', 'shares/x/My Session 01.avi', {
      expiresIn: GET_URL_EXPIRES_S,
      query: downloadQuery('My Session 01.avi'),
    });
    const u = new URL(get.url);
    assertEquals(
      u.searchParams.get('response-content-disposition'),
      'attachment; filename="My Session 01.avi"',
    );
    assertEquals(u.searchParams.get('response-content-type'), 'application/octet-stream');
    // RFC 3986 in the URL (a space is %20, never '+', which S3 may read as a plus).
    assert(!u.search.includes('+'), u.search);
    assertStringIncludes(u.search, 'filename%3D%22My%20Session%2001.avi%22');
    assert(await verifyPresignedGet(get.url, R2.secretAccessKey), 'signature must verify');
    // A tampered parameter breaks it.
    const tampered = get.url.replace('attachment', 'inline');
    assert(!(await verifyPresignedGet(tampered, R2.secretAccessKey)));
    // A plain GET verifies too, and part URLs keep their query.
    const plain = await store.presign('GET', 'shares/x/a.avi', { expiresIn: 60 });
    assert(await verifyPresignedGet(plain.url, R2.secretAccessKey));
  },
);

Deno.test('r2Store.putEmpty: a signed PUT with an empty body', async () => {
  const { seen, store } = fakeR2(() => new Response(null, { status: 200 }));
  await store.putEmpty('shares/x/empty file.csv');
  const req = seen[0];
  assertEquals(req.method, 'PUT');
  assertEquals(
    req.url,
    'https://acct.r2.cloudflarestorage.com/shares-bucket/shares/x/empty%20file.csv',
  );
  assertEquals((await req.arrayBuffer()).byteLength, 0);
  assert(req.headers.get('authorization')?.startsWith('AWS4-HMAC-SHA256'));
  const failing = fakeR2(() => xml('<Error><Code>AccessDenied</Code></Error>', 403)).store;
  await assertRejects(() => failing.putEmpty('k'), S3Error);
});

/** A fake R2 endpoint: answers by method + query, records every request. */
function fakeR2(answer: (req: Request, u: URL) => Response) {
  const seen: Request[] = [];
  const fetchFn = ((input: RequestInfo | URL) => {
    const req = input as Request;
    seen.push(req);
    return Promise.resolve(answer(req, new URL(req.url)));
  }) as typeof fetch;
  return { seen, store: r2Store(R2, fetchFn) };
}

const xml = (body: string, status = 200) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>${body}`, { status });

Deno.test('r2Store: head, delete', async () => {
  const { seen, store } = fakeR2((req) => {
    if (req.method === 'HEAD') {
      return req.url.endsWith('/missing')
        ? new Response(null, { status: 404 })
        : new Response(null, { status: 200, headers: { 'content-length': '42' } });
    }
    return new Response(null, { status: req.url.endsWith('/missing') ? 404 : 204 });
  });
  assertEquals(await store.head('shares/x/a b.avi'), 42);
  assertEquals(
    seen[0].url,
    'https://acct.r2.cloudflarestorage.com/shares-bucket/shares/x/a%20b.avi',
  );
  assertEquals(await store.head('missing'), null);
  await store.delete('shares/x/a');
  await store.delete('missing');
  assertEquals(seen.at(-1)!.method, 'DELETE');
  assert(seen.every((r) => r.headers.get('authorization')?.startsWith('AWS4-HMAC-SHA256')));
});

Deno.test('r2Store: create, list parts (paged), complete, abort', async () => {
  const { seen, store } = fakeR2((req, u) => {
    if (req.method === 'POST' && u.searchParams.has('uploads')) {
      return xml(
        '<InitiateMultipartUploadResult><Bucket>b</Bucket><Key>k</Key><UploadId>up~1</UploadId></InitiateMultipartUploadResult>',
      );
    }
    if (req.method === 'GET' && u.searchParams.get('uploadId') === 'gone') {
      return xml('<Error><Code>NoSuchUpload</Code></Error>', 404);
    }
    if (req.method === 'GET') {
      return u.searchParams.get('part-number-marker') === '0'
        ? xml(
            '<ListPartsResult><IsTruncated>true</IsTruncated><NextPartNumberMarker>1</NextPartNumberMarker>' +
              '<Part><PartNumber>1</PartNumber><ETag>&quot;e1&quot;</ETag><Size>67108864</Size></Part></ListPartsResult>',
          )
        : xml(
            '<ListPartsResult><IsTruncated>false</IsTruncated>' +
              '<Part><PartNumber>2</PartNumber><ETag>"e2"</ETag><Size>10</Size></Part></ListPartsResult>',
          );
    }
    if (req.method === 'POST')
      return xml(
        '<CompleteMultipartUploadResult><ETag>"x-2"</ETag></CompleteMultipartUploadResult>',
      );
    return new Response(null, { status: u.searchParams.get('uploadId') === 'gone' ? 404 : 204 });
  });

  assertEquals(await store.createMultipart('shares/x/big.avi'), 'up~1');
  const create = new URL(seen[0].url);
  assertEquals([seen[0].method, create.searchParams.has('uploads')], ['POST', true]);

  assertEquals(await store.listParts('shares/x/big.avi', 'up~1'), [
    { part: 1, etag: '"e1"', size: 67108864 },
    { part: 2, etag: '"e2"', size: 10 },
  ]);
  assertEquals(new URL(seen[2].url).searchParams.get('part-number-marker'), '1');
  assertEquals(await store.listParts('shares/x/big.avi', 'gone'), null);

  await store.completeMultipart('shares/x/big.avi', 'up~1', [
    { part: 1, etag: '"e1"' },
    { part: 2, etag: '"e2"' },
  ]);
  const complete = seen.at(-1)!;
  assertEquals(complete.method, 'POST');
  assertEquals(new URL(complete.url).searchParams.get('uploadId'), 'up~1');
  assertEquals(
    await complete.text(),
    completeXml([
      { part: 1, etag: '"e1"' },
      { part: 2, etag: '"e2"' },
    ]),
  );

  await store.abortMultipart('shares/x/big.avi', 'up~1');
  assertEquals(seen.at(-1)!.method, 'DELETE');
  assertEquals(new URL(seen.at(-1)!.url).searchParams.get('uploadId'), 'up~1');
  await store.abortMultipart('shares/x/big.avi', 'gone'); // 404 is fine
});

Deno.test('r2Store: complete surfaces S3 errors with their code, also on 200', async () => {
  const on200 = fakeR2(() => xml('<Error><Code>InvalidPart</Code></Error>', 200)).store;
  const e1 = await assertRejects(
    () => on200.completeMultipart('k', 'u', [{ part: 1, etag: '"e"' }]),
    S3Error,
  );
  assertEquals(e1.code, 'InvalidPart');
  const on404 = fakeR2(() => xml('<Error><Code>NoSuchUpload</Code></Error>', 404)).store;
  const e2 = await assertRejects(
    () => on404.completeMultipart('k', 'u', [{ part: 1, etag: '"e"' }]),
    S3Error,
  );
  assertEquals([e2.code, e2.status], ['NoSuchUpload', 404]);
});

Deno.test('r2Store.listMultipartUploads: prefix and paging', async () => {
  const { seen, store } = fakeR2((_req, u) =>
    u.searchParams.get('key-marker')
      ? xml(
          '<ListMultipartUploadsResult><IsTruncated>false</IsTruncated>' +
            '<Upload><Key>shares/x/b.avi</Key><UploadId>u2</UploadId></Upload></ListMultipartUploadsResult>',
        )
      : xml(
          '<ListMultipartUploadsResult><IsTruncated>true</IsTruncated>' +
            '<NextKeyMarker>shares/x/a.avi</NextKeyMarker><NextUploadIdMarker>u1</NextUploadIdMarker>' +
            '<Upload><Key>shares/x/a.avi</Key><UploadId>u1</UploadId></Upload></ListMultipartUploadsResult>',
        ),
  );
  assertEquals(await store.listMultipartUploads('shares/x/'), [
    { key: 'shares/x/a.avi', uploadId: 'u1' },
    { key: 'shares/x/b.avi', uploadId: 'u2' },
  ]);
  const first = new URL(seen[0].url);
  assertEquals(first.pathname, '/shares-bucket');
  assertEquals(
    [first.searchParams.has('uploads'), first.searchParams.get('prefix')],
    [true, 'shares/x/'],
  );
  assertEquals(new URL(seen[1].url).searchParams.get('upload-id-marker'), 'u1');
});

Deno.test('r2AccountId takes the bare ID or the pasted S3 API URL', () => {
  const id = '0123456789abcdef0123456789abcdef';
  assertEquals(r2AccountId(id), id);
  assertEquals(r2AccountId(` ${id.toUpperCase()} `), id);
  assertEquals(r2AccountId(`https://${id}.r2.cloudflarestorage.com/calab-shared-datasets`), id);
  assertThrows(() => r2AccountId('not-an-id'));
  assertThrows(() => r2AccountId(`${id}0`));
});
