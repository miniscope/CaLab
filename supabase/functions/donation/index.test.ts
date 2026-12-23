/**
 * Deno tests for the donation edge function.
 *
 * The handler runs against in-memory fakes of the database and the object
 * store (createHandler deps); the R2 client is checked against a recording
 * fetch. RLS on cala_donations is covered by supabase/tests/rls/.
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
  createHandler,
  type DonationDb,
  type DonationEnv,
  type DonationFile,
  type DonationPatch,
  type DonationRow,
  type DonationStatus,
  type DonationUser,
  type ObjectStore,
  r2AccountId,
  r2Store,
  readR2Config,
  readEnv,
  supabaseResolveUser,
  timingSafeEqual,
} from './index.ts';

// ── fakes ──────────────────────────────────────────────────────────────────

class FakeDb implements DonationDb {
  rows = new Map<string, DonationRow>();

  get(id: string): Promise<DonationRow | null> {
    const r = this.rows.get(id);
    return Promise.resolve(r ? structuredClone(r) : null);
  }
  transition(id: string, from: DonationStatus[], patch: DonationPatch): Promise<boolean> {
    const r = this.rows.get(id);
    if (!r || !from.includes(r.status)) return Promise.resolve(false);
    Object.assign(r, patch);
    return Promise.resolve(true);
  }
  listByStatus(status: DonationStatus): Promise<DonationRow[]> {
    return Promise.resolve([...this.rows.values()].filter((r) => r.status === status));
  }
}

class FakeStore implements ObjectStore {
  objects = new Map<string, Uint8Array>();
  /** Keys a GET was presigned for, in call order. */
  presigned: string[] = [];

  presignGet(key: string, expiresIn: number) {
    this.presigned.push(key);
    return Promise.resolve({
      url: `https://r2.test/${key}?X-Amz-Signature=fake`,
      headers: {},
      expires_in: expiresIn,
    });
  }
  copy(src: string, dst: string) {
    const o = this.objects.get(src);
    if (!o) return Promise.reject(new Error('no such key'));
    this.objects.set(dst, o.slice());
    return Promise.resolve();
  }
  delete(key: string) {
    this.objects.delete(key);
    return Promise.resolve();
  }
  keys(): string[] {
    return [...this.objects.keys()].sort();
  }
}

const ALICE: DonationUser = {
  id: 'aaaaaaaa-0000-4000-8000-000000000001',
  isAnonymous: false,
  isAdmin: false,
};
const BOB: DonationUser = {
  id: 'bbbbbbbb-0000-4000-8000-000000000002',
  isAnonymous: false,
  isAdmin: false,
};
const ADMIN: DonationUser = {
  id: 'cccccccc-0000-4000-8000-000000000003',
  isAnonymous: false,
  isAdmin: true,
};
const GUEST: DonationUser = {
  id: 'dddddddd-0000-4000-8000-000000000004',
  isAnonymous: true,
  isAdmin: false,
};
const USERS: Record<string, DonationUser> = { alice: ALICE, bob: BOB, admin: ADMIN, guest: GUEST };

const INGEST_TOKEN = 'i'.repeat(40);
const ALLOWED_ORIGIN = 'https://calab.miniscope.org';

function setup(envOverrides: Partial<DonationEnv> = {}, now?: () => number) {
  const db = new FakeDb();
  const store = new FakeStore();
  const env: DonationEnv = {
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
    // Just after the seeded rows' stamps, so no row is stale unless a test moves the clock.
    now: now ?? (() => Date.UTC(2026, 0, 1, 1)),
    userEmail: (id) => Promise.resolve(id === ALICE.id ? 'alice@example.org' : null),
  });
  return { db, store, handler };
}

type Env = ReturnType<typeof setup>;
type Handler = (req: Request) => Promise<Response>;

function request(
  body: unknown,
  opts: {
    as?: string;
    origin?: string | null;
    method?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers = new Headers(opts.headers ?? {});
  if (opts.as) headers.set('authorization', `Bearer ${opts.as}`);
  if (opts.origin) headers.set('origin', opts.origin);
  return new Request('https://edge.local/donation', {
    method: opts.method ?? 'POST',
    headers,
    body: opts.method === 'OPTIONS' || opts.method === 'GET' ? null : JSON.stringify(body),
  });
}

async function call(
  handler: Handler,
  body: unknown,
  opts: Parameters<typeof request>[1] = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await handler(request(body, opts));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

// ── stored donations ───────────────────────────────────────────────────────

const FILES: DonationFile[] = [
  { name: 'frames-0000.calaraw.gz', bytes: 20 },
  { name: 'frames-0001.calaraw.gz', bytes: 10 },
  { name: 'timestamps.csv', bytes: 14 },
];

/**
 * Put a donation row in `status` into the fake database, with its objects in
 * the prefix that status keeps them in (none once they are deleted). Rows are
 * stamped 2026-01-01T00:00:0n.
 */
function seed(env: Env, status: DonationStatus, owner: DonationUser = ALICE): string {
  const n = env.db.rows.size + 1;
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const stamp = new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  env.db.rows.set(id, {
    id,
    created_at: stamp,
    updated_at: stamp,
    user_id: owner.id,
    status,
    sharing: 'lab',
    declared_bytes: FILES.reduce((s, f) => s + f.bytes, 0),
    n_chunks: 2,
    files: structuredClone(FILES),
    in_benchmark: false,
    benchmark_note: null,
    review_note: null,
    indicator: 'GCaMP6f',
    species: 'mouse',
    brain_region: 'CA1',
    scope: 'UCLA v4',
    expression: 'AAV1-Syn-GCaMP6f',
    preparation: 'GRIN',
    behavior: 'open field',
    depth_um: 1200,
    led_power: '30%',
    fps: 20,
    width: 64,
    height: 48,
    n_frames: 30,
    bytes_per_pixel: 1,
    cala_version: '2.19.1',
    dataset_hash: 'abc123',
    license: 'lab-use-only',
    rights_attested: true,
    protocol_attested: true,
    contact_ok: true,
    credit_name: 'A. Donor',
    credit_lab: 'Some Lab',
    notes: null,
  });
  const prefix =
    status === 'approved'
      ? 'approved'
      : status === 'uploading' || status === 'uploaded'
        ? 'pending'
        : null;
  if (prefix) {
    for (const f of FILES)
      env.store.objects.set(`${prefix}/${id}/${f.name}`, new Uint8Array(f.bytes));
  }
  return id;
}

// ── HTTP surface ───────────────────────────────────────────────────────────

Deno.test('OPTIONS answers CORS for an allowed origin, incl. x-ingest-token', async () => {
  const { handler } = setup();
  const res = await handler(request(null, { method: 'OPTIONS', origin: ALLOWED_ORIGIN }));
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assertStringIncludes(res.headers.get('access-control-allow-headers') ?? '', 'x-ingest-token');
  await res.body?.cancel();
});

Deno.test('non-POST is 405, disallowed origin is 403 with no ACAO', async () => {
  const { handler } = setup();
  const get = await handler(request(null, { method: 'GET' }));
  assertEquals(get.status, 405);
  await get.body?.cancel();
  const evil = await handler(
    request({ action: 'withdraw' }, { origin: 'http://evil.example.com', as: 'alice' }),
  );
  assertEquals(evil.status, 403);
  assertEquals(evil.headers.get('access-control-allow-origin'), '');
  await evil.body?.cancel();
});

Deno.test(
  'supabaseResolveUser fails closed: only is_anonymous false is a real sign-in',
  async () => {
    const resolve = (user: Record<string, unknown> | null, error: unknown = null) =>
      supabaseResolveUser({
        auth: { getUser: () => Promise.resolve({ data: { user }, error }) },
      } as unknown as Parameters<typeof supabaseResolveUser>[0])('Bearer t');
    const id = 'aaaaaaaa-0000-4000-8000-000000000001';

    assertEquals((await resolve({ id, is_anonymous: false }))?.isAnonymous, false);
    assertEquals((await resolve({ id, is_anonymous: true }))?.isAnonymous, true);
    assertEquals((await resolve({ id }))?.isAnonymous, true);
    assertEquals((await resolve({ id, is_anonymous: null }))?.isAnonymous, true);
    assertEquals((await resolve({ id, is_anonymous: 'false' }))?.isAnonymous, true);

    assertEquals((await resolve({ id, is_anonymous: false }))?.isAdmin, false);
    assertEquals(
      (await resolve({ id, is_anonymous: false, app_metadata: { role: 'admin' } }))?.isAdmin,
      true,
    );
    assertEquals(
      (await resolve({ id, is_anonymous: false, user_metadata: { role: 'admin' } }))?.isAdmin,
      false,
    );

    assertEquals(await resolve(null), null);
    assertEquals(await resolve({ id, is_anonymous: false }, { message: 'bad jwt' }), null);
    const noBearer = supabaseResolveUser({} as Parameters<typeof supabaseResolveUser>[0]);
    assertEquals(await noBearer(null), null);
    assertEquals(await noBearer('Basic abc'), null);
  },
);

Deno.test('localhost is not an allowed origin unless DONATION_EXTRA_ORIGINS lists it', async () => {
  for (const origin of ['http://localhost:5173', 'http://127.0.0.1:5173']) {
    const refused = await setup().handler(request({ action: 'withdraw' }, { origin, as: 'alice' }));
    assertEquals(refused.status, 403);
    assertEquals(refused.headers.get('access-control-allow-origin'), '');
    await refused.body?.cancel();
    const listed = await setup({ extraOrigins: [origin] }).handler(
      request(null, { method: 'OPTIONS', origin }),
    );
    assertEquals(listed.headers.get('access-control-allow-origin'), origin);
    await listed.body?.cancel();
  }
});

Deno.test('DONATION_EXTRA_ORIGINS adds allowed origins', async () => {
  const { handler } = setup({ extraOrigins: ['https://preview.example.com'] });
  const res = await handler(
    request(null, { method: 'OPTIONS', origin: 'https://preview.example.com' }),
  );
  assertEquals(res.headers.get('access-control-allow-origin'), 'https://preview.example.com');
  await res.body?.cancel();
});

Deno.test('bad JSON, missing and unknown actions are 400', async () => {
  const { handler } = setup();
  const bad = await handler(
    new Request('https://edge.local/donation', { method: 'POST', body: '{not json' }),
  );
  assertEquals(bad.status, 400);
  await bad.body?.cancel();
  assertEquals((await call(handler, {}, { as: 'alice' })).status, 400);
  assertEquals((await call(handler, { action: 'nope' }, { as: 'alice' })).status, 400);
  assertEquals((await call(handler, { action: 'ingest_published' }, { as: 'alice' })).status, 400);
});

Deno.test('a body over the limit is 413', async () => {
  const { handler } = setup();
  const r = await call(
    handler,
    { action: 'withdraw', padding: 'x'.repeat(64 * 1024) },
    { as: 'alice' },
  );
  assertEquals(r.status, 413);
});

Deno.test('no session is 401, anonymous session is 403', async () => {
  const env = setup();
  const id = seed(env, 'uploaded');
  const body = { action: 'withdraw', donation_id: id };
  assertEquals((await call(env.handler, body)).status, 401);
  const guest = await call(env.handler, body, { as: 'guest' });
  assertEquals(guest.status, 403);
  assertStringIncludes(guest.json.error as string, 'email');
  assertEquals(env.db.rows.get(id)!.status, 'uploaded');
});

// ── uploads ────────────────────────────────────────────────────────────────

Deno.test('create, upload_url and finish are 410 for everyone and change nothing', async () => {
  const env = setup();
  const id = seed(env, 'uploading');
  const before = env.store.keys();
  const bodies = [
    { action: 'create', meta: { indicator: 'GCaMP6f' }, files: FILES },
    { action: 'upload_url', donation_id: id, name: FILES[0].name },
    { action: 'finish', donation_id: id },
  ];
  for (const body of bodies) {
    for (const as of ['alice', 'admin', 'guest', undefined]) {
      const r = await call(env.handler, body, { as });
      assertEquals(r.status, 410, `${body.action} as ${as}`);
      assertStringIncludes(r.json.error as string, 'Storage');
      assertEquals(Object.keys(r.json), ['error']);
    }
    const token = await call(env.handler, body, ingestAs(INGEST_TOKEN));
    assertEquals(token.status, 410);
  }
  assertEquals(env.db.rows.size, 1);
  assertEquals(env.db.rows.get(id)!.status, 'uploading');
  assertEquals(env.store.keys(), before);
  assertEquals(env.store.presigned, []);
});

Deno.test('a create with a full file list still gets the 410, not 413', async () => {
  const { handler } = setup();
  const files = Array.from({ length: 1000 }, (_, i) => ({
    name: `frames-${String(i).padStart(4, '0')}.calaraw.gz`,
    bytes: 100 * 1024 * 1024,
  }));
  const r = await call(handler, { action: 'create', meta: {}, files }, { as: 'alice' });
  assertEquals(r.status, 410);
});

// ── withdraw ───────────────────────────────────────────────────────────────

Deno.test(
  'withdraw deletes objects and marks withdrawn; owner only; not after ingest',
  async () => {
    const env = setup();
    const id = seed(env, 'uploaded');
    assertEquals(
      (await call(env.handler, { action: 'withdraw', donation_id: id }, { as: 'bob' })).status,
      404,
    );
    assertEquals(
      (await call(env.handler, { action: 'withdraw', donation_id: id }, { as: 'admin' })).status,
      404,
    );
    const r = await call(env.handler, { action: 'withdraw', donation_id: id }, { as: 'alice' });
    assertEquals(r.status, 200);
    assertEquals(env.db.rows.get(id)!.status, 'withdrawn');
    assertEquals(env.store.keys(), []);
    assertEquals(
      (await call(env.handler, { action: 'withdraw', donation_id: id }, { as: 'alice' })).status,
      409,
    );

    const other = seed(env, 'ingested');
    assertEquals(
      (await call(env.handler, { action: 'withdraw', donation_id: other }, { as: 'alice' })).status,
      409,
    );
    assertEquals(
      (await call(env.handler, { action: 'withdraw', donation_id: 'not-a-uuid' }, { as: 'alice' }))
        .status,
      400,
    );
  },
);

Deno.test('withdraw of an upload that never finished deletes its pending/ objects', async () => {
  const env = setup();
  const id = seed(env, 'uploading');
  assertEquals(
    (await call(env.handler, { action: 'withdraw', donation_id: id }, { as: 'alice' })).status,
    200,
  );
  assertEquals(env.store.keys(), []);
});

Deno.test('withdraw of an approved donation deletes approved/ objects', async () => {
  const env = setup();
  const id = seed(env, 'approved');
  assert(env.store.keys().every((k) => k.startsWith('approved/')));
  assertEquals(
    (await call(env.handler, { action: 'withdraw', donation_id: id }, { as: 'alice' })).status,
    200,
  );
  assertEquals(env.store.keys(), []);
});

// ── admin ──────────────────────────────────────────────────────────────────

Deno.test('preview_url and review are admin only', async () => {
  const env = setup();
  const id = seed(env, 'uploaded');
  for (const body of [
    { action: 'preview_url', donation_id: id },
    { action: 'review', donation_id: id, decision: 'approve', note: null },
  ]) {
    assertEquals((await call(env.handler, body, { as: 'alice' })).status, 403);
    assertEquals((await call(env.handler, body)).status, 401);
  }
  assertEquals(env.db.rows.get(id)!.status, 'uploaded');
});

Deno.test('preview_url presigns a GET in the current prefix, default first chunk', async () => {
  const env = setup();
  const uploading = seed(env, 'uploading');
  assertEquals(
    (await call(env.handler, { action: 'preview_url', donation_id: uploading }, { as: 'admin' }))
      .status,
    409,
  );

  const id = seed(env, 'uploaded');
  const r = await call(env.handler, { action: 'preview_url', donation_id: id }, { as: 'admin' });
  assertEquals(r.status, 200);
  assertEquals(r.json.headers, {});
  assertEquals(env.store.presigned.at(-1), `pending/${id}/frames-0000.calaraw.gz`);
  await call(
    env.handler,
    { action: 'preview_url', donation_id: id, name: 'timestamps.csv' },
    { as: 'admin' },
  );
  assertEquals(env.store.presigned.at(-1), `pending/${id}/timestamps.csv`);
  for (const name of ['meta.json', '../x', 42]) {
    const bad = await call(
      env.handler,
      { action: 'preview_url', donation_id: id, name },
      { as: 'admin' },
    );
    assertEquals(bad.status, typeof name === 'string' ? 404 : 400);
  }

  await call(
    env.handler,
    { action: 'review', donation_id: id, decision: 'approve', note: 'ok' },
    { as: 'admin' },
  );
  await call(env.handler, { action: 'preview_url', donation_id: id }, { as: 'admin' });
  assertEquals(env.store.presigned.at(-1), `approved/${id}/frames-0000.calaraw.gz`);
});

Deno.test('review approve moves objects to approved/ and stores the note', async () => {
  const env = setup();
  const uploading = seed(env, 'uploading');
  assertEquals(
    (
      await call(
        env.handler,
        { action: 'review', donation_id: uploading, decision: 'approve' },
        { as: 'admin' },
      )
    ).status,
    409,
  );
  env.db.rows.delete(uploading);
  env.store.objects.clear();

  const id = seed(env, 'uploaded');
  const marked = new Uint8Array([7, 7, 7]);
  env.store.objects.set(`pending/${id}/frames-0000.calaraw.gz`, marked);
  const r = await call(
    env.handler,
    { action: 'review', donation_id: id, decision: 'approve', note: 'nice' },
    { as: 'admin' },
  );
  assertEquals(r.status, 200);
  const row = env.db.rows.get(id)!;
  assertEquals(row.status, 'approved');
  assertEquals(row.review_note, 'nice');
  assertEquals(env.store.keys(), FILES.map((f) => `approved/${id}/${f.name}`).sort());
  assertEquals(env.store.objects.get(`approved/${id}/frames-0000.calaraw.gz`), marked);
});

Deno.test('review reject deletes objects; bad decision or note is 400', async () => {
  const env = setup();
  const id = seed(env, 'uploaded');
  assertEquals(
    (
      await call(
        env.handler,
        { action: 'review', donation_id: id, decision: 'maybe' },
        { as: 'admin' },
      )
    ).status,
    400,
  );
  assertEquals(
    (
      await call(
        env.handler,
        { action: 'review', donation_id: id, decision: 'reject', note: 'x'.repeat(501) },
        { as: 'admin' },
      )
    ).status,
    400,
  );
  const r = await call(
    env.handler,
    { action: 'review', donation_id: id, decision: 'reject', note: 'not imaging' },
    { as: 'admin' },
  );
  assertEquals(r.status, 200);
  assertEquals(env.db.rows.get(id)!.status, 'rejected');
  assertEquals(env.db.rows.get(id)!.review_note, 'not imaging');
  assertEquals(env.store.keys(), []);
});

// ── lab ingest ─────────────────────────────────────────────────────────────

const ingestAs = (token: string) => ({ headers: { 'x-ingest-token': token } });

Deno.test('ingest actions need the right token; a user session is not enough', async () => {
  const env = setup();
  seed(env, 'approved');
  assertEquals((await call(env.handler, { action: 'ingest_list' })).status, 401);
  assertEquals((await call(env.handler, { action: 'ingest_list' }, { as: 'admin' })).status, 401);
  assertEquals(
    (await call(env.handler, { action: 'ingest_list' }, ingestAs('i'.repeat(39) + 'x'))).status,
    401,
  );
  assertEquals((await call(env.handler, { action: 'ingest_list' }, ingestAs('short'))).status, 401);
  // The ingest token does not unlock donor/admin actions.
  assertEquals(
    (await call(env.handler, { action: 'preview_url', donation_id: 'x' }, ingestAs(INGEST_TOKEN)))
      .status,
    401,
  );
});

Deno.test('ingest is disabled when INGEST_TOKEN is unset or too short', async () => {
  for (const token of [undefined, 'too-short']) {
    const env = setup({
      ingestToken: readEnv((k) => (k === 'INGEST_TOKEN' ? token : undefined)).ingestToken,
    });
    const r = await call(env.handler, { action: 'ingest_list' }, ingestAs(token ?? ''));
    assertEquals(r.status, 503);
  }
});

Deno.test('ingest_list, ingest_download_url, ingest_done', async () => {
  const env = setup();
  const id = seed(env, 'approved');
  seed(env, 'uploading'); // not listed
  seed(env, 'uploaded'); // not listed

  const list = await call(env.handler, { action: 'ingest_list' }, ingestAs(INGEST_TOKEN));
  assertEquals(list.status, 200);
  const rows = list.json.donations as DonationRow[];
  assertEquals(
    rows.map((r) => r.id),
    [id],
  );
  assertEquals(rows[0].files.length, FILES.length);

  const dl = await call(
    env.handler,
    { action: 'ingest_download_url', donation_id: id, name: 'frames-0001.calaraw.gz' },
    ingestAs(INGEST_TOKEN),
  );
  assertEquals(dl.status, 200);
  assertEquals(env.store.presigned.at(-1), `approved/${id}/frames-0001.calaraw.gz`);
  assertEquals(
    (
      await call(
        env.handler,
        { action: 'ingest_download_url', donation_id: id, name: 'x.bin' },
        ingestAs(INGEST_TOKEN),
      )
    ).status,
    404,
  );

  const done = await call(
    env.handler,
    { action: 'ingest_done', donation_id: id },
    ingestAs(INGEST_TOKEN),
  );
  assertEquals(done.status, 200);
  assertEquals(env.db.rows.get(id)!.status, 'ingested');
  assert(env.store.keys().every((k) => !k.includes(id)));
  assertEquals(
    (await call(env.handler, { action: 'ingest_done', donation_id: id }, ingestAs(INGEST_TOKEN)))
      .status,
    409,
  );
});

Deno.test('ingest_list rows still carry sharing (always lab) for the lab server', async () => {
  const env = setup();
  seed(env, 'approved');
  const list = await call(env.handler, { action: 'ingest_list' }, ingestAs(INGEST_TOKEN));
  const row = (list.json.donations as DonationRow[])[0];
  assertEquals(row.sharing, 'lab');
  assertEquals(row.license, 'lab-use-only');
});

Deno.test('ingest_list adds the sharer email for the lab records', async () => {
  const env = setup();
  seed(env, 'approved');
  seed(env, 'approved', BOB);
  const list = await call(env.handler, { action: 'ingest_list' }, ingestAs(INGEST_TOKEN));
  const rows = list.json.donations as (DonationRow & { contact_email: string | null })[];
  assertEquals(
    rows.map((r) => r.contact_email),
    ['alice@example.org', null],
  );
});

Deno.test(
  'ingest_list withdraws uploads unfinished after 48 h, but not finished ones',
  async () => {
    let clock = Date.UTC(2026, 0, 1, 1);
    const env = setup({}, () => clock);
    const stale = seed(env, 'uploading');
    const finished = seed(env, 'uploaded', BOB);

    // One hour after the rows' stamps nothing is stale yet.
    await call(env.handler, { action: 'ingest_list' }, ingestAs(INGEST_TOKEN));
    assertEquals(env.db.rows.get(stale)!.status, 'uploading');

    clock = Date.UTC(2026, 0, 3, 1);
    const r = await call(env.handler, { action: 'ingest_list' }, ingestAs(INGEST_TOKEN));
    assertEquals(r.status, 200);
    const old = env.db.rows.get(stale)!;
    assertEquals(old.status, 'withdrawn');
    assertStringIncludes(old.review_note ?? '', '48 h');
    assert(env.store.keys().every((k) => !k.includes(stale)));
    assertEquals(env.db.rows.get(finished)!.status, 'uploaded');
    assertEquals(env.store.keys().length, FILES.length);
  },
);

// ── helpers ────────────────────────────────────────────────────────────────

Deno.test('timingSafeEqual', async () => {
  assertEquals(await timingSafeEqual('abc', 'abc'), true);
  assertEquals(await timingSafeEqual('abc', 'abd'), false);
  assertEquals(await timingSafeEqual('abc', 'abcd'), false);
});

Deno.test('readEnv parses the stale window and origins, ignoring junk', () => {
  const env = readEnv(
    (k) =>
      ({
        DONATION_STALE_HOURS: '12',
        DONATION_EXTRA_ORIGINS: ' https://a.example , ,https://b.example',
      })[k],
  );
  assertEquals(env.staleUploadHours, 12);
  assertEquals(env.extraOrigins, ['https://a.example', 'https://b.example']);
  assertEquals(env.ingestToken, null);
  assertEquals(
    readEnv((k) => (k === 'DONATION_STALE_HOURS' ? 'soon' : undefined)).staleUploadHours,
    48,
  );
});

// ── R2 client ──────────────────────────────────────────────────────────────

const R2 = {
  accountId: 'acct',
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'secret',
  bucket: 'donations',
};

Deno.test(
  'r2Store.presignGet: a SigV4 query signature for GET, signing only the host',
  async () => {
    const store = r2Store(R2, () => Promise.reject(new Error('presign must not fetch')));
    const get = await store.presignGet('approved/x/meta.json', 3600);
    const u = new URL(get.url);
    assertEquals(u.origin, 'https://acct.r2.cloudflarestorage.com');
    assertEquals(u.pathname, '/donations/approved/x/meta.json');
    assertMatch(u.searchParams.get('X-Amz-Signature') ?? '', /^[0-9a-f]{64}$/);
    assertEquals(u.searchParams.get('X-Amz-Expires'), '3600');
    assertEquals(u.searchParams.get('X-Amz-SignedHeaders'), 'host');
    assertStringIncludes(u.searchParams.get('X-Amz-Credential') ?? '', '/auto/s3/aws4_request');
    assertEquals(get.headers, {});
    assertEquals(get.expires_in, 3600);

    // The signature is bound to the key.
    const other = new URL((await store.presignGet('approved/x/other.json', 3600)).url);
    assert(other.searchParams.get('X-Amz-Signature') !== u.searchParams.get('X-Amz-Signature'));
  },
);

Deno.test('the object store can read, copy and delete, and nothing else', () => {
  const store = r2Store(R2, () => Promise.reject(new Error('unused')));
  assertEquals(Object.keys(store).sort(), ['copy', 'delete', 'presignGet']);
});

Deno.test('r2Store requests: copy, delete', async () => {
  const seen: Request[] = [];
  const fakeFetch = (input: RequestInfo | URL): Promise<Response> => {
    const req = input as Request;
    seen.push(req);
    if (req.method === 'PUT')
      return Promise.resolve(new Response('<CopyObjectResult/>', { status: 200 }));
    return Promise.resolve(new Response(null, { status: req.url.endsWith('/gone') ? 404 : 204 }));
  };
  const store = r2Store(R2, fakeFetch as typeof fetch);
  await store.copy('pending/x/a', 'approved/x/a');
  const copy = seen.at(-1)!;
  assertEquals(copy.method, 'PUT');
  assertEquals(copy.url, 'https://acct.r2.cloudflarestorage.com/donations/approved/x/a');
  assertEquals(copy.headers.get('x-amz-copy-source'), '/donations/pending/x/a');
  assertStringIncludes(copy.headers.get('authorization') ?? '', 'x-amz-copy-source');
  await store.delete('pending/x/a');
  assertEquals(seen.at(-1)!.method, 'DELETE');
  await store.delete('gone');
  assert(seen.every((r) => r.headers.has('authorization')));
});

Deno.test('r2Store.copy surfaces an <Error> body on 200', async () => {
  const store = r2Store(R2, (() =>
    Promise.resolve(
      new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 200 }),
    )) as typeof fetch);
  await assertRejects(() => store.copy('a', 'b'), Error, 'NoSuchKey');
});

Deno.test('r2AccountId takes the bare ID or the pasted S3 API URL', () => {
  const id = '0123456789abcdef0123456789abcdef';
  assertEquals(r2AccountId(id), id);
  assertEquals(r2AccountId(` ${id.toUpperCase()} `), id);
  assertEquals(r2AccountId(`https://${id}.r2.cloudflarestorage.com/calab-donations`), id);
  assertThrows(() => r2AccountId('not-an-id'));
  assertThrows(() => r2AccountId(`${id}0`));
});

Deno.test('readR2Config strips surrounding whitespace and requires every setting', () => {
  const id = '0123456789abcdef0123456789abcdef';
  const vars: Record<string, string> = {
    R2_ACCOUNT_ID: `${id}\n`,
    R2_ACCESS_KEY_ID: 'key-id\n\n',
    R2_SECRET_ACCESS_KEY: ' secret\r\n',
    R2_BUCKET: '\tbucket ',
  };
  assertEquals(
    readR2Config((k) => vars[k]),
    {
      accountId: id,
      accessKeyId: 'key-id',
      secretAccessKey: 'secret',
      bucket: 'bucket',
    },
  );
  assertThrows(
    () => readR2Config((k) => (k === 'R2_BUCKET' ? undefined : vars[k])),
    Error,
    'R2_BUCKET',
  );
  assertThrows(
    () => readR2Config((k) => (k === 'R2_ACCESS_KEY_ID' ? '\n' : vars[k])),
    Error,
    'R2_ACCESS_KEY_ID',
  );
});
