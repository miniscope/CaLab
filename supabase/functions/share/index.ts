// Supabase Edge Function: share
//
// Backend for CaLab shares (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md,
// contract in docs/superpowers/plans/2026-12-08-calab-shares.md). The only
// writer of `labs`, `lab_members` and `shares` (migration 022, via the service
// role) and the only holder of the R2 keys: browsers and solaris only ever see
// presigned URLs. Files are generic: nothing is decoded on the server.
//
// POST JSON {action, ...}. Actions (client: packages/community/src/share-*.ts):
//
//   user (real, non-anonymous sign-in)
//     limits                                   -> usage and limits of the caller and the bucket
//     lab_create        {name, pi?, institution?}     -> {lab_id}
//     lab_add_member    {lab_id, email, role?}        -> {user_id}   (lab manager / admin)
//     lab_remove_member {lab_id, user_id}             -> {}          (lab manager / admin)
//     create            {lab_id?, app, kinds, title, ..., files} -> {share_id}
//     upload_start      {share_id, name}              -> single PUT or multipart (resume)
//     upload_parts      {share_id, name, upload_id, parts}       -> presigned part PUTs
//     upload_complete   {share_id, name, upload_id, parts}       -> {}
//     finish            {share_id}                    -> sizes checked, status uploaded
//     download_url      {share_id, name}              -> presigned GET
//     delete            {share_id}                    -> multiparts aborted, objects deleted
//   admin (app_metadata.role = 'admin')
//     review            {share_id, decision, note?}   -> approved / rejected (files deleted)
//     set_lab_limit     {lab_id, limit_bytes | null}  -> {}
//   solaris backup (x-ingest-token header, no user JWT)
//     ingest_list                                     -> approved shares, deleted shares
//     ingest_download_url {share_id, name}            -> presigned GET (approved only)
//     ingest_done       {share_id}                    -> approved -> backed_up
//     ingest_removed    {share_id}                    -> backup_removed
//
// Objects: shares/<share_id>/<file name>; the status lives in the row.
//
// Multipart uploads: `shares.uploads` maps a file name to its unfinished
// upload id. upload_start claims it atomically (share_upload_claim), resumes
// from ListParts, upload_complete releases it. delete and the stale sweep
// abort every recorded id plus whatever ListMultipartUploads still finds
// under the share's prefix.
//
// The handler is built from injected deps (createHandler) so tests run it
// against in-memory fakes; the Deno.serve wiring at the bottom plugs in
// supabase-js and an aws4fetch R2 client.

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.103.3';
import { AwsClient } from 'npm:aws4fetch@1.0.20';

// ---------------------------------------------------------------------------
// Types and constants
// ---------------------------------------------------------------------------

export type ShareStatus =
  'uploading' | 'uploaded' | 'approved' | 'rejected' | 'backed_up' | 'deleted';
export type ShareApp = 'cala' | 'cabana' | 'cadecon' | 'catune' | 'general';
export type ShareKind = 'raw-imaging' | 'behavior' | 'traces' | 'results' | 'other';
export type LabRole = 'member' | 'manager';

export interface ShareFile {
  name: string;
  bytes: number;
  sha256: string;
  kind: ShareKind;
}

/** The columns `create` writes. */
export interface NewShare {
  user_id: string;
  /** The uploader's sign-in email at create time (null if unknown). */
  uploader_email: string | null;
  lab_id: string | null;
  app: ShareApp;
  kinds: ShareKind[];
  title: string;
  notes: string | null;
  meta: Record<string, unknown>;
  files: ShareFile[];
  declared_bytes: number;
  benchmark_ok: boolean;
  rights_attested: true;
  protocol_attested: true;
  /** Required on create; null only on rows made before credit was required. */
  credit_name: string | null;
  credit_lab: string | null;
  contact_ok: boolean;
  status: ShareStatus;
}

export interface ShareRow extends NewShare {
  id: string;
  review_note: string | null;
  backup_removed: boolean;
  /** Unfinished multipart uploads: file name -> upload id. */
  uploads: Record<string, string>;
  created_at: string;
  updated_at: string;
  uploaded_at: string | null;
  reviewed_at: string | null;
  backed_up_at: string | null;
  deleted_at: string | null;
}

export interface SharePatch {
  status?: ShareStatus;
  review_note?: string | null;
  backup_removed?: boolean;
  uploaded_at?: string;
  reviewed_at?: string;
  backed_up_at?: string;
  deleted_at?: string;
}

export interface LabRow {
  id: string;
  name: string;
  pi: string | null;
  institution: string | null;
  limit_bytes: number | null;
  created_by: string | null;
  created_at: string;
}

export interface NewLab {
  name: string;
  pi: string | null;
  institution: string | null;
}

/** Send exactly as given: method, URL and headers. */
export interface PresignedRequest {
  url: string;
  method: 'GET' | 'PUT';
  headers: Record<string, string>;
  expires_in: number;
}

export interface StoredPart {
  part: number;
  etag: string;
  size: number;
}

export interface CompletedPart {
  part: number;
  etag: string;
}

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;
const TiB = 1024 * GiB;

export const SHARE_MAX_BYTES = 500 * GiB;
export const SHARE_LAB_LIMIT_BYTES = 500 * GiB;
export const SHARE_MAX_OPEN_PER_USER = 3;
export const SHARE_GLOBAL_CAP_BYTES = 3 * TiB;
export const SHARE_STALE_HOURS = 48;

/** Files up to this size are one presigned PUT; larger ones use multipart. */
export const SINGLE_PUT_MAX_BYTES = 100 * MiB;
/** Fixed multipart part size (the last part is smaller). */
export const PART_SIZE = 64 * MiB;
/** S3 allows at most 10000 parts per upload. */
export const MAX_PARTS = 10000;
export const MAX_FILE_BYTES = PART_SIZE * MAX_PARTS;
export const MAX_PARTS_PER_CALL = 100;
export const MAX_FILES = 10000;
export const MAX_META_BYTES = 16 * KiB;
export const PRESIGN_EXPIRES_S = 3600;

/**
 * Pseudo upload id for a file whose object is already fully stored: upload_start
 * answers it with every part done, upload_complete accepts it as a no-op.
 */
export const STORED_UPLOAD_ID = 'stored';

/** Statuses counted against the open-shares limit per user. */
export const OPEN_STATUSES: ShareStatus[] = ['uploading', 'uploaded'];
/** Statuses whose files can be downloaded by users. */
export const DOWNLOADABLE_STATUSES: ShareStatus[] = ['uploaded', 'approved', 'backed_up'];

/** Largest request body accepted (a 10000-file list is ~3 MB at most). */
const MAX_BODY_BYTES = 4 * MiB;
/** Parallel object-store requests in finish / delete. */
const STORE_CONCURRENCY = 16;
/** Stale uploads deleted per call (bounds the work of one request). */
const STALE_PER_CALL = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
/** 1..200 of [A-Za-z0-9._ -], no leading dot. */
export const FILE_NAME = /^(?!\.)[A-Za-z0-9._ -]{1,200}$/;
const EMAIL = /^[^\s@]+@[^\s@]+$/;
/** ETags and upload ids: printable ASCII. */
const TOKEN = /^[\x21-\x7e]+$/;

export const APPS: ShareApp[] = ['cala', 'cabana', 'cadecon', 'catune', 'general'];
export const KINDS: ShareKind[] = ['raw-imaging', 'behavior', 'traces', 'results', 'other'];

const DATA_EXTENSIONS = ['.npz', '.npy', '.h5', '.nwb', '.csv', '.json', '.zip'];

/** Accepted file extensions per kind (lower case). */
export const KIND_EXTENSIONS: Record<ShareKind, string[]> = {
  'raw-imaging': ['.avi', '.tif', '.tiff', '.mkv', '.calaraw.gz'],
  behavior: ['.csv', '.h5', '.tsv', '.boris', '.mp4', '.avi'],
  traces: DATA_EXTENSIONS,
  results: DATA_EXTENSIONS,
  other: ['.txt', '.md', '.pdf', '.yaml'],
};

/**
 * Whole file names accepted per kind besides the extensions (lower case):
 * the Miniscope DAQ's timeStamps.csv / metaData.json, and cala's in-app
 * share files timestamps.csv / meta.json.
 */
export const KIND_NAMES: Partial<Record<ShareKind, string[]>> = {
  'raw-imaging': ['timestamps.csv', 'metadata.json', 'meta.json'],
};

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

export interface ShareUser {
  id: string;
  email: string | null;
  isAnonymous: boolean;
  isAdmin: boolean;
}

export interface ShareDb {
  insertShare(row: NewShare): Promise<string>;
  getShare(id: string): Promise<ShareRow | null>;
  /**
   * Update a share only while its status is one of `from`. Returns false
   * when no row matched (status changed concurrently, or no such row).
   */
  transition(id: string, from: ShareStatus[], patch: SharePatch): Promise<boolean>;
  /** Bump updated_at of an uploading share (upload activity; the stale sweep keys on it). */
  touch(id: string): Promise<void>;
  /**
   * Record `uploadId` for the file unless one is recorded already, only while
   * uploading. Returns the id now on record, or null when not uploading.
   */
  claimUpload(id: string, name: string, uploadId: string): Promise<string | null>;
  /** Forget the file's upload id if it is still `uploadId`. */
  releaseUpload(id: string, name: string, uploadId: string): Promise<boolean>;
  /** Shares of the user in OPEN_STATUSES. */
  countOpenByUser(userId: string): Promise<number>;
  /** declared_bytes of a lab's shares not rejected or deleted. */
  labUsage(labId: string): Promise<number>;
  /** declared_bytes of a user's personal shares (no lab) not rejected or deleted. */
  personalUsage(userId: string): Promise<number>;
  /** declared_bytes of every share not rejected or deleted. */
  totalUsage(): Promise<number>;
  /** `uploading` shares last updated before `before` (of one user, or all), oldest first. */
  listStale(before: string, userId: string | null, limit: number): Promise<ShareRow[]>;
  listByStatus(status: ShareStatus): Promise<ShareRow[]>;
  /** `deleted` shares whose solaris copy is not confirmed removed. */
  listDeletedPendingRemoval(): Promise<ShareRow[]>;

  getLab(id: string): Promise<LabRow | null>;
  labNames(ids: string[]): Promise<Map<string, string>>;
  /** Create a lab with `userId` as its manager (one transaction). */
  createLab(lab: NewLab, userId: string, email: string | null): Promise<string>;
  /** The labs a user belongs to, with their role. */
  userLabs(userId: string): Promise<{ lab: LabRow; role: LabRole }[]>;
  memberRole(labId: string, userId: string): Promise<LabRole | null>;
  /** Insert a member or change their role. */
  upsertMember(labId: string, userId: string, email: string, role: LabRole): Promise<void>;
  /** Remove a member unless they are the last manager (atomic). */
  removeMember(labId: string, userId: string): Promise<'ok' | 'not_member' | 'last_manager'>;
  /** A signed-in (non-anonymous) user's id by sign-in email. */
  userIdByEmail(email: string): Promise<string | null>;
  /** Returns false when there is no such lab. */
  setLabLimit(labId: string, limitBytes: number | null): Promise<boolean>;
}

export interface ObjectStore {
  presign(
    method: 'GET' | 'PUT',
    key: string,
    opts: { expiresIn: number; contentLength?: number; query?: Record<string, string> },
  ): Promise<PresignedRequest>;
  /** Size in bytes, or null when the object does not exist. */
  head(key: string): Promise<number | null>;
  /** Idempotent: deleting a missing object is not an error. */
  delete(key: string): Promise<void>;
  createMultipart(key: string): Promise<string>;
  /** Parts stored so far, or null when the upload does not exist (any more). */
  listParts(key: string, uploadId: string): Promise<StoredPart[] | null>;
  /** Throws S3Error (e.g. NoSuchUpload, InvalidPart) when S3 refuses. */
  completeMultipart(key: string, uploadId: string, parts: CompletedPart[]): Promise<void>;
  /** Idempotent: aborting a missing upload is not an error. */
  abortMultipart(key: string, uploadId: string): Promise<void>;
  listMultipartUploads(prefix: string): Promise<{ key: string; uploadId: string }[]>;
}

export interface ShareEnv {
  extraOrigins: string[];
  ingestToken: string | null;
  maxBytes: number;
  labLimitBytes: number;
  maxOpenPerUser: number;
  globalCapBytes: number;
  /** An upload still `uploading` this many hours after its last activity is deleted. */
  staleUploadHours: number;
}

export interface ShareDeps {
  db: ShareDb;
  store: ObjectStore;
  env: ShareEnv;
  resolveUser(authHeader: string | null): Promise<ShareUser | null>;
  /** Current time, ms since the epoch (tests pin it). Default `Date.now`. */
  now?: () => number;
  /** Tell the CaLab team a share is ready for review (absent: no notification). */
  notify?: (row: ShareRow, lab: LabRow | null) => Promise<void>;
}

function positiveIntEnv(v: string | undefined, fallback: number): number {
  if (v === undefined || v.trim() === '') return fallback;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/** Read the config from environment variables (see supabase/README.md). */
export function readEnv(get: (k: string) => string | undefined): ShareEnv {
  const token = get('INGEST_TOKEN')?.trim() ?? '';
  return {
    extraOrigins: (get('SHARE_EXTRA_ORIGINS') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
    // A short token is as good as none: ingest stays disabled.
    ingestToken: token.length >= 32 ? token : null,
    maxBytes: positiveIntEnv(get('SHARE_MAX_BYTES'), SHARE_MAX_BYTES),
    labLimitBytes: positiveIntEnv(get('SHARE_LAB_LIMIT_BYTES'), SHARE_LAB_LIMIT_BYTES),
    maxOpenPerUser: positiveIntEnv(get('SHARE_MAX_OPEN_PER_USER'), SHARE_MAX_OPEN_PER_USER),
    globalCapBytes: positiveIntEnv(get('SHARE_GLOBAL_CAP_BYTES'), SHARE_GLOBAL_CAP_BYTES),
    staleUploadHours: positiveIntEnv(get('SHARE_STALE_HOURS'), SHARE_STALE_HOURS),
  };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

const DEFAULT_ALLOWED_ORIGINS = [
  'https://miniscope.github.io',
  'https://calab.miniscope.org',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

export function allowedOrigins(env: ShareEnv): Set<string> {
  return new Set([...DEFAULT_ALLOWED_ORIGINS, ...env.extraOrigins]);
}

export function corsHeaders(origin: string | null, env: ShareEnv): Record<string, string> {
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
// Validation
// ---------------------------------------------------------------------------

type Body = Record<string, unknown>;

const isObject = (v: unknown): v is Body =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function requiredText(b: Body, key: string, max: number): string {
  const v = b[key];
  if (typeof v !== 'string' || v.trim().length === 0) return fail(400, `${key} is required`);
  const t = v.trim();
  if (t.length > max) fail(400, `${key} is longer than ${max} characters`);
  return t;
}

/** Credit for the share (`credit_name`, `credit_lab`): required, trimmed, with a plain message. */
function creditText(b: Body, key: string, what: string, max: number): string {
  const v = b[key];
  if (v !== undefined && v !== null && typeof v !== 'string') fail(400, `${key} must be text`);
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length === 0) fail(400, `${key} is required: ${what}, for credit`);
  if (t.length > max) fail(400, `${key} is longer than ${max} characters`);
  return t;
}

function optionalText(b: Body, key: string, max: number): string | null {
  const v = b[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') return fail(400, `${key} must be text`);
  const t = v.trim();
  if (t.length === 0) return null;
  if (t.length > max) fail(400, `${key} is longer than ${max} characters`);
  return t;
}

function requiredBool(b: Body, key: string): boolean {
  if (typeof b[key] !== 'boolean') fail(400, `${key} must be true or false`);
  return b[key] as boolean;
}

function uuidField(b: Body, key: string): string {
  const id = b[key];
  if (typeof id !== 'string' || !UUID.test(id)) fail(400, `${key} must be a UUID`);
  return (id as string).toLowerCase();
}

export const formatBytes = (n: number): string =>
  n >= TiB
    ? `${(n / TiB).toFixed(1)} TiB`
    : n >= GiB
      ? `${(n / GiB).toFixed(1)} GiB`
      : n >= MiB
        ? `${(n / MiB).toFixed(1)} MiB`
        : n >= KiB
          ? `${(n / KiB).toFixed(1)} KiB`
          : `${n} B`;

/** Whether `name` is an accepted file of `kind` (extension or whole-name allow-list). */
export function fileAllowed(name: string, kind: ShareKind): boolean {
  const lower = name.toLowerCase();
  if (KIND_NAMES[kind]?.includes(lower)) return true;
  return KIND_EXTENSIONS[kind].some((ext) => lower.length > ext.length && lower.endsWith(ext));
}

/** A file name: 1..200 of [A-Za-z0-9._ -], no leading dot. */
export function validFileName(name: unknown): name is string {
  return typeof name === 'string' && FILE_NAME.test(name);
}

function validateKinds(raw: unknown): ShareKind[] {
  if (!Array.isArray(raw) || raw.length === 0) return fail(400, 'kinds must be a non-empty list');
  const kinds: ShareKind[] = [];
  for (const k of raw) {
    if (typeof k !== 'string' || !KINDS.includes(k as ShareKind)) {
      fail(400, `kind ${JSON.stringify(k)} is not one of ${KINDS.join(', ')}`);
    }
    if (kinds.includes(k as ShareKind)) fail(400, `kind ${k} is listed twice`);
    kinds.push(k as ShareKind);
  }
  return kinds;
}

const FILE_KEYS = new Set(['name', 'bytes', 'sha256', 'kind']);

/**
 * Validate the declared files: names, sizes, hashes, kinds (each one of the
 * share's kinds) and the extension allow-list. Returns them and their total.
 */
export function validateFiles(
  raw: unknown,
  kinds: ShareKind[],
  maxBytes: number,
): { files: ShareFile[]; total: number } {
  if (!Array.isArray(raw) || raw.length === 0) return fail(400, 'files must be a non-empty list');
  if (raw.length > MAX_FILES) fail(413, `a share holds at most ${MAX_FILES} files`);

  const seen = new Set<string>();
  const files: ShareFile[] = [];
  let total = 0;
  for (const f of raw) {
    if (!isObject(f)) return fail(400, 'each file must be {name, bytes, sha256, kind}');
    for (const key of Object.keys(f)) {
      if (!FILE_KEYS.has(key)) fail(400, `file field ${key} is not allowed`);
    }
    const { name, bytes, sha256, kind } = f;
    if (!validFileName(name)) {
      return fail(
        400,
        `file name ${JSON.stringify(name)} is not allowed: use 1-200 letters, digits, dots, dashes, underscores or spaces, not starting with a dot`,
      );
    }
    // Case-insensitive, so the files stay distinct on macOS and Windows too.
    if (seen.has(name.toLowerCase())) fail(400, `file ${name} is listed twice`);
    seen.add(name.toLowerCase());
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) {
      fail(400, `file ${name} must declare a non-negative integer size`);
    }
    if ((bytes as number) > MAX_FILE_BYTES) {
      fail(
        413,
        `file ${name} is ${formatBytes(bytes as number)}, above the ${formatBytes(MAX_FILE_BYTES)} per-file limit`,
      );
    }
    if (typeof sha256 !== 'string' || !SHA256.test(sha256)) {
      fail(400, `file ${name} must declare its SHA-256 as 64 hex digits`);
    }
    if (typeof kind !== 'string' || !kinds.includes(kind as ShareKind)) {
      fail(400, `file ${name} has kind ${JSON.stringify(kind)}, not one of the share's kinds`);
    }
    if (!fileAllowed(name, kind as ShareKind)) {
      const accepted = [
        ...(KIND_NAMES[kind as ShareKind] ?? []),
        ...KIND_EXTENSIONS[kind as ShareKind],
      ];
      fail(400, `${name} is not an accepted ${kind} file (accepted: ${accepted.join(', ')})`);
    }
    files.push({
      name,
      bytes: bytes as number,
      sha256: (sha256 as string).toLowerCase(),
      kind: kind as ShareKind,
    });
    total += bytes as number;
  }
  if (total === 0) fail(400, 'the share is empty: every file has 0 bytes');
  if (total > maxBytes) {
    fail(
      413,
      `the share is ${formatBytes(total)}, above the ${formatBytes(maxBytes)} per-share limit`,
    );
  }
  return { files, total };
}

const CREATE_KEYS = new Set([
  'action',
  'lab_id',
  'app',
  'kinds',
  'title',
  'notes',
  'meta',
  'files',
  'benchmark_ok',
  'rights_attested',
  'protocol_attested',
  'credit_name',
  'credit_lab',
  'contact_ok',
]);

/** Validate a `create` request (everything but the limits and membership). */
export function validateCreate(
  body: Body,
  maxBytes: number,
): Omit<NewShare, 'user_id' | 'uploader_email' | 'status'> {
  for (const key of Object.keys(body)) {
    if (!CREATE_KEYS.has(key)) fail(400, `${key} is not a known field`);
  }
  const labId =
    body.lab_id === undefined || body.lab_id === null ? null : uuidField(body, 'lab_id');
  if (typeof body.app !== 'string' || !APPS.includes(body.app as ShareApp)) {
    fail(400, `app must be one of ${APPS.join(', ')}`);
  }
  const kinds = validateKinds(body.kinds);

  let meta: Record<string, unknown> = {};
  if (body.meta !== undefined && body.meta !== null) {
    if (!isObject(body.meta)) fail(400, 'meta must be an object');
    meta = body.meta as Record<string, unknown>;
    if (new TextEncoder().encode(JSON.stringify(meta)).length > MAX_META_BYTES) {
      fail(413, `meta is larger than ${MAX_META_BYTES / KiB} kB`);
    }
  }
  if (body.rights_attested !== true) fail(400, 'rights_attested must be true');
  if (body.protocol_attested !== true) fail(400, 'protocol_attested must be true');

  const { files, total } = validateFiles(body.files, kinds, maxBytes);
  return {
    lab_id: labId,
    app: body.app as ShareApp,
    kinds,
    title: requiredText(body, 'title', 200),
    notes: optionalText(body, 'notes', 4000),
    meta,
    files,
    declared_bytes: total,
    benchmark_ok: requiredBool(body, 'benchmark_ok'),
    rights_attested: true,
    protocol_attested: true,
    credit_name: creditText(body, 'credit_name', 'your name', 120),
    credit_lab: creditText(body, 'credit_lab', 'the name of your lab', 200),
    contact_ok: requiredBool(body, 'contact_ok'),
  };
}

function reviewNote(body: Body): string | null {
  const note = body.note;
  if (note === undefined || note === null || note === '') return null;
  if (typeof note !== 'string' || note.length > 1000) {
    return fail(400, 'note must be text of at most 1000 characters');
  }
  return note;
}

// ---------------------------------------------------------------------------
// Multipart arithmetic
// ---------------------------------------------------------------------------

export const usesMultipart = (bytes: number): boolean => bytes > SINGLE_PUT_MAX_BYTES;
export const partCount = (bytes: number): number => Math.ceil(bytes / PART_SIZE);

/** Size of part `part` (1-based) of a file of `bytes`. */
export function partBytes(bytes: number, part: number): number {
  return part < partCount(bytes) ? PART_SIZE : bytes - (partCount(bytes) - 1) * PART_SIZE;
}

/** Stored parts that are usable for resume (right number, right size), by part number. */
export function resumableParts(parts: StoredPart[], bytes: number): CompletedPart[] {
  const n = partCount(bytes);
  return parts
    .filter((p) => Number.isInteger(p.part) && p.part >= 1 && p.part <= n)
    .filter((p) => p.size === partBytes(bytes, p.part))
    .sort((a, b) => a.part - b.part)
    .map((p) => ({ part: p.part, etag: p.etag }));
}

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

export const sharePrefix = (id: string): string => `shares/${id}/`;
export const objectKey = (id: string, name: string): string => `${sharePrefix(id)}${name}`;

function declaredFile(row: ShareRow, name: unknown): ShareFile {
  if (typeof name !== 'string') return fail(400, 'name must be text');
  const file = row.files.find((f) => f.name === name);
  if (!file) return fail(404, `${name} is not a file of this share`);
  return file;
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

const USER_ACTIONS = new Set([
  'limits',
  'lab_create',
  'lab_add_member',
  'lab_remove_member',
  'create',
  'upload_start',
  'upload_parts',
  'upload_complete',
  'finish',
  'download_url',
  'delete',
]);
const ADMIN_ACTIONS = new Set(['review', 'set_lab_limit']);
const INGEST_ACTIONS = new Set([
  'ingest_list',
  'ingest_download_url',
  'ingest_done',
  'ingest_removed',
]);

export function createHandler(deps: ShareDeps): (req: Request) => Promise<Response> {
  const { db, store, env } = deps;
  const now = deps.now ?? Date.now;
  const isoNow = () => new Date(now()).toISOString();

  // ── loading and access ───────────────────────────────────────────────────

  async function load(body: Body): Promise<ShareRow> {
    const row = await db.getShare(uuidField(body, 'share_id'));
    if (!row) return fail(404, 'share not found');
    return row;
  }

  /** The uploader's own share; anyone else's looks exactly like a missing one. */
  async function loadOwned(body: Body, user: ShareUser): Promise<ShareRow> {
    const row = await load(body);
    if (row.user_id !== user.id) return fail(404, 'share not found');
    return row;
  }

  const labRoleOf = (row: ShareRow, user: ShareUser): Promise<LabRole | null> =>
    row.lab_id ? db.memberRole(row.lab_id, user.id) : Promise.resolve(null);

  /** Uploader, lab member or admin; others get 404. Returns the caller's lab role. */
  async function loadVisible(
    body: Body,
    user: ShareUser,
  ): Promise<{ row: ShareRow; role: LabRole | null }> {
    const row = await load(body);
    const role = await labRoleOf(row, user);
    if (row.user_id !== user.id && role === null && !user.isAdmin) {
      return fail(404, 'share not found');
    }
    return { row, role };
  }

  function requireStatus(row: ShareRow, allowed: ShareStatus[]): void {
    if (!allowed.includes(row.status)) {
      fail(409, `share is ${row.status}; this needs ${allowed.join(' or ')}`);
    }
  }

  async function transitionOrConflict(
    row: ShareRow,
    from: ShareStatus[],
    patch: SharePatch,
  ): Promise<void> {
    if (!(await db.transition(row.id, from, patch))) {
      fail(409, 'share status changed meanwhile; reload and try again');
    }
  }

  /** Lab manager or admin of an existing lab; members get 403, others 404. */
  async function requireLabManager(labId: string, user: ShareUser): Promise<LabRow> {
    const lab = await db.getLab(labId);
    const role = lab ? await db.memberRole(labId, user.id) : null;
    if (!lab || (role === null && !user.isAdmin)) return fail(404, 'lab not found');
    if (role !== 'manager' && !user.isAdmin) fail(403, 'only a lab manager can change members');
    return lab;
  }

  // ── object cleanup ───────────────────────────────────────────────────────

  /**
   * Abort the share's multipart uploads (recorded ones, then whatever S3 still
   * lists under its prefix) and delete its objects. Idempotent.
   */
  async function removeObjects(row: ShareRow): Promise<void> {
    await mapLimit(Object.entries(row.uploads ?? {}), STORE_CONCURRENCY, ([name, uploadId]) =>
      store.abortMultipart(objectKey(row.id, name), uploadId),
    );
    try {
      const listed = await store.listMultipartUploads(sharePrefix(row.id));
      await mapLimit(listed, STORE_CONCURRENCY, (u) => store.abortMultipart(u.key, u.uploadId));
    } catch (e) {
      // Best effort: the bucket's lifecycle rule aborts unfinished uploads too.
      console.error('share: listing multipart uploads failed:', e instanceof Error ? e.message : e);
    }
    await mapLimit(row.files, STORE_CONCURRENCY, (f) => store.delete(objectKey(row.id, f.name)));
  }

  /** The row as stored after a transition (its `uploads` can no longer grow). */
  async function reread(row: ShareRow): Promise<ShareRow> {
    return (await db.getShare(row.id)) ?? row;
  }

  /**
   * Delete uploads that saw no activity for staleUploadHours (tab closed,
   * upload abandoned), so they stop holding the user's open slot and the
   * caps. Runs for the caller on every user call and for everyone on
   * ingest_list (solaris' hourly timer); a few rows per call.
   */
  async function expireStaleUploads(userId: string | null): Promise<void> {
    const before = new Date(now() - env.staleUploadHours * 3_600_000).toISOString();
    const stale = await db.listStale(before, userId, STALE_PER_CALL);
    for (const row of stale) {
      const ok = await db.transition(row.id, ['uploading'], {
        status: 'deleted',
        deleted_at: isoNow(),
        review_note: `upload not finished within ${env.staleUploadHours} h`,
        backup_removed: true,
      });
      if (ok) await removeObjects(await reread(row));
    }
  }

  // ── limits and labs ──────────────────────────────────────────────────────

  async function limits(user: ShareUser): Promise<Body> {
    const [openUsed, personalUsed, total, memberships] = await Promise.all([
      db.countOpenByUser(user.id),
      db.personalUsage(user.id),
      db.totalUsage(),
      db.userLabs(user.id),
    ]);
    const labs = await Promise.all(
      memberships.map(async ({ lab }) => ({
        lab_id: lab.id,
        limit: lab.limit_bytes ?? env.labLimitBytes,
        used: await db.labUsage(lab.id),
      })),
    );
    return {
      max_share_bytes: env.maxBytes,
      open_max: env.maxOpenPerUser,
      open_used: openUsed,
      personal: { limit: env.labLimitBytes, used: personalUsed },
      labs,
      global_free: Math.max(0, env.globalCapBytes - total),
      lab_limit_default: env.labLimitBytes,
      global_cap: env.globalCapBytes,
      global_used: total,
    };
  }

  async function labCreate(body: Body, user: ShareUser): Promise<Body> {
    const lab: NewLab = {
      name: requiredText(body, 'name', 120),
      pi: optionalText(body, 'pi', 120),
      institution: optionalText(body, 'institution', 200),
    };
    return { lab_id: await db.createLab(lab, user.id, user.email) };
  }

  async function labAddMember(body: Body, user: ShareUser): Promise<Body> {
    const labId = uuidField(body, 'lab_id');
    const rawEmail = body.email;
    if (
      typeof rawEmail !== 'string' ||
      rawEmail.trim().length > 320 ||
      !EMAIL.test(rawEmail.trim())
    ) {
      fail(400, 'email must be an email address');
    }
    const email = (rawEmail as string).trim();
    const role = body.role === undefined || body.role === null ? 'member' : body.role;
    if (role !== 'member' && role !== 'manager') fail(400, "role must be 'member' or 'manager'");
    await requireLabManager(labId, user);

    const memberId = await db.userIdByEmail(email);
    if (!memberId) return fail(404, 'no CaLab account for this email yet');
    // Adding an existing member can promote them, never demote a manager
    // (that could leave the lab without one).
    const current = await db.memberRole(labId, memberId);
    if (current === null || (current === 'member' && role === 'manager')) {
      await db.upsertMember(labId, memberId, email, role as LabRole);
    }
    return { user_id: memberId };
  }

  async function labRemoveMember(body: Body, user: ShareUser): Promise<Body> {
    const labId = uuidField(body, 'lab_id');
    const memberId = uuidField(body, 'user_id');
    await requireLabManager(labId, user);
    const result = await db.removeMember(labId, memberId);
    if (result === 'not_member') fail(404, 'not a member of this lab');
    if (result === 'last_manager') {
      fail(409, 'a lab needs at least one manager; make someone else manager first');
    }
    return {};
  }

  async function setLabLimit(body: Body): Promise<Body> {
    const labId = uuidField(body, 'lab_id');
    const limit = body.limit_bytes;
    if (
      limit !== null &&
      (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0)
    ) {
      fail(400, 'limit_bytes must be a non-negative integer or null');
    }
    if (!(await db.setLabLimit(labId, limit as number | null))) fail(404, 'lab not found');
    return {};
  }

  // ── create ───────────────────────────────────────────────────────────────

  async function create(body: Body, user: ShareUser): Promise<Body> {
    const share = validateCreate(body, env.maxBytes);
    const total = share.declared_bytes;

    if (share.lab_id !== null) {
      const role = await db.memberRole(share.lab_id, user.id);
      if (role === null) fail(404, 'lab not found');
    }

    // Caps. Concurrent creates can overshoot by a request or two: these are
    // abuse and cost bounds, not exact quotas.
    const open = await db.countOpenByUser(user.id);
    if (open >= env.maxOpenPerUser) {
      fail(
        429,
        `you already have ${open} share(s) uploading or awaiting review; at most ${env.maxOpenPerUser} at a time`,
      );
    }
    if (share.lab_id !== null) {
      const lab = await db.getLab(share.lab_id);
      const limit = lab?.limit_bytes ?? env.labLimitBytes;
      const used = await db.labUsage(share.lab_id);
      if (used + total > limit) {
        fail(
          507,
          `this share (${formatBytes(total)}) does not fit the lab's storage: ${formatBytes(used)} of ${formatBytes(limit)} used`,
        );
      }
    } else {
      const used = await db.personalUsage(user.id);
      if (used + total > env.labLimitBytes) {
        fail(
          507,
          `this share (${formatBytes(total)}) does not fit your personal storage: ${formatBytes(used)} of ${formatBytes(env.labLimitBytes)} used`,
        );
      }
    }
    if ((await db.totalUsage()) + total > env.globalCapBytes) {
      fail(507, 'CaLab storage is full right now; please try again in a few days');
    }

    const email = user.email?.trim() ?? '';
    const id = await db.insertShare({
      ...share,
      user_id: user.id,
      uploader_email: email.length > 0 && email.length <= 320 ? email : null,
      status: 'uploading',
    });
    return { share_id: id };
  }

  // ── upload ───────────────────────────────────────────────────────────────

  async function loadUploading(
    body: Body,
    user: ShareUser,
  ): Promise<{ row: ShareRow; file: ShareFile }> {
    const row = await loadOwned(body, user);
    requireStatus(row, ['uploading']);
    return { row, file: declaredFile(row, body.name) };
  }

  function requireMultipart(file: ShareFile): void {
    if (!usesMultipart(file.bytes)) fail(400, `${file.name} is uploaded in one PUT, not in parts`);
  }

  function uploadIdField(body: Body): string {
    const id = body.upload_id;
    if (typeof id !== 'string' || id.length === 0 || id.length > 1024 || !TOKEN.test(id)) {
      return fail(400, 'upload_id must be the id upload_start returned');
    }
    return id;
  }

  async function uploadStart(body: Body, user: ShareUser): Promise<Body> {
    const { row, file } = await loadUploading(body, user);
    const key = objectKey(row.id, file.name);
    await db.touch(row.id);

    if (!usesMultipart(file.bytes)) {
      const request = await store.presign('PUT', key, {
        expiresIn: PRESIGN_EXPIRES_S,
        contentLength: file.bytes,
      });
      return { mode: 'single', request };
    }

    const n = partCount(file.bytes);
    const answer = (uploadId: string, done: CompletedPart[]) => ({
      mode: 'multipart',
      upload_id: uploadId,
      part_size: PART_SIZE,
      n_parts: n,
      done,
    });

    // Resume the recorded upload while S3 still has it.
    const recorded = row.uploads?.[file.name];
    if (recorded) {
      const parts = await store.listParts(key, recorded);
      if (parts) return answer(recorded, resumableParts(parts, file.bytes));
      await db.releaseUpload(row.id, file.name, recorded); // aborted or expired
    }

    // Completed before a reload: nothing left to send.
    if ((await store.head(key)) === file.bytes) {
      return answer(
        STORED_UPLOAD_ID,
        Array.from({ length: n }, (_, i) => ({ part: i + 1, etag: STORED_UPLOAD_ID })),
      );
    }

    const created = await store.createMultipart(key);
    const claimed = await db.claimUpload(row.id, file.name, created);
    if (claimed === created) return answer(created, []);
    // Another request recorded an upload first (or the share left `uploading`).
    await store.abortMultipart(key, created);
    if (claimed === null) return fail(409, 'share status changed meanwhile; reload and try again');
    const parts = (await store.listParts(key, claimed)) ?? [];
    return answer(claimed, resumableParts(parts, file.bytes));
  }

  async function uploadParts(body: Body, user: ShareUser): Promise<Body> {
    const { row, file } = await loadUploading(body, user);
    requireMultipart(file);
    const uploadId = uploadIdField(body);
    const n = partCount(file.bytes);
    const raw = body.parts;
    if (!Array.isArray(raw) || raw.length > MAX_PARTS_PER_CALL) {
      fail(400, `parts must be a list of at most ${MAX_PARTS_PER_CALL} part numbers`);
    }
    const parts = raw as unknown[];
    const seen = new Set<number>();
    for (const p of parts) {
      if (typeof p !== 'number' || !Number.isInteger(p) || p < 1 || p > n) {
        fail(400, `part ${JSON.stringify(p)} is not in 1..${n}`);
      }
      if (seen.has(p as number)) fail(400, `part ${p} is listed twice`);
      seen.add(p as number);
    }
    if (row.uploads?.[file.name] !== uploadId) {
      fail(409, `the upload of ${file.name} is no longer active; start it again`);
    }
    await db.touch(row.id);
    const key = objectKey(row.id, file.name);
    const requests = await mapLimit(parts as number[], STORE_CONCURRENCY, async (part) => ({
      part,
      request: await store.presign('PUT', key, {
        expiresIn: PRESIGN_EXPIRES_S,
        contentLength: partBytes(file.bytes, part),
        query: { partNumber: String(part), uploadId },
      }),
    }));
    return { requests };
  }

  function completedParts(raw: unknown, n: number): CompletedPart[] {
    if (!Array.isArray(raw) || raw.length !== n) {
      return fail(400, `parts must list all ${n} parts as {part, etag}`);
    }
    const parts: CompletedPart[] = [];
    for (const p of raw) {
      if (!isObject(p)) return fail(400, 'each part must be {part, etag}');
      const { part, etag } = p;
      if (typeof part !== 'number' || !Number.isInteger(part) || part < 1 || part > n) {
        fail(400, `part ${JSON.stringify(part)} is not in 1..${n}`);
      }
      if (typeof etag !== 'string' || etag.length === 0 || etag.length > 256 || !TOKEN.test(etag)) {
        fail(400, `part ${part} needs the etag its upload returned`);
      }
      parts.push({ part: part as number, etag: etag as string });
    }
    parts.sort((a, b) => a.part - b.part);
    parts.forEach((p, i) => {
      if (p.part !== i + 1) fail(400, `parts must list each of 1..${n} once`);
    });
    return parts;
  }

  async function uploadComplete(body: Body, user: ShareUser): Promise<Body> {
    const { row, file } = await loadUploading(body, user);
    requireMultipart(file);
    const uploadId = uploadIdField(body);
    const parts = completedParts(body.parts, partCount(file.bytes));
    const key = objectKey(row.id, file.name);
    const stored = async () => (await store.head(key)) === file.bytes;

    if (row.uploads?.[file.name] !== uploadId) {
      // A retry after success, or STORED_UPLOAD_ID: fine if the object is there.
      if (await stored()) return {};
      return fail(409, `the upload of ${file.name} is no longer active; start it again`);
    }
    await db.touch(row.id);
    try {
      await store.completeMultipart(key, uploadId, parts);
    } catch (e) {
      if (!(e instanceof S3Error)) throw e;
      if (e.code === 'NoSuchUpload') {
        // Completed by an earlier call whose answer got lost, or gone.
        await db.releaseUpload(row.id, file.name, uploadId);
        if (await stored()) return {};
        return fail(409, `the upload of ${file.name} is no longer active; start it again`);
      }
      return fail(
        422,
        `${file.name} could not be completed (${e.code}); upload the missing parts again`,
      );
    }
    await db.releaseUpload(row.id, file.name, uploadId);
    const size = await store.head(key);
    if (size !== file.bytes)
      fail(422, `${file.name} is ${size ?? 0} bytes, declared ${file.bytes}`);
    return {};
  }

  async function finish(body: Body, user: ShareUser): Promise<Body> {
    const row = await loadOwned(body, user);
    if (row.status === 'uploaded') return { status: 'uploaded' }; // idempotent retry
    requireStatus(row, ['uploading']);
    const sizes = await mapLimit(row.files, STORE_CONCURRENCY, (f) =>
      store.head(objectKey(row.id, f.name)),
    );
    row.files.forEach((f, i) => {
      if (sizes[i] === null) fail(422, `${f.name} has not been uploaded`);
      if (sizes[i] !== f.bytes) fail(422, `${f.name} is ${sizes[i]} bytes, declared ${f.bytes}`);
    });
    const uploadedAt = isoNow();
    await transitionOrConflict(row, ['uploading'], { status: 'uploaded', uploaded_at: uploadedAt });
    // Best effort: a failed notification never fails the share.
    if (deps.notify) {
      try {
        const lab = row.lab_id ? await db.getLab(row.lab_id) : null;
        await deps.notify({ ...row, status: 'uploaded', uploaded_at: uploadedAt }, lab);
      } catch (e) {
        console.error('share notify failed:', e instanceof Error ? e.message : e);
      }
    }
    return { status: 'uploaded' };
  }

  // ── download and delete ──────────────────────────────────────────────────

  async function downloadUrl(body: Body, user: ShareUser): Promise<Body> {
    const { row } = await loadVisible(body, user);
    requireStatus(row, DOWNLOADABLE_STATUSES);
    const file = declaredFile(row, body.name);
    const request = await store.presign('GET', objectKey(row.id, file.name), {
      expiresIn: PRESIGN_EXPIRES_S,
    });
    return { request };
  }

  async function deleteShare(body: Body, user: ShareUser): Promise<Body> {
    const { row, role } = await loadVisible(body, user);
    if (row.user_id !== user.id && role !== 'manager' && !user.isAdmin) {
      fail(403, 'only the uploader, a lab manager or the CaLab team can delete a share');
    }
    if (row.status !== 'deleted') {
      // Status first, so no presign / review / ingest acts on it meanwhile.
      // solaris only has (or may be fetching) approved and backed-up shares.
      await transitionOrConflict(row, [row.status], {
        status: 'deleted',
        deleted_at: isoNow(),
        backup_removed: row.status !== 'approved' && row.status !== 'backed_up',
      });
    }
    // Also on a repeated delete, so a failed cleanup can simply be retried.
    await removeObjects(await reread(row));
    return {};
  }

  // ── admin ────────────────────────────────────────────────────────────────

  async function review(body: Body): Promise<Body> {
    const row = await load(body);
    const decision = body.decision;
    if (decision !== 'approve' && decision !== 'reject') {
      fail(400, "decision must be 'approve' or 'reject'");
    }
    const note = reviewNote(body);
    requireStatus(row, ['uploaded']);
    const patch: SharePatch = { review_note: note, reviewed_at: isoNow() };
    if (decision === 'approve') {
      await transitionOrConflict(row, ['uploaded'], { ...patch, status: 'approved' });
      return {};
    }
    await transitionOrConflict(row, ['uploaded'], { ...patch, status: 'rejected' });
    await removeObjects(await reread(row));
    return {};
  }

  // ── solaris backup (ingest) ──────────────────────────────────────────────

  async function ingest(action: string, body: Body): Promise<Body> {
    if (action === 'ingest_list') {
      await expireStaleUploads(null);
      const [approved, deleted] = await Promise.all([
        db.listByStatus('approved'),
        db.listDeletedPendingRemoval(),
      ]);
      const labIds = [...new Set(approved.map((r) => r.lab_id).filter((x): x is string => !!x))];
      const names = await db.labNames(labIds);
      return {
        approved: approved.map((r) => ({
          id: r.id,
          lab_id: r.lab_id,
          lab_name: r.lab_id ? (names.get(r.lab_id) ?? null) : null,
          user_id: r.user_id,
          files: r.files,
        })),
        // user_id: a personal share's backup folder is personal-<user_id>.
        deleted: deleted.map((r) => ({ id: r.id, lab_id: r.lab_id, user_id: r.user_id })),
      };
    }

    const row = await load(body);
    if (action === 'ingest_download_url') {
      requireStatus(row, ['approved']);
      const file = declaredFile(row, body.name);
      const request = await store.presign('GET', objectKey(row.id, file.name), {
        expiresIn: PRESIGN_EXPIRES_S,
      });
      return { request };
    }
    if (action === 'ingest_done') {
      if (row.status === 'backed_up') return {}; // idempotent retry
      requireStatus(row, ['approved']);
      await transitionOrConflict(row, ['approved'], {
        status: 'backed_up',
        backed_up_at: isoNow(),
      });
      return {};
    }
    // ingest_removed
    requireStatus(row, ['deleted']);
    if (!row.backup_removed) {
      await transitionOrConflict(row, ['deleted'], { backup_removed: true });
    }
    return {};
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
    if (!USER_ACTIONS.has(action) && !ADMIN_ACTIONS.has(action)) {
      fail(400, `unknown action ${JSON.stringify(action)}`);
    }

    const resolved = await deps.resolveUser(req.headers.get('authorization'));
    if (!resolved) return fail(401, 'sign in to share data');
    if (resolved.isAnonymous) fail(403, 'sign in with your email to share data');
    const user = resolved;
    if (ADMIN_ACTIONS.has(action) && !user.isAdmin) fail(403, 'admin only');

    // Every user call also retires the caller's abandoned uploads.
    try {
      await expireStaleUploads(user.id);
    } catch (e) {
      console.error('share: stale sweep failed:', e instanceof Error ? e.message : e);
    }

    switch (action) {
      case 'limits':
        return await limits(user);
      case 'lab_create':
        return await labCreate(body, user);
      case 'lab_add_member':
        return await labAddMember(body, user);
      case 'lab_remove_member':
        return await labRemoveMember(body, user);
      case 'create':
        return await create(body, user);
      case 'upload_start':
        return await uploadStart(body, user);
      case 'upload_parts':
        return await uploadParts(body, user);
      case 'upload_complete':
        return await uploadComplete(body, user);
      case 'finish':
        return await finish(body, user);
      case 'download_url':
        return await downloadUrl(body, user);
      case 'delete':
        return await deleteShare(body, user);
      case 'review':
        return await review(body);
      default:
        return await setLabLimit(body);
    }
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
      console.error('share:', err);
      return json({ error: 'internal error' }, 500);
    }
  };
}

// ---------------------------------------------------------------------------
// Production deps: Supabase (service role)
// ---------------------------------------------------------------------------

export function supabaseDb(client: SupabaseClient): ShareDb {
  const shares = () => client.from('shares');
  const labs = () => client.from('labs');
  const members = () => client.from('lab_members');
  const check = <T>(r: { data: T; error: { message: string } | null }): T => {
    if (r.error) throw new Error(r.error.message);
    return r.data;
  };
  const rpc = async (fn: string, args: Record<string, unknown> = {}): Promise<unknown> =>
    check(await client.rpc(fn, args));

  return {
    async insertShare(row) {
      return (check(await shares().insert(row).select('id').single()) as { id: string }).id;
    },
    async getShare(id) {
      return check(await shares().select('*').eq('id', id).maybeSingle()) as ShareRow | null;
    },
    async transition(id, from, patch) {
      const rows = check(await shares().update(patch).eq('id', id).in('status', from).select('id'));
      return (rows?.length ?? 0) > 0;
    },
    async touch(id) {
      // The trigger sets updated_at = now() on any update.
      check(
        await shares()
          .update({ updated_at: new Date().toISOString() })
          .eq('id', id)
          .eq('status', 'uploading'),
      );
    },
    async claimUpload(id, name, uploadId) {
      const v = await rpc('share_upload_claim', {
        p_share_id: id,
        p_name: name,
        p_upload_id: uploadId,
      });
      return typeof v === 'string' ? v : null;
    },
    async releaseUpload(id, name, uploadId) {
      return (
        (await rpc('share_upload_release', {
          p_share_id: id,
          p_name: name,
          p_upload_id: uploadId,
        })) === true
      );
    },
    async countOpenByUser(userId) {
      const r = await shares()
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .in('status', OPEN_STATUSES);
      if (r.error) throw new Error(r.error.message);
      return r.count ?? 0;
    },
    async labUsage(labId) {
      return Number((await rpc('share_usage', { p_lab_id: labId })) ?? 0);
    },
    async personalUsage(userId) {
      return Number((await rpc('share_usage_user', { p_user_id: userId })) ?? 0);
    },
    async totalUsage() {
      return Number((await rpc('share_usage_total')) ?? 0);
    },
    async listStale(before, userId, limit) {
      let q = shares().select('*').eq('status', 'uploading').lt('updated_at', before);
      if (userId) q = q.eq('user_id', userId);
      return check(await q.order('updated_at', { ascending: true }).limit(limit)) as ShareRow[];
    },
    async listByStatus(status) {
      return check(
        await shares().select('*').eq('status', status).order('created_at', { ascending: true }),
      ) as ShareRow[];
    },
    async listDeletedPendingRemoval() {
      return check(
        await shares()
          .select('*')
          .eq('status', 'deleted')
          .eq('backup_removed', false)
          .order('deleted_at', { ascending: true }),
      ) as ShareRow[];
    },
    async getLab(id) {
      return check(await labs().select('*').eq('id', id).maybeSingle()) as LabRow | null;
    },
    async labNames(ids) {
      if (ids.length === 0) return new Map();
      const rows = check(await labs().select('id, name').in('id', ids)) as {
        id: string;
        name: string;
      }[];
      return new Map(rows.map((r) => [r.id, r.name]));
    },
    async createLab(lab, userId, email) {
      return String(
        await rpc('share_lab_create', {
          p_name: lab.name,
          p_pi: lab.pi,
          p_institution: lab.institution,
          p_user_id: userId,
          p_email: email,
        }),
      );
    },
    async userLabs(userId) {
      const ms = check(await members().select('lab_id, role').eq('user_id', userId)) as {
        lab_id: string;
        role: LabRole;
      }[];
      if (ms.length === 0) return [];
      const rows = check(
        await labs()
          .select('*')
          .in(
            'id',
            ms.map((m) => m.lab_id),
          ),
      ) as LabRow[];
      const byId = new Map(rows.map((l) => [l.id, l]));
      return ms.flatMap((m) => {
        const lab = byId.get(m.lab_id);
        return lab ? [{ lab, role: m.role }] : [];
      });
    },
    async memberRole(labId, userId) {
      const r = check(
        await members().select('role').eq('lab_id', labId).eq('user_id', userId).maybeSingle(),
      ) as { role: LabRole } | null;
      return r?.role ?? null;
    },
    async upsertMember(labId, userId, email, role) {
      check(
        await members().upsert(
          { lab_id: labId, user_id: userId, email, role },
          { onConflict: 'lab_id,user_id' },
        ),
      );
    },
    async removeMember(labId, userId) {
      return (await rpc('share_lab_remove_member', { p_lab_id: labId, p_user_id: userId })) as
        'ok' | 'not_member' | 'last_manager';
    },
    async userIdByEmail(email) {
      const v = await rpc('user_id_by_email', { p_email: email });
      return typeof v === 'string' ? v : null;
    },
    async setLabLimit(labId, limitBytes) {
      const rows = check(
        await labs().update({ limit_bytes: limitBytes }).eq('id', labId).select('id'),
      );
      return (rows?.length ?? 0) > 0;
    },
  };
}

/** Verify the bearer token with Supabase Auth (never trust the JWT body alone). */
export function supabaseResolveUser(client: SupabaseClient) {
  return async (authHeader: string | null): Promise<ShareUser | null> => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    try {
      const { data, error } = await client.auth.getUser(authHeader.slice('Bearer '.length));
      if (error || !data.user) return null;
      return {
        id: data.user.id,
        email: data.user.email ?? null,
        isAnonymous: data.user.is_anonymous ?? false,
        isAdmin: data.user.app_metadata?.role === 'admin',
      };
    } catch {
      return null;
    }
  };
}

// ---------------------------------------------------------------------------
// Production deps: Cloudflare R2 (S3 API) incl. multipart
// ---------------------------------------------------------------------------

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

/** An S3 error response (`<Error><Code>...</Code></Error>`). */
export class S3Error extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'S3Error';
  }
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

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function xmlUnescape(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|quot|amp|lt|gt|apos);/gi, (_, e: string) => {
    const lower = e.toLowerCase();
    if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16));
    if (lower.startsWith('#')) return String.fromCodePoint(parseInt(lower.slice(1), 10));
    return { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'" }[lower] ?? '';
  });
}

/** Inner text of every <tag>...</tag> (S3 responses are flat, known shapes). */
export function xmlAll(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g');
  return [...xml.matchAll(re)].map((m) => m[1]);
}

/** Unescaped text of the first <tag>, or null. */
export function xmlText(xml: string, tag: string): string | null {
  const first = xmlAll(xml, tag)[0];
  return first === undefined ? null : xmlUnescape(first);
}

/** The CompleteMultipartUpload request body. */
export function completeXml(parts: CompletedPart[]): string {
  const items = parts
    .map((p) => `<Part><PartNumber>${p.part}</PartNumber><ETag>${xmlEscape(p.etag)}</ETag></Part>`)
    .join('');
  return `<CompleteMultipartUpload>${items}</CompleteMultipartUpload>`;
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
  // File names may hold spaces: encode each path segment.
  const objectUrl = (key: string, query: Record<string, string> = {}) => {
    const u = new URL(`${base}/${key.split('/').map(encodeURIComponent).join('/')}`);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    return u;
  };
  const send = async (u: URL | string, init: RequestInit): Promise<Response> =>
    await fetchFn(await aws.sign(u.toString(), init));

  /** Throw an S3Error from an error response (body read for its <Code>). */
  const s3Fail = async (res: Response, what: string): Promise<never> => {
    const text = await res.text().catch(() => '');
    const code = xmlText(text, 'Code') ?? `HTTP${res.status}`;
    throw new S3Error(code, res.status, `R2 ${what} failed (${res.status} ${code})`);
  };
  const expectOk = async (res: Response, what: string): Promise<void> => {
    if (!res.ok) await s3Fail(res, what);
  };

  return {
    async presign(method, key, { expiresIn, contentLength, query }) {
      const u = objectUrl(key, query);
      u.searchParams.set('X-Amz-Expires', String(expiresIn));
      const headers: Record<string, string> = {};
      if (contentLength !== undefined) headers['content-length'] = String(contentLength);
      // signQuery: credentials in the URL; allHeaders: aws4fetch otherwise
      // drops content-length from the signature.
      const signed = await aws.sign(u.toString(), {
        method,
        headers,
        aws: { signQuery: true, allHeaders: true },
      });
      return { url: signed.url, method, headers, expires_in: expiresIn };
    },

    async head(key) {
      const res = await send(objectUrl(key), { method: 'HEAD' });
      if (res.status === 404) return null;
      if (!res.ok) throw new S3Error(`HTTP${res.status}`, res.status, `R2 HEAD ${key} failed`);
      const len = res.headers.get('content-length');
      if (len === null) throw new Error(`R2 HEAD ${key}: no content-length`);
      return Number(len);
    },

    async delete(key) {
      const res = await send(objectUrl(key), { method: 'DELETE' });
      if (res.status === 404) {
        await res.body?.cancel();
        return;
      }
      await expectOk(res, `DELETE ${key}`);
      await res.body?.cancel();
    },

    async createMultipart(key) {
      const res = await send(objectUrl(key, { uploads: '' }), { method: 'POST' });
      await expectOk(res, `CreateMultipartUpload ${key}`);
      const id = xmlText(await res.text(), 'UploadId');
      if (!id) throw new Error(`R2 CreateMultipartUpload ${key}: no UploadId`);
      return id;
    },

    async listParts(key, uploadId) {
      const parts: StoredPart[] = [];
      let marker = '0';
      for (;;) {
        const res = await send(
          objectUrl(key, { uploadId, 'max-parts': '1000', 'part-number-marker': marker }),
          { method: 'GET' },
        );
        if (res.status === 404) {
          const code = xmlText(await res.text(), 'Code');
          if (code === null || code === 'NoSuchUpload' || code === 'NoSuchKey') return null;
          throw new S3Error(code, 404, `R2 ListParts ${key} failed (${code})`);
        }
        await expectOk(res, `ListParts ${key}`);
        const xml = await res.text();
        for (const p of xmlAll(xml, 'Part')) {
          parts.push({
            part: Number(xmlText(p, 'PartNumber')),
            etag: xmlText(p, 'ETag') ?? '',
            size: Number(xmlText(p, 'Size')),
          });
        }
        const next = xmlText(xml, 'NextPartNumberMarker');
        if (xmlText(xml, 'IsTruncated') !== 'true' || !next || next === marker) break;
        marker = next;
      }
      return parts;
    },

    async completeMultipart(key, uploadId, parts) {
      const res = await send(objectUrl(key, { uploadId }), {
        method: 'POST',
        headers: { 'content-type': 'application/xml' },
        body: completeXml(parts),
      });
      await expectOk(res, `CompleteMultipartUpload ${key}`);
      // CompleteMultipartUpload can answer 200 with an <Error> body.
      const text = await res.text();
      if (text.includes('<Error>')) {
        const code = xmlText(text, 'Code') ?? 'InternalError';
        throw new S3Error(code, 200, `R2 CompleteMultipartUpload ${key} failed (${code})`);
      }
    },

    async abortMultipart(key, uploadId) {
      const res = await send(objectUrl(key, { uploadId }), { method: 'DELETE' });
      if (res.status === 404) {
        await res.body?.cancel();
        return;
      }
      await expectOk(res, `AbortMultipartUpload ${key}`);
      await res.body?.cancel();
    },

    async listMultipartUploads(prefix) {
      const out: { key: string; uploadId: string }[] = [];
      let keyMarker = '';
      let idMarker = '';
      for (;;) {
        const u = new URL(base);
        u.searchParams.set('uploads', '');
        u.searchParams.set('prefix', prefix);
        if (keyMarker) u.searchParams.set('key-marker', keyMarker);
        if (idMarker) u.searchParams.set('upload-id-marker', idMarker);
        const res = await send(u, { method: 'GET' });
        await expectOk(res, `ListMultipartUploads ${prefix}`);
        const xml = await res.text();
        for (const up of xmlAll(xml, 'Upload')) {
          const key = xmlText(up, 'Key');
          const uploadId = xmlText(up, 'UploadId');
          if (key && uploadId && key.startsWith(prefix)) out.push({ key, uploadId });
        }
        const nextKey = xmlText(xml, 'NextKeyMarker') ?? '';
        const nextId = xmlText(xml, 'NextUploadIdMarker') ?? '';
        if (
          xmlText(xml, 'IsTruncated') !== 'true' ||
          (nextKey === keyMarker && nextId === idMarker)
        ) {
          break;
        }
        keyMarker = nextKey;
        idMarker = nextId;
      }
      return out;
    },
  };
}

function requireEnv(name: string): string {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

// ---------------------------------------------------------------------------
// Notification email (Resend)
// ---------------------------------------------------------------------------

export interface NotifyConfig {
  apiKey: string;
  to: string[];
  from: string;
  /** Link to the admin app's Shares view (optional). */
  adminUrl: string | null;
}

/** Read the notification config; null (no emails) unless a key and recipients are set. */
export function readNotifyConfig(get: (k: string) => string | undefined): NotifyConfig | null {
  const apiKey = get('RESEND_API_KEY')?.trim() ?? '';
  const to = (get('SHARE_NOTIFY_EMAILS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.includes('@'));
  if (!apiKey || to.length === 0) return null;
  return {
    apiKey,
    to,
    from: get('SHARE_NOTIFY_FROM')?.trim() || 'CaLab shares <onboarding@resend.dev>',
    adminUrl: get('SHARE_ADMIN_URL')?.trim() || null,
  };
}

/** The email's subject and text for a share ready for review. No uploader email address. */
export function notificationText(row: ShareRow, lab: LabRow | null, adminUrl: string | null) {
  const size = formatBytes(row.declared_bytes);
  const subject = `New CaLab share: ${row.title} (${row.app}, ${size})`;
  const labText = lab
    ? `${lab.name}${lab.pi ? `, PI ${lab.pi}` : ''}${lab.institution ? `, ${lab.institution}` : ''}`
    : 'personal space';
  const lines = [
    'A new share was uploaded and is waiting for review.',
    '',
    `Title:      ${row.title}`,
    `App:        ${row.app}`,
    `Kinds:      ${row.kinds.join(', ')}`,
    `Lab:        ${labText}`,
    `Size:       ${size} in ${row.files.length} file(s)`,
    `Credit:     ${row.credit_name ?? '-'}, ${row.credit_lab ?? '-'}`,
    `Benchmark:  ${row.benchmark_ok ? 'may be used' : 'no'}`,
    `Share:      ${row.id}`,
  ];
  if (row.notes) lines.push('', `Notes: ${row.notes}`);
  if (adminUrl) lines.push('', `Review: ${adminUrl}`);
  return { subject, text: lines.join('\n') };
}

/** Send the notification through the Resend API. */
export function resendNotifier(
  cfg: NotifyConfig,
  fetchFn: typeof fetch = fetch,
): (row: ShareRow, lab: LabRow | null) => Promise<void> {
  return async (row, lab) => {
    const { subject, text } = notificationText(row, lab, cfg.adminUrl);
    const res = await fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: cfg.from, to: cfg.to, subject, text }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
    await res.body?.cancel().catch(() => {});
  };
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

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
    store: r2Store({
      accountId: r2AccountId(requireEnv('R2_ACCOUNT_ID')),
      accessKeyId: requireEnv('R2_ACCESS_KEY_ID'),
      secretAccessKey: requireEnv('R2_SECRET_ACCESS_KEY'),
      bucket: requireEnv('R2_BUCKET'),
    }),
    env: readEnv((k) => Deno.env.get(k)),
    resolveUser: supabaseResolveUser(supabase),
    notify: (() => {
      const cfg = readNotifyConfig((k) => Deno.env.get(k));
      return cfg ? resendNotifier(cfg) : undefined;
    })(),
  });
  Deno.serve(handler);
}
