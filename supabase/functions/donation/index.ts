// Supabase Edge Function: donation
//
// Review, withdrawal and lab ingest of the recordings in `cala_donations`
// (migration 020). It takes no uploads: data is shared through the `share`
// function. The only writer of `cala_donations` (via the service role);
// browsers and the lab server only ever see presigned GET URLs.
//
// POST JSON {action, ...}. Actions (client: packages/community/src/donation-service.ts):
//
//   donor (real, non-anonymous sign-in)
//     withdraw     {donation_id}            -> objects deleted, status withdrawn
//   admin (app_metadata.role = 'admin')
//     preview_url  {donation_id, name?}     -> presigned GET
//     review       {donation_id, decision, note} -> approve (move to approved/) or reject
//   lab ingest (x-ingest-token header, no user JWT)
//     ingest_list                           -> {donations: approved rows + contact_email}
//     ingest_download_url {donation_id, name} -> presigned GET in approved/
//     ingest_done  {donation_id}            -> objects deleted, status ingested
//   answered 410: create, upload_url, finish
//
// Objects: pending/<id>/<name> until approved, then approved/<id>/<name>.
//
// The handler is built from injected deps (createHandler) so tests run it
// against in-memory fakes; the Deno.serve wiring at the bottom plugs in
// supabase-js and an aws4fetch R2 client.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.103.3';
import { AwsClient } from 'npm:aws4fetch@1.0.20';

// ---------------------------------------------------------------------------
// Types and constants
// ---------------------------------------------------------------------------

export type DonationStatus =
  'uploading' | 'uploaded' | 'approved' | 'rejected' | 'ingested' | 'withdrawn';

export interface DonationFile {
  name: string;
  bytes: number;
}

/** The donor-declared columns of `cala_donations`. */
export interface DonationMeta {
  indicator: string;
  species: string;
  brain_region: string;
  scope: string;
  expression: string | null;
  preparation: string | null;
  behavior: string | null;
  depth_um: number | null;
  led_power: string | null;
  fps: number;
  width: number;
  height: number;
  n_frames: number;
  bytes_per_pixel: 1 | 2;
  cala_version: string;
  dataset_hash: string | null;
  license: 'cc-by-4.0' | 'lab-use-only';
  rights_attested: true;
  protocol_attested: true;
  contact_ok: boolean;
  credit_name: string | null;
  credit_lab: string | null;
  notes: string | null;
}

export interface DonationRow extends DonationMeta {
  id: string;
  created_at: string;
  updated_at: string;
  user_id: string;
  status: DonationStatus;
  /** Column from migration 021: 'lab' on every row. */
  sharing: 'lab';
  declared_bytes: number;
  n_chunks: number;
  files: DonationFile[];
  in_benchmark: boolean;
  benchmark_note: string | null;
  review_note: string | null;
}

export interface DonationPatch {
  status: DonationStatus;
  review_note?: string | null;
}

export interface PresignedRequest {
  url: string;
  headers: Record<string, string>;
  expires_in: number;
}

/** Statuses whose objects are still in the bucket. */
export const OPEN_STATUSES: DonationStatus[] = ['uploading', 'uploaded', 'approved'];

export const DONATION_STALE_HOURS = 48;
/** Stale uploads withdrawn per call (bounds the work of one request). */
const STALE_PER_CALL = 20;

export const DEFAULT_PREVIEW_NAME = 'frames-0000.calaraw.gz';

export const PRESIGN_EXPIRES_S = 3600;
/**
 * Largest request body accepted. Every action is an id and a short note; the
 * margin lets a `create` with its file list reach the 410 answer.
 */
const MAX_BODY_BYTES = 64 * 1024;
/** Parallel object-store requests in review / delete. */
const STORE_CONCURRENCY = 16;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

export interface DonationUser {
  id: string;
  isAnonymous: boolean;
  isAdmin: boolean;
}

export interface DonationDb {
  get(id: string): Promise<DonationRow | null>;
  /**
   * Update a row only while its status is one of `from`. Returns false when
   * no row matched (status changed concurrently, or no such row).
   */
  transition(id: string, from: DonationStatus[], patch: DonationPatch): Promise<boolean>;
  listByStatus(status: DonationStatus): Promise<DonationRow[]>;
}

/** The bucket, read and delete only: nothing here can sign an upload. */
export interface ObjectStore {
  /** A presigned GET for `key`, valid for `expiresIn` seconds. */
  presignGet(key: string, expiresIn: number): Promise<PresignedRequest>;
  copy(srcKey: string, dstKey: string): Promise<void>;
  /** Idempotent: deleting a missing object is not an error. */
  delete(key: string): Promise<void>;
}

export interface DonationEnv {
  extraOrigins: string[];
  ingestToken: string | null;
  /** An upload still `uploading` after this many hours is withdrawn (its files deleted). */
  staleUploadHours: number;
}

export interface DonationDeps {
  db: DonationDb;
  store: ObjectStore;
  env: DonationEnv;
  resolveUser(authHeader: string | null): Promise<DonationUser | null>;
  /** Current time, ms since the epoch (tests pin it). Default `Date.now`. */
  now?: () => number;
  /** The sign-in email of a user, for the lab's own records at ingest (absent or unknown: null). */
  userEmail?: (userId: string) => Promise<string | null>;
}

function positiveIntEnv(v: string | undefined, fallback: number): number {
  if (v === undefined || v.trim() === '') return fallback;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/** Read the config from environment variables (see supabase/README.md). */
export function readEnv(get: (k: string) => string | undefined): DonationEnv {
  const token = get('INGEST_TOKEN')?.trim() ?? '';
  return {
    extraOrigins: (get('DONATION_EXTRA_ORIGINS') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
    // A short token is as good as none: ingest stays disabled.
    ingestToken: token.length >= 32 ? token : null,
    staleUploadHours: positiveIntEnv(get('DONATION_STALE_HOURS'), DONATION_STALE_HOURS),
  };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

/**
 * Origins allowed to call this function: the deployed sites only. Other
 * origins (a preview deploy, or localhost for a function served locally)
 * come from `DONATION_EXTRA_ORIGINS`.
 */
const DEFAULT_ALLOWED_ORIGINS = ['https://miniscope.github.io', 'https://calab.miniscope.org'];

export function allowedOrigins(env: DonationEnv): Set<string> {
  return new Set([...DEFAULT_ALLOWED_ORIGINS, ...env.extraOrigins]);
}

export function corsHeaders(origin: string | null, env: DonationEnv): Record<string, string> {
  const allow = origin && allowedOrigins(env).has(origin) ? origin : '';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers':
      'authorization, x-client-info, apikey, content-type, x-ingest-token',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

/** An error the handler turns into `{error}` with this HTTP status. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

type Body = Record<string, unknown>;

const isObject = (v: unknown): v is Body =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

/** Run `fn` over `items` with at most `limit` in flight; rejects on the first error. */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (x: T, i: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Constant-time string equality (compares SHA-256 digests, so length leaks nothing). */
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const x = new Uint8Array(da);
  const y = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export const pendingKey = (id: string, name: string): string => `pending/${id}/${name}`;
export const approvedKey = (id: string, name: string): string => `approved/${id}/${name}`;

function donationId(body: Body): string {
  const id = body.donation_id;
  if (typeof id !== 'string' || !UUID.test(id)) fail(400, 'donation_id must be a UUID');
  return (id as string).toLowerCase();
}

function declaredFile(row: DonationRow, name: unknown): DonationFile {
  if (typeof name !== 'string') fail(400, 'name must be text');
  const file = row.files.find((f) => f.name === name);
  if (!file) fail(404, `${name} is not a declared file of this shared recording`);
  return file!;
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

const DONOR_ACTIONS = new Set(['withdraw']);
/** The upload actions deployed clients may still send: answered 410. Uploads go through `share`. */
const RETIRED_ACTIONS = new Set(['create', 'upload_url', 'finish']);
const ADMIN_ACTIONS = new Set(['preview_url', 'review']);
const INGEST_ACTIONS = new Set(['ingest_list', 'ingest_download_url', 'ingest_done']);

export function createHandler(deps: DonationDeps): (req: Request) => Promise<Response> {
  const { db, store, env } = deps;
  const now = deps.now ?? Date.now;

  const deleteObjects = (keys: string[]) =>
    mapLimit(keys, STORE_CONCURRENCY, (k) => store.delete(k));
  const keysOf = (row: DonationRow, key: (id: string, name: string) => string) =>
    row.files.map((f) => key(row.id, f.name));

  async function loadOwned(body: Body, user: DonationUser): Promise<DonationRow> {
    const row = await db.get(donationId(body));
    // Someone else's donation looks exactly like a missing one.
    if (!row || row.user_id !== user.id) return fail(404, 'shared recording not found');
    return row;
  }

  async function load(body: Body): Promise<DonationRow> {
    const row = await db.get(donationId(body));
    if (!row) return fail(404, 'shared recording not found');
    return row;
  }

  function requireStatus(row: DonationRow, allowed: DonationStatus[]): void {
    if (!allowed.includes(row.status)) {
      fail(409, `shared recording is ${row.status}; this needs ${allowed.join(' or ')}`);
    }
  }

  async function transitionOrConflict(
    row: DonationRow,
    from: DonationStatus[],
    patch: DonationPatch,
  ): Promise<void> {
    if (!(await db.transition(row.id, from, patch))) {
      fail(409, 'shared recording status changed meanwhile; reload and try again');
    }
  }

  /**
   * Withdraw uploads that never finished and delete their objects. Runs on
   * each `ingest_list` (the lab's hourly cron); a few rows per call.
   */
  async function expireStaleUploads(): Promise<void> {
    const before = new Date(now() - env.staleUploadHours * 3_600_000).toISOString();
    const stale = (await db.listByStatus('uploading'))
      .filter((r) => r.created_at < before)
      .slice(0, STALE_PER_CALL);
    for (const row of stale) {
      const note = `upload not finished within ${env.staleUploadHours} h`;
      if (await db.transition(row.id, ['uploading'], { status: 'withdrawn', review_note: note })) {
        await deleteObjects(keysOf(row, pendingKey));
      }
    }
  }

  // ── donor ────────────────────────────────────────────────────────────────

  async function withdraw(body: Body, user: DonationUser): Promise<Body> {
    const row = await loadOwned(body, user);
    requireStatus(row, OPEN_STATUSES);
    // Status first, so no presign / review / ingest acts on it meanwhile.
    await transitionOrConflict(row, OPEN_STATUSES, { status: 'withdrawn' });
    await deleteObjects([...keysOf(row, pendingKey), ...keysOf(row, approvedKey)]);
    return { status: 'withdrawn' };
  }

  // ── admin ────────────────────────────────────────────────────────────────

  async function previewUrl(body: Body): Promise<Body> {
    const row = await load(body);
    requireStatus(row, ['uploaded', 'approved']);
    const file = declaredFile(row, body.name ?? DEFAULT_PREVIEW_NAME);
    const key = row.status === 'approved' ? approvedKey : pendingKey;
    return {
      ...(await store.presignGet(key(row.id, file.name), PRESIGN_EXPIRES_S)),
    };
  }

  async function review(body: Body): Promise<Body> {
    const row = await load(body);
    const decision = body.decision;
    if (decision !== 'approve' && decision !== 'reject') {
      fail(400, "decision must be 'approve' or 'reject'");
    }
    const note =
      body.note === undefined || body.note === null || body.note === '' ? null : body.note;
    if (note !== null && (typeof note !== 'string' || note.length > 500)) {
      fail(400, 'note must be text of at most 500 characters');
    }
    requireStatus(row, ['uploaded']);

    if (decision === 'reject') {
      await transitionOrConflict(row, ['uploaded'], {
        status: 'rejected',
        review_note: note as string | null,
      });
      await deleteObjects(keysOf(row, pendingKey));
      return { status: 'rejected' };
    }

    // Copy first (status still uploaded); only then flip the status, so a
    // failed copy leaves a reviewable donation. If the donor withdrew in the
    // meantime, the copies are removed again.
    await mapLimit(row.files, STORE_CONCURRENCY, (f) =>
      store.copy(pendingKey(row.id, f.name), approvedKey(row.id, f.name)),
    );
    if (
      !(await db.transition(row.id, ['uploaded'], {
        status: 'approved',
        review_note: note as string | null,
      }))
    ) {
      await deleteObjects(keysOf(row, approvedKey));
      fail(409, 'shared recording status changed meanwhile; reload and try again');
    }
    await deleteObjects(keysOf(row, pendingKey));
    return { status: 'approved' };
  }

  // ── lab ingest ───────────────────────────────────────────────────────────

  async function contactEmail(userId: string): Promise<string | null> {
    if (!deps.userEmail) return null;
    try {
      return await deps.userEmail(userId);
    } catch (e) {
      console.error('email lookup failed', e);
      return null;
    }
  }

  async function ingest(action: string, body: Body): Promise<Body> {
    if (action === 'ingest_list') {
      await expireStaleUploads();
      const rows = await db.listByStatus('approved');
      // The lab keeps the sharer's email with the recording, to reach them later.
      const donations = await Promise.all(
        rows.map(async (row) => ({ ...row, contact_email: await contactEmail(row.user_id) })),
      );
      return { donations };
    }
    const row = await load(body);
    requireStatus(row, ['approved']);
    if (action === 'ingest_download_url') {
      const file = declaredFile(row, body.name);
      return {
        ...(await store.presignGet(approvedKey(row.id, file.name), PRESIGN_EXPIRES_S)),
      };
    }
    // ingest_done: delete first so a failed delete can simply be retried.
    await deleteObjects(keysOf(row, approvedKey));
    await transitionOrConflict(row, ['approved'], { status: 'ingested' });
    return { status: 'ingested' };
  }

  // ── dispatch ─────────────────────────────────────────────────────────────

  async function dispatch(req: Request): Promise<Body> {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) fail(413, 'request body too large');
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      fail(400, 'body must be JSON');
    }
    if (!isObject(body)) return fail(400, 'body must be a JSON object');
    const action = body.action;
    if (typeof action !== 'string') return fail(400, 'action is required');

    if (INGEST_ACTIONS.has(action)) {
      const token = req.headers.get('x-ingest-token');
      if (!env.ingestToken) fail(503, 'ingest is not configured');
      if (!token || !(await timingSafeEqual(token, env.ingestToken!))) {
        fail(401, 'invalid ingest token');
      }
      return await ingest(action, body);
    }
    if (RETIRED_ACTIONS.has(action)) {
      fail(410, 'sharing a recording this way has ended; reload CaLab and use the Storage page');
    }
    if (!DONOR_ACTIONS.has(action) && !ADMIN_ACTIONS.has(action)) {
      fail(400, `unknown action ${JSON.stringify(action)}`);
    }

    const user = await deps.resolveUser(req.headers.get('authorization'));
    if (!user) fail(401, 'sign in to manage a shared recording');
    if (user!.isAnonymous) fail(403, 'sign in with your email to manage a shared recording');

    if (ADMIN_ACTIONS.has(action)) {
      if (!user!.isAdmin) fail(403, 'admin only');
      return action === 'review' ? await review(body) : await previewUrl(body);
    }
    return await withdraw(body, user!);
  }

  return async function handle(req: Request): Promise<Response> {
    const origin = req.headers.get('origin');
    const json = (payload: Body, status: number) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { ...corsHeaders(origin, env), 'Content-Type': 'application/json' },
      });

    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(origin, env) });
    if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
    if (origin && !allowedOrigins(env).has(origin))
      return json({ error: 'origin not allowed' }, 403);

    try {
      return json(await dispatch(req), 200);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error('donation:', err);
      return json({ error: 'internal error' }, 500);
    }
  };
}

// ---------------------------------------------------------------------------
// Production deps: Supabase (service role) and Cloudflare R2 (S3 API)
// ---------------------------------------------------------------------------

export function supabaseDb(client: SupabaseClient): DonationDb {
  const table = () => client.from('cala_donations');
  const check = <T>(r: { data: T; error: { message: string } | null }): T => {
    if (r.error) throw new Error(r.error.message);
    return r.data;
  };
  return {
    async get(id) {
      return check(await table().select('*').eq('id', id).maybeSingle()) as DonationRow | null;
    },
    async transition(id, from, patch) {
      const rows = check(await table().update(patch).eq('id', id).in('status', from).select('id'));
      return (rows?.length ?? 0) > 0;
    },
    async listByStatus(status) {
      return check(
        await table().select('*').eq('status', status).order('created_at', { ascending: true }),
      ) as DonationRow[];
    },
  };
}

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

/**
 * The 32-hex Cloudflare account ID out of whatever was pasted: the bare ID,
 * or the bucket's S3 API URL (`https://<id>.r2.cloudflarestorage.com/...`).
 */
export function r2AccountId(raw: string): string {
  const m = raw.trim().match(/(?:^|\/\/)([0-9a-f]{32})(?:$|\.r2\.cloudflarestorage\.com)/i);
  if (!m) throw new Error('R2_ACCOUNT_ID must be the 32-character Cloudflare account ID');
  return m[1].toLowerCase();
}

/**
 * The R2 settings from the environment, each without surrounding whitespace:
 * a secret pasted with a trailing line break is not a valid header value, so
 * signing a request with it throws. Throws when a setting is missing or blank.
 */
export function readR2Config(get: (k: string) => string | undefined): R2Config {
  const need = (name: string): string => {
    const v = get(name)?.trim();
    if (!v) throw new Error(`missing env ${name}`);
    return v;
  };
  return {
    accountId: r2AccountId(need('R2_ACCOUNT_ID')),
    accessKeyId: need('R2_ACCESS_KEY_ID'),
    secretAccessKey: need('R2_SECRET_ACCESS_KEY'),
    bucket: need('R2_BUCKET'),
  };
}

/** Cloudflare R2 through its S3 API, signed with aws4fetch (SigV4). */
export function r2Store(cfg: R2Config, fetchFn: typeof fetch = fetch): ObjectStore {
  const aws = new AwsClient({
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    service: 's3',
    region: 'auto',
  });
  const base = `https://${cfg.accountId}.r2.cloudflarestorage.com/${cfg.bucket}`;
  const url = (key: string) => `${base}/${key}`;
  const send = async (u: string, init: RequestInit): Promise<Response> =>
    await fetchFn(await aws.sign(u, init));
  const expectOk = async (res: Response, what: string) => {
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`R2 ${what} failed (${res.status})`);
    }
  };

  return {
    async presignGet(key, expiresIn) {
      const u = new URL(url(key));
      u.searchParams.set('X-Amz-Expires', String(expiresIn));
      // signQuery: the credentials go in the URL, so the request needs no headers.
      const signed = await aws.sign(u.toString(), { method: 'GET', aws: { signQuery: true } });
      return { url: signed.url, headers: {}, expires_in: expiresIn };
    },
    async copy(srcKey, dstKey) {
      const res = await send(url(dstKey), {
        method: 'PUT',
        headers: { 'x-amz-copy-source': `/${cfg.bucket}/${srcKey}` },
      });
      await expectOk(res, `copy ${srcKey}`);
      // CopyObject can answer 200 with an <Error> body.
      const text = await res.text();
      if (text.includes('<Error>'))
        throw new Error(`R2 copy ${srcKey} failed: ${text.slice(0, 200)}`);
    },
    async delete(key) {
      const res = await send(url(key), { method: 'DELETE' });
      if (res.status === 404) {
        await res.body?.cancel();
        return;
      }
      await expectOk(res, `DELETE ${key}`);
      await res.body?.cancel();
    },
  };
}

/** A user's sign-in email via the Auth admin API (service role). */
export function supabaseUserEmail(client: SupabaseClient) {
  return async (userId: string): Promise<string | null> => {
    const { data, error } = await client.auth.admin.getUserById(userId);
    if (error) throw error;
    return data.user?.email ?? null;
  };
}

/** Verify the bearer token with Supabase Auth (never trust the JWT body alone). */
export function supabaseResolveUser(client: SupabaseClient) {
  return async (authHeader: string | null): Promise<DonationUser | null> => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    try {
      const { data, error } = await client.auth.getUser(authHeader.slice('Bearer '.length));
      if (error || !data.user) return null;
      return {
        id: data.user.id,
        // Fail closed: only an explicit `false` counts as a real sign-in.
        isAnonymous: data.user.is_anonymous !== false,
        isAdmin: data.user.app_metadata?.role === 'admin',
      };
    } catch {
      return null;
    }
  };
}

function requireEnv(name: string): string {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

if (import.meta.main) {
  const supabase = createClient(
    requireEnv('SUPABASE_URL'),
    requireEnv('SUPABASE_SERVICE_ROLE_KEY'),
    {
      auth: { persistSession: false, autoRefreshToken: false },
    },
  );
  const handler = createHandler({
    db: supabaseDb(supabase),
    store: r2Store(readR2Config((k) => Deno.env.get(k))),
    env: readEnv((k) => Deno.env.get(k)),
    resolveUser: supabaseResolveUser(supabase),
    userEmail: supabaseUserEmail(supabase),
  });
  Deno.serve(handler);
}
