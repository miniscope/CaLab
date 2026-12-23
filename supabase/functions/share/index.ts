// Supabase Edge Function: share
//
// Backend for CaLab shares (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md,
// contract in docs/superpowers/plans/2026-12-08-calab-shares.md). The only
// writer of `shares` (migration 022, via the service role) and the only holder
// of the R2 keys: browsers and solaris only ever see presigned URLs.
//
// R2 only holds a share until the lab server (solaris) has it. Solaris pulls
// every finished share, reviewed or not; pullGraceHours after it confirms a
// verified copy (ingest_done) the share's objects are deleted from R2, so a
// wrong confirmation can be undone meanwhile (supabase/README.md). Review is
// independent of the pull: an unreviewed share sits apart on solaris until it
// is approved (migration 027 has the lifecycle).
//
// Everything a client sends is checked here; the checks in the apps only give
// feedback. `create` validates the form, `meta` included, against a fixed
// schema. `finish` reads the size and the first bytes of every stored file and
// refuses a file whose content does not match its extension (CONTENT_RULES).
// Beyond those first bytes no file is decoded, and none is ever executed.
//
// POST JSON {action, ...}. Actions (client: packages/community/src/share-*.ts):
//
//   user (real, non-anonymous sign-in)
//     limits                                   -> usage and limits of the caller and the bucket
//     create            {app, kinds, title, ..., files} -> {share_id}
//     upload_start      {share_id, name}              -> multipart upload (resume), first part URLs
//     upload_parts      {share_id, name, upload_id, parts}       -> presigned part PUTs
//     upload_complete   {share_id, name, upload_id, parts}       -> {}
//     finish            {share_id}                    -> sizes checked, status uploaded
//     delete            {share_id}                    -> multiparts aborted, objects deleted
//   admin (app_metadata.role = 'admin')
//     review            {share_id, decision, note?}   -> approved / rejected (every copy deleted)
//     download_url      {share_id, name}              -> presigned GET while R2 holds the
//                                                        files (uploaders get 404: no file
//                                                        hosting, once uploaded a share can
//                                                        only be deleted)
//   solaris (x-ingest-token header, no user JWT)
//     ingest_list       {cursor?}                     -> {pull, promote, remove, next_cursor}:
//                                                        one page of `pull`, oldest first,
//                                                        at most INGEST_PAGE_BYTES of JSON;
//                                                        `cursor` (the previous answer's
//                                                        next_cursor) asks for the next.
//                                                        The first page also carries
//                                                        promote and remove, and runs the
//                                                        stale sweep and the purge
//     ingest_download_url {share_id, name}            -> presigned GET (a share in `pull`)
//     ingest_done       {share_id, reviewed}          -> backed_up_at set (the objects go
//                                                        pullGraceHours later); reviewed:
//                                                        approved -> backed_up
//     ingest_removed    {share_id}                    -> backup_removed
//
// Objects: shares/<share_id>/<file name>; the status lives in the row. Each
// login has its own storage (SHARE_USER_LIMIT_BYTES); a share is seen by its
// uploader and admins only.
//
// Every file is a multipart upload (a small one is a single part; an empty one
// is written here, without a URL): no presigned URL can create an object by
// itself, so aborting the uploads makes every handed-out URL useless. Part
// URLs live PUT_URL_EXPIRES_S. `shares.uploads` maps a file name to its
// unfinished upload id. upload_start claims it atomically
// (share_upload_claim), resumes from ListParts, upload_complete releases it.
// delete, reject and the stale sweep abort whatever ListMultipartUploads finds
// under the share's prefix plus every recorded id, and delete the objects; the
// purge on ingest_list does it all again once every URL has expired
// (`objects_purged`, migration 023). The same purge deletes a pulled share's
// objects once its grace period is over.
//
// create runs as one SQL call (share_create, migration 026) that checks every
// limit under a lock and inserts, so parallel creates cannot overshoot.
//
// Anyone can sign in, so limits come in two tiers. An account is `approved`
// once the CaLab team has approved one of its shares (admins always are);
// until then it is `new`: a small storage and one open share, and all accounts
// without an approved share together hold at most SHARE_NEW_POOL_BYTES. A create that takes
// the bucket, or the new accounts' pool, past a share of its cap
// (USAGE_ALERT_SHARES) mails the team.
//
// The handler is built from injected deps (createHandler) so tests run it
// against in-memory fakes; the Deno.serve wiring at the bottom plugs in
// supabase-js and an aws4fetch R2 client.

import { createHash } from 'node:crypto';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.103.3';
import { AwsClient } from 'npm:aws4fetch@1.0.20';

// ---------------------------------------------------------------------------
// Types and constants
// ---------------------------------------------------------------------------

export type ShareStatus =
  'uploading' | 'uploaded' | 'approved' | 'rejected' | 'backed_up' | 'deleted';
export type ShareApp = 'cala' | 'cabana' | 'cadecon' | 'catune' | 'general';
export type ShareKind = 'raw-imaging' | 'behavior' | 'traces' | 'results' | 'other';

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
  /** The agree-to-the-terms box; null only on v1 shares (agreed in the rights box). */
  terms_accepted: true | null;
  /** Required on create; null only on rows made before credit was required. */
  credit_name: string | null;
  credit_lab: string | null;
  contact_ok: boolean;
  /** The sharing terms agreed to (SHARE_TERMS_VERSION at create time). */
  terms_version: string;
  status: ShareStatus;
}

export interface ShareRow extends NewShare {
  id: string;
  review_note: string | null;
  /** False while solaris may hold, or be fetching, a copy of this deleted / rejected share. */
  backup_removed: boolean;
  /** Unfinished multipart uploads: file name -> upload id. */
  uploads: Record<string, string>;
  /**
   * R2 holds nothing of this share: the purge ran, after the grace period of
   * a pulled share or for a deleted / rejected one.
   */
  objects_purged: boolean;
  created_at: string;
  updated_at: string;
  uploaded_at: string | null;
  reviewed_at: string | null;
  /** When solaris confirmed a verified copy; null while the files are in R2 only. */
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
  objects_purged?: boolean;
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

/** An object in the bucket: its key and its size in bytes. */
export interface StoredObject {
  key: string;
  size: number;
}

/** A pull-pending share as ingest_list hands it out. */
export type PullRow = Pick<ShareRow, 'id' | 'user_id' | 'status' | 'files'> & {
  uploaded_at: string;
};

/** Where a page of the pull list ended: the `uploaded_at` and id of its last share. */
export interface PullCursor {
  uploadedAt: string;
  id: string;
}

export interface CompletedPart {
  part: number;
  etag: string;
}

/** A stored object's size in bytes and its first bytes. */
export interface StoredHead {
  size: number;
  head: Uint8Array;
}

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;
const TiB = 1024 * GiB;

export const SHARE_MAX_BYTES = 500 * GiB;
export const SHARE_USER_LIMIT_BYTES = 500 * GiB;
export const SHARE_MAX_OPEN_PER_USER = 3;
/** Bytes R2 may hold at once: the shares solaris has not pulled yet. */
export const SHARE_GLOBAL_CAP_BYTES = 1 * TiB;
/** Storage of an account before the team approved one of its shares. */
export const SHARE_NEW_USER_LIMIT_BYTES = 25 * GiB;
/** Open shares of such an account. */
export const SHARE_NEW_USER_MAX_OPEN = 1;
/** Bytes all such accounts may hold together. */
export const SHARE_NEW_POOL_BYTES = 250 * GiB;
/** Shares of a cap, in (0, 1]: a create that takes usage past one mails the team. */
export const USAGE_ALERT_SHARES = [0.5, 0.8];
export const SHARE_STALE_HOURS = 48;
/** A share still `uploading` this long after create is deleted, active or not. */
export const SHARE_UPLOAD_DEADLINE_HOURS = 168;
/** A share `uploading` this long after create with no byte in R2 is deleted, hours. */
export const SHARE_EMPTY_UPLOAD_HOURS = 2;
/** R2 keeps a pulled share's objects this long after ingest_done, hours. */
export const SHARE_PULL_GRACE_HOURS = 72;
/** Shares one user may create in 24 h (any status, deleted ones too). */
export const SHARE_MAX_CREATES_PER_DAY = 10;
/**
 * The sharing terms in force (packages/community SHARE_TERMS_VERSION holds the
 * same value). `create` refuses any other version, so a stale page reloads.
 */
export const SHARE_TERMS_VERSION = '2026-12-v2';

/** Fixed multipart part size (the last part is smaller). */
export const PART_SIZE = 64 * MiB;
/** S3 allows at most 10000 parts per upload. */
export const MAX_PARTS = 10000;
export const MAX_FILE_BYTES = PART_SIZE * MAX_PARTS;
export const MAX_PARTS_PER_CALL = 100;
export const MAX_FILES = 10000;
export const MAX_META_BYTES = 16 * KiB;
/** Longest short answer in `meta` (a name, a label), characters. */
export const META_TEXT_MAX = 200;
/** Longest long answer in `meta` (task details, analysis settings), characters. */
export const META_LONG_TEXT_MAX = 4000;
/** Bytes read from the start of a stored file to check its content (CONTENT_RULES). */
export const SNIFF_BYTES = 4096;
/** Lifetime of a part PUT URL (the client re-signs before expiry). */
export const PUT_URL_EXPIRES_S = 15 * 60;
/** Lifetime of a download (GET) URL. */
export const GET_URL_EXPIRES_S = 3600;
/**
 * The follow-up purge waits this long after delete / reject, so every URL
 * handed out before is expired (plus slack for a PUT still in flight).
 */
export const PURGE_AFTER_MS = (PUT_URL_EXPIRES_S + 10 * 60) * 1000;

/**
 * Pseudo upload id for a file whose object is already fully stored: upload_start
 * answers it with every part done, upload_complete accepts it as a no-op.
 */
export const STORED_UPLOAD_ID = 'stored';

/** Statuses counted against the open-shares limit per user. */
export const OPEN_STATUSES: ShareStatus[] = ['uploading', 'uploaded'];
/** Statuses whose files can be downloaded (by admins), while R2 holds them. */
export const DOWNLOADABLE_STATUSES: ShareStatus[] = ['uploaded', 'approved', 'backed_up'];
/** Statuses solaris pulls: every finished share, reviewed or not. */
export const PULL_STATUSES: ShareStatus[] = ['uploaded', 'approved'];
/** Statuses of a share solaris may hold (after its pull). */
export const PULLED_STATUSES: ShareStatus[] = ['uploaded', 'approved', 'backed_up'];
/**
 * A finished share still in R2 after this many hours means the pull is not
 * running: the next review mail says so.
 */
export const PULL_OVERDUE_HOURS = 24;

/** Largest request body accepted (a 10000-file list is ~3 MB at most). */
const MAX_BODY_BYTES = 4 * MiB;
/** Parallel object-store requests in finish / delete. */
const STORE_CONCURRENCY = 16;
/** Idle or overdue uploads deleted per call (bounds the work of one request). */
const STALE_PER_CALL = 50;
/** Shares the purge takes up per ingest_list call. */
const PURGE_PER_CALL = 100;
/**
 * Time one request spends on the stale sweep, and again on the purge, ms. What
 * is left when it runs out is taken up by a later call, so ingest_list answers
 * well inside the edge runtime's limit however much there is to clean up.
 */
const CLEANUP_BUDGET_MS = 10_000;
/** `uploading` shares the empty-upload sweep reads per query. */
const EMPTY_SCAN_PAGE = 200;
/**
 * Recorded uploads of one share whose parts the empty-upload sweep looks at.
 * The apps keep a handful unfinished at a time; a share with more is judged on
 * these, so recording thousands of empty uploads does not keep it.
 */
const EMPTY_CHECK_UPLOADS = 64;
/** Shares whose "holds bytes" verdict one instance remembers. */
const HOLDS_BYTES_CACHE = 10_000;
/** Keys per DeleteObjects request (the S3 maximum). */
export const DELETE_BATCH = 1000;
/**
 * JSON bytes of `pull` in one ingest_list answer (a page always holds one
 * share, so an answer stays below this plus MAX_BODY_BYTES): far below the
 * 32 MiB the pull script accepts.
 */
export const INGEST_PAGE_BYTES = 8 * MiB;
/** Pull-pending shares read per query while a page fills (each row holds its file list). */
const PULL_FETCH = 8;
/** Most shares in `promote` and in `remove` of one ingest_list answer. */
const INGEST_SIDE_LIST_MAX = 1000;
/** An R2 request is given up after this long, ms (CompleteMultipartUpload has no limit). */
export const R2_REQUEST_TIMEOUT_MS = 30_000;
/** Part URLs upload_start signs up front (a small file is one part: no upload_parts call). */
export const INLINE_PART_URLS = 4;
const HOUR_MS = 3_600_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/i;
/**
 * 1..200 of [A-Za-z0-9._ -], the first a letter or digit: a name is never
 * hidden, never reads as a command-line option, and never starts with a space.
 */
export const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,199}$/;
/**
 * A name a stored share may hold: 1..200 of [A-Za-z0-9._ -], not starting with
 * a dot. A contract of its own, wider than FILE_NAME (which a name must meet
 * to be uploaded): a stored share keeps its names, so reading one never
 * depends on the upload rule. No slash, quote or backslash: one path segment,
 * safe in a quoted header value.
 */
export const STORED_FILE_NAME = /^(?!\.)[A-Za-z0-9._ -]{1,200}$/;
/** ETags and upload ids: printable ASCII. */
const TOKEN = /^[\x21-\x7e]+$/;

export const APPS: ShareApp[] = ['cala', 'cabana', 'cadecon', 'catune', 'general'];
export const KINDS: ShareKind[] = ['raw-imaging', 'behavior', 'traces', 'results', 'other'];

const DATA_EXTENSIONS = ['.npz', '.npy', '.h5', '.nwb', '.csv', '.json', '.zip'];

/** Accepted file extensions per kind (lower case). */
export const KIND_EXTENSIONS: Record<ShareKind, string[]> = {
  'raw-imaging': ['.avi', '.tif', '.tiff', '.mkv', '.calaraw.gz'],
  behavior: [
    '.csv',
    '.h5',
    '.tsv',
    '.boris',
    '.slp',
    '.mat',
    '.npy',
    '.nwb',
    '.mp4',
    '.avi',
    '.mov',
  ],
  traces: DATA_EXTENSIONS,
  results: DATA_EXTENSIONS,
  other: ['.txt', '.md', '.mat', '.nwb', '.h5'],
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

/** `new` until the CaLab team has approved one of the account's shares. */
export type ShareTier = 'new' | 'approved';

/** The limits of an account that is not approved yet. */
export interface NewAccountLimits {
  maxOpen: number;
  userLimitBytes: number;
  /** Bytes all new accounts may hold together. */
  poolBytes: number;
}

/** The limits `createShare` checks, from the function's env. */
export interface CreateLimits {
  maxOpen: number;
  userLimitBytes: number;
  globalCapBytes: number;
  maxCreatesPerDay: number;
  /** Applied while the account is new; null: the full limits whatever the account (admins). */
  newAccount: NewAccountLimits | null;
}

/**
 * A created share's id with the bytes held after it (`total`: every share;
 * `newTotal`: the new accounts' shares, null for an approved account), or the
 * limit that refused it.
 */
export type CreateOutcome =
  | { id: string; tier: ShareTier; total: number; newTotal: number | null }
  | { reason: 'open'; open: number; tier: ShareTier }
  | { reason: 'daily'; count: number }
  | { reason: 'user'; used: number; tier: ShareTier }
  | { reason: 'pool' }
  | { reason: 'global' };

/** Usage that passed `share` of `cap`: the whole bucket, or the new accounts' pool. */
export interface UsageAlert {
  scope: 'bucket' | 'new-accounts';
  /** The share of the cap that was passed, in (0, 1]. */
  share: number;
  used: number;
  cap: number;
}

export interface ShareDb {
  /**
   * Check every limit and insert, atomically (one lock for all creates):
   * open shares < maxOpen, shares created in the last 24 h < maxCreatesPerDay,
   * user usage + declared <= userLimitBytes, total + declared <= globalCapBytes.
   * For an account that is not approved, `newAccount` gives maxOpen and
   * userLimitBytes, and the new accounts' usage + declared <= poolBytes.
   */
  createShare(row: NewShare, limits: CreateLimits): Promise<CreateOutcome>;
  /** True once one of the user's shares is approved or backed up. */
  isApproved(userId: string): Promise<boolean>;
  /** declared_bytes of the shares, not rejected or deleted, of accounts that are not approved. */
  newAccountsUsage(): Promise<number>;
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
  /** declared_bytes of a user's shares not rejected or deleted. */
  userUsage(userId: string): Promise<number>;
  /** declared_bytes of the shares, not rejected or deleted, that solaris has not pulled yet. */
  totalUsage(): Promise<number>;
  /**
   * declared_bytes of the pulled shares (PULLED_STATUSES, backed_up_at set)
   * whose objects R2 still holds (`objects_purged` false): the grace period.
   * With totalUsage, the bytes R2 holds.
   */
  graceUsage(): Promise<number>;
  /**
   * `uploading` shares last updated before `idleBefore` or created before
   * `createdBefore` (of one user, or all), at most `limit`.
   */
  listStale(
    idleBefore: string,
    createdBefore: string,
    userId: string | null,
    limit: number,
  ): Promise<Pick<ShareRow, 'id' | 'created_at'>[]>;
  /**
   * `uploading` shares created before `createdBefore` (of one user, or all),
   * oldest first by created_at then id: at most `limit`, skipping `offset`.
   */
  listUploadingBefore(
    createdBefore: string,
    userId: string | null,
    offset: number,
    limit: number,
  ): Promise<Pick<ShareRow, 'id'>[]>;
  /**
   * Shares whose objects may still be in R2 (`objects_purged` false): `deleted`
   * before `before` (deleted_at), `rejected` before `before` (reviewed_at), or
   * pulled before `pulledBefore` (backed_up_at, PULLED_STATUSES); oldest first.
   */
  listPurgePending(
    before: string,
    pulledBefore: string,
    limit: number,
  ): Promise<Pick<ShareRow, 'id'>[]>;
  /**
   * PULL_STATUSES shares solaris does not hold yet (backed_up_at null), oldest
   * upload first (uploaded_at, then id), after `after` (null: from the
   * oldest); at most `limit`.
   */
  listPullPending(after: PullCursor | null, limit: number): Promise<PullRow[]>;
  /** Pull-pending shares uploaded before `before`. */
  countPullOverdue(before: string): Promise<number>;
  /**
   * `approved` shares solaris holds (backed_up_at set) and has yet to file as
   * reviewed, oldest review first; at most `limit`.
   */
  listPromotePending(limit: number): Promise<Pick<ShareRow, 'id' | 'user_id'>[]>;
  /**
   * `deleted` and `rejected` shares whose solaris copy is not confirmed
   * removed, least recently updated first; at most `limit`.
   */
  listRemovalPending(limit: number): Promise<Pick<ShareRow, 'id' | 'user_id'>[]>;
}

export interface ObjectStore {
  presign(
    method: 'GET' | 'PUT',
    key: string,
    opts: { expiresIn: number; contentLength?: number; query?: Record<string, string> },
  ): Promise<PresignedRequest>;
  /** Size in bytes, or null when the object does not exist. */
  head(key: string): Promise<number | null>;
  /** Size and the first `bytes` bytes (fewer for a shorter object), or null when it does not exist. */
  peek(key: string, bytes: number): Promise<StoredHead | null>;
  /** Idempotent: deleting a missing object is not an error. */
  delete(key: string): Promise<void>;
  /** Delete up to DELETE_BATCH objects; idempotent like `delete`. Throws if one could not be deleted. */
  deleteMany(keys: string[]): Promise<void>;
  /** Every object whose key starts with `prefix`. */
  listObjects(prefix: string): Promise<StoredObject[]>;
  /** Store an empty object (a declared 0-byte file; no URL is handed out for it). */
  putEmpty(key: string): Promise<void>;
  createMultipart(key: string): Promise<string>;
  /**
   * Parts stored so far (with `max`: the first `max` at most, lowest part
   * numbers first), or null when the upload does not exist (any more).
   */
  listParts(key: string, uploadId: string, max?: number): Promise<StoredPart[] | null>;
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
  userLimitBytes: number;
  maxOpenPerUser: number;
  globalCapBytes: number;
  /** Storage and open shares of an account that is not approved yet. */
  newUserLimitBytes: number;
  newMaxOpenPerUser: number;
  /** Bytes all accounts that are not approved may hold together. */
  newPoolBytes: number;
  /** An upload still `uploading` this many hours after its last activity is deleted. */
  staleUploadHours: number;
  /** ... and this many hours after create, whatever its activity. */
  uploadDeadlineHours: number;
  /** ... and this many hours after create if R2 holds no byte of it by then. */
  emptyUploadHours: number;
  /** Hours R2 keeps a pulled share's objects after ingest_done. */
  pullGraceHours: number;
  /** Shares one user may create in 24 h. */
  maxCreatesPerDay: number;
}

export interface ShareDeps {
  db: ShareDb;
  store: ObjectStore;
  env: ShareEnv;
  resolveUser(authHeader: string | null): Promise<ShareUser | null>;
  /** Current time, ms since the epoch (tests pin it). Default `Date.now`. */
  now?: () => number;
  /**
   * Tell the CaLab team a share is ready for review (absent: no notification).
   * `pullOverdue`: other finished shares still in R2 after PULL_OVERDUE_HOURS.
   */
  notify?: (row: ShareRow, pullOverdue: number) => Promise<void>;
  /** Tell the CaLab team that usage passed an alert threshold (absent: no alert). */
  alert?: (alert: UsageAlert) => Promise<void>;
}

function positiveIntEnv(v: string | undefined, fallback: number): number {
  if (v === undefined || v.trim() === '') return fallback;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/** Read the config from environment variables (see supabase/README.md). */
export function readEnv(get: (k: string) => string | undefined): ShareEnv {
  // The function's own token; INGEST_TOKEN (shared with `donation`) only when
  // none is set. A token that is set but too short never falls back.
  const own = get('SHARE_INGEST_TOKEN')?.trim() ?? '';
  const token = own !== '' ? own : (get('INGEST_TOKEN')?.trim() ?? '');
  return {
    extraOrigins: (get('SHARE_EXTRA_ORIGINS') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
    // A short token is as good as none: ingest stays disabled.
    ingestToken: token.length >= 32 ? token : null,
    maxBytes: positiveIntEnv(get('SHARE_MAX_BYTES'), SHARE_MAX_BYTES),
    userLimitBytes: positiveIntEnv(get('SHARE_USER_LIMIT_BYTES'), SHARE_USER_LIMIT_BYTES),
    maxOpenPerUser: positiveIntEnv(get('SHARE_MAX_OPEN_PER_USER'), SHARE_MAX_OPEN_PER_USER),
    globalCapBytes: positiveIntEnv(get('SHARE_GLOBAL_CAP_BYTES'), SHARE_GLOBAL_CAP_BYTES),
    newUserLimitBytes: positiveIntEnv(
      get('SHARE_NEW_USER_LIMIT_BYTES'),
      SHARE_NEW_USER_LIMIT_BYTES,
    ),
    newMaxOpenPerUser: positiveIntEnv(get('SHARE_NEW_USER_MAX_OPEN'), SHARE_NEW_USER_MAX_OPEN),
    newPoolBytes: positiveIntEnv(get('SHARE_NEW_POOL_BYTES'), SHARE_NEW_POOL_BYTES),
    staleUploadHours: positiveIntEnv(get('SHARE_STALE_HOURS'), SHARE_STALE_HOURS),
    uploadDeadlineHours: positiveIntEnv(
      get('SHARE_UPLOAD_DEADLINE_HOURS'),
      SHARE_UPLOAD_DEADLINE_HOURS,
    ),
    emptyUploadHours: positiveIntEnv(get('SHARE_EMPTY_UPLOAD_HOURS'), SHARE_EMPTY_UPLOAD_HOURS),
    pullGraceHours: positiveIntEnv(get('SHARE_PULL_GRACE_HOURS'), SHARE_PULL_GRACE_HOURS),
    maxCreatesPerDay: positiveIntEnv(get('SHARE_MAX_CREATES_PER_DAY'), SHARE_MAX_CREATES_PER_DAY),
  };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

/**
 * Origins allowed to call this function: the deployed sites only. Other
 * origins (a preview deploy, or localhost for a function served locally)
 * come from `SHARE_EXTRA_ORIGINS`.
 */
const DEFAULT_ALLOWED_ORIGINS = [
  'https://miniscope.github.io',
  'https://calab.miniscope.org',
  'https://dev.calab.miniscope.org',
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

/**
 * One line of text: tabs, newlines and other whitespace control characters
 * become spaces, every other control character (C0, DEL, C1) is dropped.
 */
export function singleLine(s: string): string {
  return s.replace(/[\t\n\v\f\r\x85]/g, ' ').replace(/\p{Cc}/gu, '');
}

/** A title (also the email subject): one line, runs of whitespace collapsed. */
export function cleanTitle(s: string): string {
  return singleLine(s).replace(/\s+/g, ' ').trim();
}

/** Free text: CRLF / CR become \n, tabs a space, every other control character but \n dropped. */
export function multiLine(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[^\P{Cc}\n]/gu, '');
}

function requiredText(b: Body, key: string, max: number, clean: (s: string) => string): string {
  const v = b[key];
  const t = typeof v === 'string' ? clean(v).trim() : '';
  if (t.length === 0) return fail(400, `${key} is required`);
  if (t.length > max) fail(400, `${key} is longer than ${max} characters`);
  return t;
}

/** Credit for the share (`credit_name`, `credit_lab`): required, trimmed, with a plain message. */
function creditText(b: Body, key: string, what: string, max: number): string {
  const v = b[key];
  if (v !== undefined && v !== null && typeof v !== 'string') fail(400, `${key} must be text`);
  const t = typeof v === 'string' ? singleLine(v).trim() : '';
  if (t.length === 0) fail(400, `${key} is required: ${what}, for credit`);
  if (t.length > max) fail(400, `${key} is longer than ${max} characters`);
  return t;
}

function optionalText(b: Body, key: string, max: number): string | null {
  const v = b[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') return fail(400, `${key} must be text`);
  const t = multiLine(v).trim();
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

/**
 * The largest of USAGE_ALERT_SHARES that usage passed going from `before` to
 * `after` bytes of `cap` (below it before, at or above it after), or null.
 */
export function passedShare(before: number, after: number, cap: number): number | null {
  const passed = USAGE_ALERT_SHARES.filter((t) => before < t * cap && after >= t * cap);
  return passed.length > 0 ? Math.max(...passed) : null;
}

/** Whether `name` is an accepted file of `kind` (extension or whole-name allow-list). */
export function fileAllowed(name: string, kind: ShareKind): boolean {
  const lower = name.toLowerCase();
  // Whole names also match at the end of a folder path (`M1__day3__timeStamps.csv`).
  if (KIND_NAMES[kind]?.some((n) => lower === n || lower.endsWith(`_${n}`))) return true;
  return KIND_EXTENSIONS[kind].some((ext) => lower.length > ext.length && lower.endsWith(ext));
}

/** A file name: 1..200 of [A-Za-z0-9._ -], the first a letter or digit. */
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
 * share's kinds, each of those with at least one file) and the extension
 * allow-list. Returns them and their total.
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
        `file name ${JSON.stringify(name)} is not allowed: use 1-200 letters, digits, dots, dashes, underscores or spaces, starting with a letter or digit`,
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
  for (const k of kinds) {
    if (!files.some((f) => f.kind === k)) fail(400, `kind ${k} is listed but no file has it`);
  }
  if (total > maxBytes) {
    fail(
      413,
      `the share is ${formatBytes(total)}, above the ${formatBytes(maxBytes)} per-share limit`,
    );
  }
  return { files, total };
}

/** The sections of the Storage form (`meta.data_types`). */
export const DATA_TYPES = ['raw', 'behavior', 'analyzed'];
/** What was extracted from the behavior video (`meta.behavior_measures`); as in `@calab/community`. */
export const BEHAVIOR_MEASURES = [
  'position',
  'speed',
  'head direction',
  'pose keypoints',
  'behavior labels',
  'behavioral syllables',
  'trial events',
  'video only',
];

type MetaRule =
  | { type: 'text'; max: number; clean: (s: string) => string }
  /** A finite number in [min, max]; `open`: min itself is excluded. */
  | { type: 'number'; min: number; max: number; open?: boolean; integer?: boolean }
  | { type: 'bool' }
  | { type: 'choices'; of: readonly string[] };

const shortText = (max = META_TEXT_MAX): MetaRule => ({ type: 'text', max, clean: singleLine });
const longText: MetaRule = { type: 'text', max: META_LONG_TEXT_MAX, clean: multiLine };
const yesNo: MetaRule = { type: 'bool' };
const int = (min: number, max: number): MetaRule => ({ type: 'number', min, max, integer: true });

/**
 * Every field `meta` may hold: the Storage form's sections and cala's in-app
 * share (the recording's facts). Any other key is refused.
 */
export const META_RULES: Record<string, MetaRule> = {
  data_types: { type: 'choices', of: DATA_TYPES },
  // Raw imaging
  indicator: shortText(),
  species: shortText(),
  brain_region: shortText(),
  scope: shortText(),
  fps: { type: 'number', min: 0, max: 1000, open: true },
  pixel_size_um: { type: 'number', min: 0, max: 100, open: true },
  depth_um: { type: 'number', min: 0, max: 10000 },
  preparation: shortText(),
  expression: shortText(),
  led_power: shortText(),
  gain: shortText(),
  animal_id: shortText(),
  session_label: shortText(),
  ephys_simultaneous: yesNo,
  // Behavior
  behavior: shortText(),
  behavior_measures: { type: 'choices', of: BEHAVIOR_MEASURES },
  task: shortText(),
  annotation_tool: shortText(),
  task_details: longText,
  timestamps_synced: yesNo,
  // Analyzed data
  analysis_tool: shortText(),
  analysis_settings: longText,
  deconvolved: yesNo,
  deconvolution_method: shortText(),
  curated: yesNo,
  // cala's in-app share: the recording's facts
  width: int(1, 16384),
  height: int(1, 16384),
  n_frames: int(1, 2147483647),
  bytes_per_pixel: int(1, 2),
  cala_version: shortText(64),
  dataset_hash: shortText(128),
};

/** What a raw-imaging share must say about the recording. */
export const RAW_REQUIRED = ['indicator', 'species', 'brain_region', 'scope', 'fps'];

function metaValue(key: string, rule: MetaRule, v: unknown): unknown {
  switch (rule.type) {
    case 'text': {
      if (typeof v !== 'string') return fail(400, `meta.${key} must be text`);
      const t = rule.clean(v).trim();
      if (t.length > rule.max) fail(400, `meta.${key} is longer than ${rule.max} characters`);
      return t.length === 0 ? undefined : t;
    }
    case 'number': {
      const ok =
        typeof v === 'number' &&
        Number.isFinite(v) &&
        (rule.open ? v > rule.min : v >= rule.min) &&
        v <= rule.max &&
        (!rule.integer || Number.isInteger(v));
      if (!ok) {
        const range = `${rule.open ? '(' : '['}${rule.min}, ${rule.max}]`;
        fail(400, `meta.${key} must be ${rule.integer ? 'an integer' : 'a number'} in ${range}`);
      }
      return v;
    }
    case 'bool':
      if (typeof v !== 'boolean') fail(400, `meta.${key} must be true or false`);
      return v;
    case 'choices': {
      const ok =
        Array.isArray(v) &&
        v.every((t) => typeof t === 'string' && rule.of.includes(t)) &&
        new Set(v).size === v.length;
      if (!ok) fail(400, `meta.${key} must list each of ${rule.of.join(', ')} at most once`);
      return v;
    }
  }
}

/**
 * Validate `meta` against META_RULES: known keys only, each of its type and
 * range. Text is cleaned and trimmed; null and empty answers are dropped. A
 * share with raw imaging (a `raw-imaging` file, or `raw` in `data_types`)
 * must give RAW_REQUIRED. Returns the meta to store.
 */
export function validateMeta(raw: unknown, kinds: ShareKind[]): Record<string, unknown> {
  if (raw === undefined || raw === null) raw = {};
  if (!isObject(raw)) return fail(400, 'meta must be an object');
  if (new TextEncoder().encode(JSON.stringify(raw)).length > MAX_META_BYTES) {
    fail(413, `meta is larger than ${MAX_META_BYTES / KiB} kB`);
  }
  const meta: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(raw)) {
    const rule = Object.hasOwn(META_RULES, key) ? META_RULES[key] : undefined;
    if (!rule) return fail(400, `meta.${key} is not a known field`);
    if (v === undefined || v === null) continue;
    const value = metaValue(key, rule, v);
    if (value !== undefined) meta[key] = value;
  }
  const dataTypes = (meta.data_types as string[] | undefined) ?? [];
  if (kinds.includes('raw-imaging') || dataTypes.includes('raw')) {
    for (const key of RAW_REQUIRED) {
      if (meta[key] === undefined) fail(400, `meta.${key} is required for raw imaging`);
    }
  }
  return meta;
}

const CREATE_KEYS = new Set([
  'action',
  'app',
  'kinds',
  'title',
  'notes',
  'meta',
  'files',
  'benchmark_ok',
  'rights_attested',
  'protocol_attested',
  'terms_accepted',
  'credit_name',
  'credit_lab',
  'contact_ok',
  'terms_version',
]);

/** Validate a `create` request (everything but the limits). */
export function validateCreate(
  body: Body,
  maxBytes: number,
): Omit<NewShare, 'user_id' | 'uploader_email' | 'status'> {
  for (const key of Object.keys(body)) {
    if (!CREATE_KEYS.has(key)) fail(400, `${key} is not a known field`);
  }
  if (typeof body.app !== 'string' || !APPS.includes(body.app as ShareApp)) {
    fail(400, `app must be one of ${APPS.join(', ')}`);
  }
  const kinds = validateKinds(body.kinds);
  const meta = validateMeta(body.meta, kinds);
  if (body.rights_attested !== true) fail(400, 'rights_attested must be true');
  if (body.protocol_attested !== true) fail(400, 'protocol_attested must be true');
  if (body.terms_accepted !== true)
    fail(400, 'terms_accepted must be true: agree to the sharing terms');
  if (body.terms_version !== SHARE_TERMS_VERSION) {
    fail(400, 'please reload: the sharing terms changed');
  }

  const { files, total } = validateFiles(body.files, kinds, maxBytes);
  return {
    app: body.app as ShareApp,
    kinds,
    title: requiredText(body, 'title', 200, cleanTitle),
    notes: optionalText(body, 'notes', 4000),
    meta,
    files,
    declared_bytes: total,
    benchmark_ok: requiredBool(body, 'benchmark_ok'),
    rights_attested: true,
    protocol_attested: true,
    terms_accepted: true,
    credit_name: creditText(body, 'credit_name', 'your name', 120),
    credit_lab: creditText(body, 'credit_lab', 'the name of your lab', 200),
    contact_ok: requiredBool(body, 'contact_ok'),
    terms_version: SHARE_TERMS_VERSION,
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
// File content
// ---------------------------------------------------------------------------

/** True if `b` holds `sig` (text as its char codes) at `offset`. */
function hasBytes(b: Uint8Array, offset: number, sig: string | number[]): boolean {
  const want = typeof sig === 'string' ? Array.from(sig, (c) => c.charCodeAt(0)) : sig;
  return b.length >= offset + want.length && want.every((v, i) => b[offset + i] === v);
}

const HDF5_SIGNATURE = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];
/** HDF5 puts its signature at 0 or, after a user block, at 512, 1024, 2048, ... */
const isHdf5 = (b: Uint8Array): boolean =>
  [0, 512, 1024, 2048].some((offset) => hasBytes(b, offset, HDF5_SIGNATURE));

/** Text: no NUL byte, or UTF-16 with a byte order mark. */
const isText = (b: Uint8Array): boolean =>
  hasBytes(b, 0, [0xff, 0xfe]) || hasBytes(b, 0, [0xfe, 0xff]) || !b.includes(0);

/** Text whose first character (after a UTF-8 BOM and whitespace) opens an object or array. */
function isJson(b: Uint8Array): boolean {
  if (b.includes(0)) return false;
  let i = hasBytes(b, 0, [0xef, 0xbb, 0xbf]) ? 3 : 0;
  while (i < b.length && [0x20, 0x09, 0x0a, 0x0d].includes(b[i])) i++;
  return b[i] === 0x7b || b[i] === 0x5b;
}

/** ISO base media boxes an MP4 can start with. */
const MP4_FIRST_BOXES = ['ftyp', 'styp', 'moov', 'mdat', 'free', 'skip', 'wide'];
/** Atoms a QuickTime movie can start with: those of MP4 and the preview atom. */
const MOV_FIRST_BOXES = [...MP4_FIRST_BOXES, 'pnot'];

/** Why the first bytes are not a zip archive the team can open, or null. */
function zipProblem(b: Uint8Array): string | null {
  // An archive without entries starts with its end record.
  if (hasBytes(b, 0, 'PK\x05\x06')) return null;
  if (!hasBytes(b, 0, 'PK\x03\x04')) return 'is not a zip archive';
  // General purpose flag bit 0 of the first entry: encrypted.
  if (b.length > 6 && (b[6] & 1) === 1) return 'is password protected; share it without a password';
  return null;
}

const expect =
  (what: string, ok: (b: Uint8Array) => boolean) =>
  (b: Uint8Array): string | null =>
    ok(b) ? null : `is not ${what}`;

/**
 * What the first SNIFF_BYTES of a stored file must look like, by file name
 * ending (lower case): each rule returns why the content is refused, or null.
 * Every accepted extension has a rule (a test asserts this). A matching start
 * does not make a file safe to open: it keeps out content that is plainly
 * something else than its name says.
 */
export const CONTENT_RULES: [ending: string, problem: (head: Uint8Array) => string | null][] = [
  ['.calaraw.gz', expect('a gzip file', (b) => hasBytes(b, 0, [0x1f, 0x8b]))],
  ['.avi', expect('an AVI video', (b) => hasBytes(b, 0, 'RIFF') && hasBytes(b, 8, 'AVI '))],
  ['.tif', expect('a TIFF image', isTiff)],
  ['.tiff', expect('a TIFF image', isTiff)],
  ['.mkv', expect('a Matroska video', (b) => hasBytes(b, 0, [0x1a, 0x45, 0xdf, 0xa3]))],
  ['.mp4', expect('an MP4 video', (b) => MP4_FIRST_BOXES.some((box) => hasBytes(b, 4, box)))],
  ['.npy', expect('a NumPy array', (b) => hasBytes(b, 0, '\x93NUMPY'))],
  ['.npz', zipProblem],
  ['.zip', zipProblem],
  ['.mov', expect('a QuickTime video', (b) => MOV_FIRST_BOXES.some((box) => hasBytes(b, 4, box)))],
  ['.h5', expect('an HDF5 file', isHdf5)],
  ['.nwb', expect('an HDF5 file', isHdf5)],
  ['.slp', expect('a SLEAP file (HDF5)', isHdf5)],
  // MAT-file level 5 and 7.3 both open with a text header; 7.3 is HDF5 from byte 512.
  ['.mat', expect('a MAT-file (version 5 or 7.3)', (b) => hasBytes(b, 0, 'MATLAB ') || isHdf5(b))],
  ['.json', expect('a JSON file', isJson)],
  ['.boris', expect('a BORIS project (JSON)', isJson)],
  ['.csv', expect('a text file', isText)],
  ['.tsv', expect('a text file', isText)],
  ['.txt', expect('a text file', isText)],
  ['.md', expect('a text file', isText)],
];

/** Classic TIFF (42) or BigTIFF (43), little or big endian. */
function isTiff(b: Uint8Array): boolean {
  return ['II*\0', 'MM\0*', 'II+\0', 'MM\0+'].some((sig) => hasBytes(b, 0, sig));
}

/**
 * Why a stored file is refused for its content, or null: `head` is its first
 * SNIFF_BYTES (all of a shorter file).
 */
export function contentProblem(name: string, head: Uint8Array): string | null {
  const lower = name.toLowerCase();
  const rule = CONTENT_RULES.find(([ending]) => lower.endsWith(ending));
  const problem = rule ? rule[1](head) : null;
  return problem === null ? null : `${name} ${problem}`;
}

// ---------------------------------------------------------------------------
// Multipart arithmetic
// ---------------------------------------------------------------------------

/** Parts of a file's multipart upload: 1 for any file up to PART_SIZE, 0 for an empty one. */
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

/**
 * Signed query of a download URL: the browser saves the file (never renders
 * it, e.g. uploaded HTML) under its declared name. STORED_FILE_NAME allows no
 * quote or backslash, so the quoted filename is safe (RFC 6266).
 */
export function downloadQuery(name: string): Record<string, string> {
  if (!STORED_FILE_NAME.test(name)) throw new Error(`not a share file name: ${name}`);
  return {
    'response-content-disposition': `attachment; filename="${name}"`,
    'response-content-type': 'application/octet-stream',
  };
}

/** The first `max` bytes of a response body (all of a shorter one); the rest is not read. */
export async function readPrefix(res: Response, max: number): Promise<Uint8Array> {
  const out = new Uint8Array(max);
  let size = 0;
  const reader = res.body?.getReader();
  while (reader && size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    const take = value.subarray(0, max - size);
    out.set(take, size);
    size += take.byteLength;
  }
  await reader?.cancel().catch(() => {});
  return out.subarray(0, size);
}

/** Read a request body as text, refusing more than `max` bytes without reading them all. */
export async function readBodyCapped(req: Request, max: number): Promise<string> {
  const declared = req.headers.get('content-length');
  if (declared !== null && Number(declared) > max) fail(413, 'request body too large');
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      fail(413, 'request body too large');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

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
  'create',
  'upload_start',
  'upload_parts',
  'upload_complete',
  'finish',
  'download_url',
  'delete',
]);
const ADMIN_ACTIONS = new Set(['review']);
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

  /** Uploader or admin; others get 404. */
  async function loadVisible(body: Body, user: ShareUser): Promise<ShareRow> {
    const row = await load(body);
    if (row.user_id !== user.id && !user.isAdmin) return fail(404, 'share not found');
    return row;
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

  // ── object cleanup ───────────────────────────────────────────────────────

  const logError = (what: string, e: unknown) =>
    console.error(`share: ${what}:`, e instanceof Error ? e.message : e);

  /**
   * `fn` over `items`, `size` at a time. False if `until` (ms since the epoch)
   * passed before every batch was started.
   */
  async function inBatches<T>(
    items: T[],
    size: number,
    until: number,
    fn: (batch: T[]) => Promise<unknown>,
  ): Promise<boolean> {
    for (let i = 0; i < items.length; i += size) {
      if (now() >= until) return false;
      await fn(items.slice(i, i + size));
    }
    return true;
  }

  type Upload = { key: string; uploadId: string };

  /** Abort `uploads`, STORE_CONCURRENCY at a time. False if `until` passed first. */
  const abortAll = (uploads: Upload[], until: number): Promise<boolean> =>
    inBatches(uploads, STORE_CONCURRENCY, until, (batch) =>
      Promise.all(batch.map((u) => store.abortMultipart(u.key, u.uploadId))),
    );

  /**
   * The share's multipart uploads: `live` as S3 lists them under its prefix
   * (null when the listing failed), and `recorded`, the recorded ids S3 did
   * not list. With a listing, `recorded` holds no live upload.
   */
  async function uploadsOf(row: ShareRow): Promise<{ live: Upload[] | null; recorded: Upload[] }> {
    let live: Upload[] | null = null;
    try {
      live = await store.listMultipartUploads(sharePrefix(row.id));
    } catch (e) {
      // Best effort: the recorded ids are aborted instead, and the bucket's
      // lifecycle rule aborts unfinished uploads too.
      logError('listing multipart uploads failed', e);
    }
    const listed = new Set((live ?? []).map((u) => u.uploadId));
    const recorded = Object.entries(row.uploads ?? {})
      .filter(([, uploadId]) => !listed.has(uploadId))
      .map(([name, uploadId]) => ({ key: objectKey(row.id, name), uploadId }));
    return { live, recorded };
  }

  /**
   * Abort the share's multipart uploads; its objects stay. False if `until`
   * (ms since the epoch) passed while live uploads may remain.
   */
  async function abortUploads(row: ShareRow, until: number): Promise<boolean> {
    const { live, recorded } = await uploadsOf(row);
    if (live === null) return await abortAll(recorded, until);
    if (!(await abortAll(live, until))) return false;
    await abortAll(recorded, until);
    return true;
  }

  /**
   * Abort the share's multipart uploads and delete its objects. Idempotent.
   * False if `until` (ms since the epoch) passed first: a later call goes on.
   * The live uploads go first and only they are listed again, so every call
   * shortens the work of the next; the recorded ids S3 no longer lists come
   * last and never hold the result back.
   */
  async function removeObjects(row: ShareRow, until: number): Promise<boolean> {
    const { live, recorded } = await uploadsOf(row);
    if (!(await abortAll(live ?? recorded, until))) return false;
    const keys = row.files.map((f) => objectKey(row.id, f.name));
    const deleted = await inBatches(keys, DELETE_BATCH, until, (batch) => store.deleteMany(batch));
    if (!deleted) return false;
    if (live !== null) await abortAll(recorded, until);
    return true;
  }

  /** The row as stored after a transition (its `uploads` can no longer grow). */
  async function reread(row: ShareRow): Promise<ShareRow> {
    return (await db.getShare(row.id)) ?? row;
  }

  /**
   * Shares this instance has seen bytes of in R2. A share cannot lose them
   * while it is `uploading`, so the verdict holds for the instance's life.
   */
  const holdsBytes = new Set<string>();

  /**
   * Whether R2 holds a byte of the share: a non-empty object, or a stored part
   * of one of its first EMPTY_CHECK_UPLOADS recorded uploads. Read from R2
   * alone: a client that asked for URLs, or says it sent something, proves
   * nothing.
   */
  async function hasStoredBytes(row: ShareRow): Promise<boolean> {
    const objects = await store.listObjects(sharePrefix(row.id));
    if (objects.some((o) => o.size > 0)) return true;
    const uploads = Object.entries(row.uploads ?? {}).slice(0, EMPTY_CHECK_UPLOADS);
    for (let i = 0; i < uploads.length; i += STORE_CONCURRENCY) {
      const parts = await Promise.all(
        uploads
          .slice(i, i + STORE_CONCURRENCY)
          .map(([name, uploadId]) => store.listParts(objectKey(row.id, name), uploadId, 1)),
      );
      if (parts.some((p) => p !== null && p.some((part) => part.size > 0))) return true;
    }
    return false;
  }

  /**
   * The empty-upload rule of the stale sweep: `sweep` every `uploading` share
   * (of one user, or all) created more than emptyUploadHours ago that holds no
   * byte in R2. Every such share is looked at, oldest first, until `until`.
   */
  async function sweepEmptyUploads(
    userId: string | null,
    until: number,
    sweep: (id: string, note: string) => Promise<boolean>,
  ): Promise<void> {
    const createdBefore = new Date(now() - env.emptyUploadHours * HOUR_MS).toISOString();
    const note = `no data received within ${env.emptyUploadHours} h of its start`;
    for (let offset = 0; ;) {
      const page = await db.listUploadingBefore(createdBefore, userId, offset, EMPTY_SCAN_PAGE);
      for (const { id } of page) {
        // `offset` counts the shares that stay in the listing.
        if (holdsBytes.has(id)) {
          offset++;
          continue;
        }
        if (now() >= until) return;
        const row = await db.getShare(id);
        if (!row || row.status !== 'uploading') continue;
        if (await hasStoredBytes(row)) {
          if (holdsBytes.size >= HOLDS_BYTES_CACHE) holdsBytes.clear();
          holdsBytes.add(id);
          offset++;
        } else {
          await sweep(id, note);
        }
      }
      if (page.length < EMPTY_SCAN_PAGE) return;
    }
  }

  /**
   * Delete uploads nobody is finishing, so they stop holding the user's open
   * slot, the caps and the new accounts' pool:
   *   - no activity for staleUploadHours (tab closed, upload abandoned);
   *   - still unfinished uploadDeadlineHours after create, however active;
   *   - no byte in R2 emptyUploadHours after create: a reservation nothing is
   *     sent for (asking for URLs keeps no share).
   * Runs for the caller on every user call and for everyone on ingest_list
   * (solaris' timer). The status goes first, which frees the reservation; the
   * objects follow within CLEANUP_BUDGET_MS, and what is left is the purge's.
   */
  async function expireStaleUploads(userId: string | null): Promise<void> {
    const until = now() + CLEANUP_BUDGET_MS;
    const swept: string[] = [];
    const sweep = async (id: string, note: string): Promise<boolean> => {
      const ok = await db.transition(id, ['uploading'], {
        status: 'deleted',
        deleted_at: isoNow(),
        review_note: note,
        backup_removed: true,
        objects_purged: false,
      });
      if (ok) swept.push(id);
      return ok;
    };
    try {
      const deadline = now() - env.uploadDeadlineHours * HOUR_MS;
      const idleBefore = new Date(now() - env.staleUploadHours * HOUR_MS).toISOString();
      const createdBefore = new Date(deadline).toISOString();
      for (const row of await db.listStale(idleBefore, createdBefore, userId, STALE_PER_CALL)) {
        await sweep(
          row.id,
          Date.parse(row.created_at) < deadline
            ? `upload not finished within ${env.uploadDeadlineHours} h of its start`
            : `upload not finished within ${env.staleUploadHours} h`,
        );
      }
      await sweepEmptyUploads(userId, until, sweep);
    } finally {
      for (const id of swept) {
        if (now() >= until) break;
        const row = await db.getShare(id);
        if (row) await removeObjects(row, until);
      }
    }
  }

  /**
   * The purge: abort and delete everything of
   *   - a deleted or rejected share once every URL handed out for it has
   *     expired (whatever a late request or a failed cleanup left), and
   *   - a pulled share once its grace period (pullGraceHours) is over,
   * then mark it `objects_purged`. Runs on ingest_list, for at most
   * PURGE_PER_CALL shares and CLEANUP_BUDGET_MS; a share that failed or did
   * not fit is taken up again by a later call.
   */
  async function purgeExpired(): Promise<void> {
    const until = now() + CLEANUP_BUDGET_MS;
    const before = new Date(now() - PURGE_AFTER_MS).toISOString();
    const pulledBefore = new Date(now() - env.pullGraceHours * HOUR_MS).toISOString();
    for (const { id } of await db.listPurgePending(before, pulledBefore, PURGE_PER_CALL)) {
      if (now() >= until) return;
      try {
        const row = await db.getShare(id);
        if (row && (await removeObjects(row, until))) {
          await db.transition(row.id, [row.status], { objects_purged: true });
        }
      } catch (e) {
        logError(`purge of ${id} failed`, e);
      }
    }
  }

  // ── limits ───────────────────────────────────────────────────────────────

  /** The limits of a new account: never above the full ones. */
  const newAccountLimits = (): NewAccountLimits => ({
    maxOpen: Math.min(env.newMaxOpenPerUser, env.maxOpenPerUser),
    userLimitBytes: Math.min(env.newUserLimitBytes, env.userLimitBytes),
    poolBytes: env.newPoolBytes,
  });

  /**
   * What applies to the caller: `new_pool_free` is what all new accounts
   * together may still add (null for an approved account), `full_user_limit`
   * the storage of an approved account.
   */
  async function limits(user: ShareUser): Promise<Body> {
    const [openUsed, userUsed, waiting, grace, approved, newUsed] = await Promise.all([
      db.countOpenByUser(user.id),
      db.userUsage(user.id),
      db.totalUsage(),
      db.graceUsage(),
      user.isAdmin ? Promise.resolve(true) : db.isApproved(user.id),
      db.newAccountsUsage(),
    ]);
    // R2 holds the shares waiting for their pull and the pulled ones in their grace period.
    const total = waiting + grace;
    const fresh = newAccountLimits();
    const userLimit = approved ? env.userLimitBytes : fresh.userLimitBytes;
    return {
      tier: approved ? 'approved' : 'new',
      max_share_bytes: Math.min(env.maxBytes, userLimit),
      open_max: approved ? env.maxOpenPerUser : fresh.maxOpen,
      open_used: openUsed,
      user: { limit: userLimit, used: userUsed },
      full_user_limit: env.userLimitBytes,
      new_pool_free: approved ? null : Math.max(0, fresh.poolBytes - newUsed),
      global_free: Math.max(0, env.globalCapBytes - total),
      global_cap: env.globalCapBytes,
      global_used: total,
    };
  }

  // ── create ───────────────────────────────────────────────────────────────

  /** Mail the team for each cap whose alert threshold this create passed. Never throws. */
  async function alertUsage(
    scope: UsageAlert['scope'],
    used: number,
    added: number,
    cap: number,
  ): Promise<void> {
    const share = passedShare(used - added, used, cap);
    if (share === null || !deps.alert) return;
    try {
      await deps.alert({ scope, share, used, cap });
    } catch (e) {
      console.error('share usage alert failed:', e instanceof Error ? e.message : e);
    }
  }

  async function create(body: Body, user: ShareUser): Promise<Body> {
    const share = validateCreate(body, env.maxBytes);
    const total = share.declared_bytes;
    const email = user.email?.trim() ?? '';
    const fresh = newAccountLimits();

    // share_create's bucket total leaves out a pulled share, whose objects R2
    // keeps for the grace period: the cap it checks is lowered by those bytes.
    // They are read before the locked call, so a pull confirmed in between
    // is missed by this one create.
    const grace = await db.graceUsage();
    // Every limit is checked in the same locked SQL call as the insert, so
    // parallel creates cannot overshoot. It also decides the tier.
    const outcome = await db.createShare(
      {
        ...share,
        user_id: user.id,
        uploader_email: email.length > 0 && email.length <= 320 ? email : null,
        status: 'uploading',
      },
      {
        maxOpen: env.maxOpenPerUser,
        userLimitBytes: env.userLimitBytes,
        globalCapBytes: Math.max(0, env.globalCapBytes - grace),
        maxCreatesPerDay: env.maxCreatesPerDay,
        newAccount: user.isAdmin ? null : fresh,
      },
    );
    if ('id' in outcome) {
      await alertUsage('bucket', outcome.total + grace, total, env.globalCapBytes);
      if (outcome.newTotal !== null) {
        await alertUsage('new-accounts', outcome.newTotal, total, fresh.poolBytes);
      }
      return { share_id: outcome.id };
    }
    const later = `the full ${formatBytes(env.userLimitBytes)} and ${env.maxOpenPerUser} shares at a time open once the CaLab team has approved your first share`;
    switch (outcome.reason) {
      case 'open':
        return fail(
          429,
          outcome.tier === 'new' && fresh.maxOpen < env.maxOpenPerUser
            ? `you already have ${outcome.open} share(s) uploading or awaiting review; a new account has ${fresh.maxOpen} at a time (${later})`
            : `you already have ${outcome.open} share(s) uploading or awaiting review; at most ${env.maxOpenPerUser} at a time`,
        );
      case 'daily':
        return fail(
          429,
          `too many shares today (at most ${env.maxCreatesPerDay} in 24 h); please try again tomorrow`,
        );
      case 'user':
        return fail(
          507,
          outcome.tier === 'new' && fresh.userLimitBytes < env.userLimitBytes
            ? `this share (${formatBytes(total)}) does not fit a new account's storage: ${formatBytes(outcome.used)} of ${formatBytes(fresh.userLimitBytes)} used (${later})`
            : `this share (${formatBytes(total)}) does not fit your storage: ${formatBytes(outcome.used)} of ${formatBytes(env.userLimitBytes)} used`,
        );
      case 'pool':
        return fail(
          507,
          'CaLab is reviewing many first shares right now, so new accounts cannot add more; please try again in a few days',
        );
      default:
        return fail(507, 'CaLab storage is full right now; please try again in a few days');
    }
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

  /** Presigned PUTs for `parts` of the file's upload `uploadId`, each with its exact length. */
  function signParts(row: ShareRow, file: ShareFile, uploadId: string, parts: number[]) {
    const key = objectKey(row.id, file.name);
    return mapLimit(parts, STORE_CONCURRENCY, async (part) => ({
      part,
      request: await store.presign('PUT', key, {
        expiresIn: PUT_URL_EXPIRES_S,
        contentLength: partBytes(file.bytes, part),
        query: { partNumber: String(part), uploadId },
      }),
    }));
  }

  function uploadIdField(body: Body): string {
    const id = body.upload_id;
    if (typeof id !== 'string' || id.length === 0 || id.length > 1024 || !TOKEN.test(id)) {
      return fail(400, 'upload_id must be the id upload_start returned');
    }
    return id;
  }

  /**
   * Every file is a multipart upload, also a small one (one part): a part URL
   * stores nothing until upload_complete, and aborting the upload (delete,
   * reject, stale sweep) makes it useless. The answer carries URLs for the
   * first few parts still to send, so a small file needs no upload_parts call.
   */
  async function uploadStart(body: Body, user: ShareUser): Promise<Body> {
    const { row, file } = await loadUploading(body, user);
    const key = objectKey(row.id, file.name);
    await db.touch(row.id);

    const n = partCount(file.bytes);
    const answer = async (uploadId: string, done: CompletedPart[]) => {
      const have = new Set(done.map((p) => p.part));
      const pending: number[] = [];
      for (let p = 1; p <= n && pending.length < INLINE_PART_URLS; p++) {
        if (!have.has(p)) pending.push(p);
      }
      return {
        mode: 'multipart',
        upload_id: uploadId,
        part_size: PART_SIZE,
        n_parts: n,
        done,
        requests:
          uploadId === STORED_UPLOAD_ID ? [] : await signParts(row, file, uploadId, pending),
      };
    };
    const stored = () =>
      answer(
        STORED_UPLOAD_ID,
        Array.from({ length: n }, (_, i) => ({ part: i + 1, etag: STORED_UPLOAD_ID })),
      );

    // An empty file has no parts: write it here, no URL needed.
    if (file.bytes === 0) {
      await store.putEmpty(key);
      return await stored();
    }

    // Resume the recorded upload while S3 still has it.
    const recorded = row.uploads?.[file.name];
    if (recorded) {
      const parts = await store.listParts(key, recorded);
      if (parts) return await answer(recorded, resumableParts(parts, file.bytes));
      await db.releaseUpload(row.id, file.name, recorded); // aborted or expired
    }

    // Completed before a reload: nothing left to send.
    if ((await store.head(key)) === file.bytes) return await stored();

    const created = await store.createMultipart(key);
    const claimed = await db.claimUpload(row.id, file.name, created);
    if (claimed === created) return await answer(created, []);
    // Another request recorded an upload first (or the share left `uploading`).
    await store.abortMultipart(key, created);
    if (claimed === null) return fail(409, 'share status changed meanwhile; reload and try again');
    const parts = (await store.listParts(key, claimed)) ?? [];
    return await answer(claimed, resumableParts(parts, file.bytes));
  }

  async function uploadParts(body: Body, user: ShareUser): Promise<Body> {
    const { row, file } = await loadUploading(body, user);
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
    return { requests: await signParts(row, file, uploadId, parts as number[]) };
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

  /**
   * The stored file as declared: its size, and its first bytes matching its
   * extension (CONTENT_RULES). 422 when missing or of another size, 415 when
   * the content is something else.
   */
  async function checkStored(row: ShareRow, file: ShareFile): Promise<void> {
    const stored = await store.peek(objectKey(row.id, file.name), SNIFF_BYTES);
    if (stored === null) return fail(422, `${file.name} has not been uploaded`);
    if (stored.size !== file.bytes) {
      fail(422, `${file.name} is ${stored.size} bytes, declared ${file.bytes}`);
    }
    const problem = contentProblem(file.name, stored.head);
    if (problem !== null) {
      fail(
        415,
        `${problem}; delete this share and send the file under its real type, or leave it out`,
      );
    }
  }

  async function uploadComplete(body: Body, user: ShareUser): Promise<Body> {
    const { row, file } = await loadUploading(body, user);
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
    // Early word on a wrong file; `finish` checks every file again.
    await checkStored(row, file);
    return {};
  }

  async function finish(body: Body, user: ShareUser): Promise<Body> {
    const row = await loadOwned(body, user);
    if (row.status === 'uploaded') return { status: 'uploaded' }; // idempotent retry
    requireStatus(row, ['uploading']);
    // Every stored file, whatever upload_complete saw: in batches, stopping
    // at the first batch with a missing or wrong file.
    for (let i = 0; i < row.files.length; i += STORE_CONCURRENCY) {
      const batch = row.files.slice(i, i + STORE_CONCURRENCY);
      await Promise.all(batch.map((f) => checkStored(row, f)));
    }
    const uploadedAt = isoNow();
    await transitionOrConflict(row, ['uploading'], { status: 'uploaded', uploaded_at: uploadedAt });
    // Best effort: a failed notification never fails the share.
    if (deps.notify) {
      try {
        const overdueBefore = new Date(now() - PULL_OVERDUE_HOURS * HOUR_MS).toISOString();
        const overdue = await db.countPullOverdue(overdueBefore);
        await deps.notify({ ...row, status: 'uploaded', uploaded_at: uploadedAt }, overdue);
      } catch (e) {
        console.error('share notify failed:', e instanceof Error ? e.message : e);
      }
    }
    return { status: 'uploaded' };
  }

  // ── download and delete ──────────────────────────────────────────────────

  /** A presigned GET that saves the file under its name (never shown inline). */
  function signDownload(row: ShareRow, file: ShareFile): Promise<PresignedRequest> {
    return store.presign('GET', objectKey(row.id, file.name), {
      expiresIn: GET_URL_EXPIRES_S,
      query: downloadQuery(file.name),
    });
  }

  /** Admins only: no file hosting, uploaders cannot download (they get 404). */
  async function downloadUrl(body: Body, user: ShareUser): Promise<Body> {
    const row = await load(body);
    if (!user.isAdmin) return fail(404, 'share not found');
    requireStatus(row, DOWNLOADABLE_STATUSES);
    if (row.objects_purged) {
      fail(410, 'the files of this share are on the lab server; R2 no longer holds them');
    }
    return { request: await signDownload(row, declaredFile(row, body.name)) };
  }

  /**
   * Admins delete any share; an uploader only cancels an unfinished upload
   * (a finished share is deleted by the CaLab team on request).
   */
  async function deleteShare(body: Body, user: ShareUser): Promise<Body> {
    const row = await loadVisible(body, user);
    // Done already: the purge re-runs the cleanup if it failed.
    if (row.status === 'deleted') return {};
    if (!user.isAdmin && row.status !== 'uploading') {
      fail(403, 'only the CaLab team can delete a finished share; ask them to delete it');
    }
    // Status first, so no presign / review / ingest acts on it meanwhile.
    // solaris has, or may be fetching, every finished share; a rejected one
    // keeps what solaris confirmed so far.
    const backupRemoved =
      row.status === 'uploading' || (row.status === 'rejected' && row.backup_removed);
    await transitionOrConflict(row, [row.status], {
      status: 'deleted',
      deleted_at: isoNow(),
      backup_removed: backupRemoved,
      objects_purged: false,
    });
    // What does not fit the budget is the purge's.
    await removeObjects(await reread(row), now() + CLEANUP_BUDGET_MS);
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
    // solaris has, or may be fetching, its copy: it removes it and confirms.
    await transitionOrConflict(row, ['uploaded'], {
      ...patch,
      status: 'rejected',
      objects_purged: false,
      backup_removed: false,
    });
    await removeObjects(await reread(row), now() + CLEANUP_BUDGET_MS);
    return {};
  }

  // ── solaris (ingest) ─────────────────────────────────────────────────────

  /**
   * Solaris holds a verified copy: among its reviewed shares (`reviewed`
   * true, approved shares only) or among the unreviewed ones. The first
   * confirmation sets backed_up_at. The objects stay in R2 for the grace
   * period, so a confirmation sent in error (or by someone who holds the
   * ingest token) loses nothing until the purge deletes them; nothing can be
   * added meanwhile, because every upload action needs `uploading` and the
   * unfinished multipart uploads end here.
   */
  async function ingestDone(row: ShareRow, body: Body): Promise<Body> {
    const reviewed = body.reviewed;
    if (typeof reviewed !== 'boolean') return fail(400, 'reviewed must be true or false');
    if (row.status === 'backed_up') return {}; // idempotent retry
    requireStatus(row, PULL_STATUSES);
    if (reviewed && row.status !== 'approved') {
      fail(409, 'share is not approved; keep it with the unreviewed shares');
    }
    const patch: SharePatch = {};
    if (!row.backed_up_at) patch.backed_up_at = isoNow();
    if (reviewed) patch.status = 'backed_up';
    if (patch.backed_up_at || patch.status) {
      // An unreviewed copy stays valid if the share is approved meanwhile.
      await transitionOrConflict(row, reviewed ? ['approved'] : PULL_STATUSES, patch);
    }
    if (patch.backed_up_at) {
      try {
        await abortUploads(await reread(row), now() + CLEANUP_BUDGET_MS);
      } catch (e) {
        // The purge aborts them again when it deletes the objects.
        logError(`aborting the uploads of the pulled ${row.id} failed`, e);
      }
    }
    return {};
  }

  const CURSOR_TIME = /^[0-9T:.+Z-]{10,40}$/;

  /** The `cursor` of an ingest_list request: null (first page) or a next_cursor handed out before. */
  function pullCursor(raw: unknown): PullCursor | null {
    if (raw === undefined || raw === null) return null;
    const [uploadedAt, id, ...rest] = typeof raw === 'string' ? raw.split('|') : [];
    const ok =
      rest.length === 0 &&
      uploadedAt !== undefined &&
      CURSOR_TIME.test(uploadedAt) &&
      !Number.isNaN(Date.parse(uploadedAt)) &&
      id !== undefined &&
      UUID.test(id);
    if (!ok) return fail(400, 'cursor must be the next_cursor of the previous ingest_list answer');
    return { uploadedAt, id: id.toLowerCase() };
  }

  /**
   * One page of the pull list: the shares after `after`, oldest first, until
   * their JSON would pass INGEST_PAGE_BYTES (the first share always fits, so a
   * page is never empty while shares remain). `next` is the cursor of the page
   * after it, null when this one is the last.
   */
  async function pullPage(
    after: PullCursor | null,
  ): Promise<{ pull: Body[]; next: string | null }> {
    const pull: Body[] = [];
    const encoder = new TextEncoder();
    let bytes = 0;
    let last = after;
    for (;;) {
      const rows = await db.listPullPending(last, PULL_FETCH);
      for (const r of rows) {
        const entry = {
          // user_id: solaris files a share under <user_id>/<share_id>.
          id: r.id,
          user_id: r.user_id,
          files: r.files,
          // Approved already, so it is filed as reviewed.
          reviewed: r.status === 'approved',
        };
        const size = encoder.encode(JSON.stringify(entry)).length;
        if (last !== null && pull.length > 0 && bytes + size > INGEST_PAGE_BYTES) {
          return { pull, next: `${last.uploadedAt}|${last.id}` };
        }
        pull.push(entry);
        bytes += size;
        last = { uploadedAt: r.uploaded_at, id: r.id };
      }
      if (rows.length < PULL_FETCH) return { pull, next: null };
    }
  }

  /**
   * What solaris has to do. `pull` (in R2, to fetch) comes in pages; the first
   * page (no cursor) also carries `promote` (pulled unreviewed and approved
   * since: to file as reviewed) and `remove` (deleted or rejected: solaris
   * removes its copy), and runs the stale sweep and the purge. Those two never
   * keep the lists back: a failure is logged, and each stops at its budget.
   */
  async function ingestList(body: Body): Promise<Body> {
    const after = pullCursor(body.cursor);
    const first = after === null;
    if (first) {
      for (const [what, run] of [
        ['stale sweep', () => expireStaleUploads(null)],
        ['purge', purgeExpired],
      ] as const) {
        try {
          await run();
        } catch (e) {
          logError(`${what} failed`, e);
        }
      }
    }
    const [page, promote, remove] = await Promise.all([
      pullPage(after),
      first ? db.listPromotePending(INGEST_SIDE_LIST_MAX) : [],
      first ? db.listRemovalPending(INGEST_SIDE_LIST_MAX) : [],
    ]);
    const where = (r: { id: string; user_id: string }) => ({ id: r.id, user_id: r.user_id });
    return {
      pull: page.pull,
      promote: promote.map(where),
      remove: remove.map(where),
      next_cursor: page.next,
    };
  }

  async function ingest(action: string, body: Body): Promise<Body> {
    if (action === 'ingest_list') return await ingestList(body);

    const row = await load(body);
    if (action === 'ingest_download_url') {
      requireStatus(row, PULL_STATUSES);
      if (row.backed_up_at) fail(409, 'the lab server already holds this share');
      return { request: await signDownload(row, declaredFile(row, body.name)) };
    }
    if (action === 'ingest_done') return await ingestDone(row, body);
    // ingest_removed
    requireStatus(row, ['deleted', 'rejected']);
    if (!row.backup_removed) {
      await transitionOrConflict(row, [row.status], { backup_removed: true });
    }
    return {};
  }

  // ── dispatch ─────────────────────────────────────────────────────────────

  async function dispatch(req: Request): Promise<Body> {
    const text = await readBodyCapped(req, MAX_BODY_BYTES);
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
      logError('stale sweep failed', e);
    }

    switch (action) {
      case 'limits':
        return await limits(user);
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
      default:
        return await review(body);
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
  const check = <T>(r: { data: T; error: { message: string } | null }): T => {
    if (r.error) throw new Error(r.error.message);
    return r.data;
  };
  const rpc = async (fn: string, args: Record<string, unknown> = {}): Promise<unknown> =>
    check(await client.rpc(fn, args));

  /** Rows of several queries, deduplicated, sorted by `order` (ISO times), at most `limit`. */
  const merge = <R extends { id: string }>(lists: R[][], order: (r: R) => string, limit: number) =>
    [...new Map(lists.flat().map((r) => [r.id, r])).values()]
      .sort((x, y) => Date.parse(order(x)) - Date.parse(order(y)))
      .slice(0, limit);

  /** Rows asked for per request where a list is read to its end. */
  const PAGE_ROWS = 1000;
  // The list queries select the columns they return: a share's `files` and
  // `uploads` can be megabytes.
  const pullPending = () =>
    shares()
      .select('id,user_id,status,uploaded_at,files')
      .in('status', PULL_STATUSES)
      .is('backed_up_at', null)
      .not('uploaded_at', 'is', null);

  return {
    async createShare(row, limits) {
      const v = (await rpc('share_create', {
        p_row: row,
        p_max_open: limits.maxOpen,
        p_user_limit: limits.userLimitBytes,
        p_global_cap: limits.globalCapBytes,
        p_max_per_day: limits.maxCreatesPerDay,
        p_new_max_open: limits.newAccount?.maxOpen ?? null,
        p_new_user_limit: limits.newAccount?.userLimitBytes ?? null,
        p_new_pool: limits.newAccount?.poolBytes ?? null,
      })) as Record<string, unknown> | null;
      const tier: ShareTier = v?.tier === 'new' ? 'new' : 'approved';
      if (typeof v?.id === 'string') {
        const total = Number(v.total);
        if (!Number.isFinite(total)) {
          throw new Error(`share_create: no total in ${JSON.stringify(v)} (apply migration 025)`);
        }
        return {
          id: v.id,
          tier,
          total,
          newTotal: typeof v.new_total === 'number' ? v.new_total : null,
        };
      }
      switch (v?.reason) {
        case 'open':
          return { reason: 'open', open: Number(v.open ?? 0), tier };
        case 'daily':
          return { reason: 'daily', count: Number(v.count ?? 0) };
        case 'user':
          return { reason: 'user', used: Number(v.used ?? 0), tier };
        case 'pool':
          return { reason: 'pool' };
        case 'global':
          return { reason: 'global' };
        default:
          throw new Error(`share_create: unexpected answer ${JSON.stringify(v)}`);
      }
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
    async userUsage(userId) {
      return Number((await rpc('share_usage_user', { p_user_id: userId })) ?? 0);
    },
    async isApproved(userId) {
      return (await rpc('share_user_approved', { p_user_id: userId })) === true;
    },
    async newAccountsUsage() {
      return Number((await rpc('share_usage_new')) ?? 0);
    },
    async totalUsage() {
      return Number((await rpc('share_usage_total')) ?? 0);
    },
    async graceUsage() {
      let sum = 0;
      // To an empty page: PostgREST may answer fewer rows than asked for (`max-rows`).
      for (let from = 0; ;) {
        const rows = check(
          await shares()
            .select('declared_bytes')
            .in('status', PULLED_STATUSES)
            .not('backed_up_at', 'is', null)
            .eq('objects_purged', false)
            .order('id', { ascending: true })
            .range(from, from + PAGE_ROWS - 1),
        ) as { declared_bytes: number }[];
        if (rows.length === 0) return sum;
        for (const r of rows) sum += Number(r.declared_bytes);
        from += rows.length;
      }
    },
    async listStale(idleBefore, createdBefore, userId, limit) {
      type Row = Pick<ShareRow, 'id' | 'created_at' | 'updated_at'>;
      const query = (column: 'updated_at' | 'created_at', before: string) => {
        let q = shares()
          .select('id,created_at,updated_at')
          .eq('status', 'uploading')
          .lt(column, before);
        if (userId) q = q.eq('user_id', userId);
        return q.order(column, { ascending: true }).limit(limit);
      };
      const [idle, overdue] = await Promise.all([
        query('updated_at', idleBefore),
        query('created_at', createdBefore),
      ]);
      return merge([check(idle) as Row[], check(overdue) as Row[]], (r) => r.updated_at, limit);
    },
    async listUploadingBefore(createdBefore, userId, offset, limit) {
      let q = shares().select('id').eq('status', 'uploading').lt('created_at', createdBefore);
      if (userId) q = q.eq('user_id', userId);
      return check(
        await q
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(offset, offset + limit - 1),
      ) as { id: string }[];
    },
    async listPurgePending(before, pulledBefore, limit) {
      type Row = Pick<
        ShareRow,
        'id' | 'status' | 'deleted_at' | 'reviewed_at' | 'backed_up_at' | 'updated_at'
      >;
      const query = (
        statuses: ShareStatus[],
        column: 'deleted_at' | 'reviewed_at' | 'backed_up_at',
        cutoff: string,
      ) =>
        shares()
          .select('id,status,deleted_at,reviewed_at,backed_up_at,updated_at')
          .in('status', statuses)
          .eq('objects_purged', false)
          .lt(column, cutoff)
          .order(column, { ascending: true })
          .limit(limit);
      const [deleted, rejected, pulled] = await Promise.all([
        query(['deleted'], 'deleted_at', before),
        query(['rejected'], 'reviewed_at', before),
        query(PULLED_STATUSES, 'backed_up_at', pulledBefore),
      ]);
      const since = (r: Row) =>
        r.status === 'deleted'
          ? r.deleted_at
          : r.status === 'rejected'
            ? r.reviewed_at
            : r.backed_up_at;
      return merge(
        [check(deleted) as Row[], check(rejected) as Row[], check(pulled) as Row[]],
        (r) => since(r) ?? r.updated_at,
        limit,
      );
    },
    async listPullPending(after, limit) {
      const oldestFirst = (q: ReturnType<typeof pullPending>, n: number) =>
        q.order('uploaded_at', { ascending: true }).order('id', { ascending: true }).limit(n);
      if (!after) return check(await oldestFirst(pullPending(), limit)) as PullRow[];
      // (uploaded_at, id) > (after.uploadedAt, after.id), as two plain queries:
      // the rest of the cursor's instant, then everything later.
      const same = check(
        await oldestFirst(
          pullPending().eq('uploaded_at', after.uploadedAt).gt('id', after.id),
          limit,
        ),
      ) as PullRow[];
      if (same.length >= limit) return same;
      const later = check(
        await oldestFirst(pullPending().gt('uploaded_at', after.uploadedAt), limit - same.length),
      ) as PullRow[];
      return [...same, ...later];
    },
    async countPullOverdue(before) {
      const r = await shares()
        .select('id', { count: 'exact', head: true })
        .in('status', PULL_STATUSES)
        .is('backed_up_at', null)
        .lt('uploaded_at', before);
      if (r.error) throw new Error(r.error.message);
      return r.count ?? 0;
    },
    async listPromotePending(limit) {
      return check(
        await shares()
          .select('id,user_id')
          .eq('status', 'approved')
          .not('backed_up_at', 'is', null)
          .order('reviewed_at', { ascending: true })
          .limit(limit),
      ) as { id: string; user_id: string }[];
    },
    async listRemovalPending(limit) {
      return check(
        await shares()
          .select('id,user_id')
          .in('status', ['deleted', 'rejected'])
          .eq('backup_removed', false)
          .order('updated_at', { ascending: true })
          .limit(limit),
      ) as { id: string; user_id: string }[];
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
        // Fail closed: only an explicit `false` counts as a real sign-in.
        isAnonymous: data.user.is_anonymous !== false,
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

/**
 * The URL with its query re-encoded the way SigV4 canonicalises it (RFC 3986:
 * a space is %20). aws4fetch signs that form but serialises the URL with
 * URLSearchParams, which writes a space as '+', and S3 may read '+' as a
 * literal plus: the signature would not match for values with spaces (the
 * download's content-disposition).
 */
export function rfc3986Query(url: string): string {
  const u = new URL(url);
  const enc = (s: string) =>
    encodeURIComponent(s).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  const search = [...u.searchParams].map(([k, v]) => `${enc(k)}=${enc(v)}`).join('&');
  return `${u.origin}${u.pathname}${search ? `?${search}` : ''}`;
}

/** The CompleteMultipartUpload request body. */
export function completeXml(parts: CompletedPart[]): string {
  const items = parts
    .map((p) => `<Part><PartNumber>${p.part}</PartNumber><ETag>${xmlEscape(p.etag)}</ETag></Part>`)
    .join('');
  return `<CompleteMultipartUpload>${items}</CompleteMultipartUpload>`;
}

/** The DeleteObjects request body: quiet, so the answer lists only the keys that failed. */
export function deleteXml(keys: string[]): string {
  const items = keys.map((k) => `<Object><Key>${xmlEscape(k)}</Key></Object>`).join('');
  return `<Delete><Quiet>true</Quiet>${items}</Delete>`;
}

/**
 * Cloudflare R2 through its S3 API, signed with aws4fetch (SigV4). A request
 * without an answer after `timeoutMs` is given up (it throws).
 */
export function r2Store(
  cfg: R2Config,
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = R2_REQUEST_TIMEOUT_MS,
): ObjectStore {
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
  /** `timeout` false: wait for the answer however long it takes. */
  const send = async (u: URL | string, init: RequestInit, timeout = true): Promise<Response> =>
    await fetchFn(
      await aws.sign(u.toString(), {
        ...init,
        signal: timeout ? AbortSignal.timeout(timeoutMs) : undefined,
      }),
    );

  /** Throw an S3Error from an error response (body read for its <Code>). */
  const s3Fail = async (res: Response, what: string): Promise<never> => {
    const text = await res.text().catch(() => '');
    const code = xmlText(text, 'Code') ?? `HTTP${res.status}`;
    throw new S3Error(code, res.status, `R2 ${what} failed (${res.status} ${code})`);
  };
  const expectOk = async (res: Response, what: string): Promise<void> => {
    if (!res.ok) await s3Fail(res, what);
  };
  const deleteOne = async (key: string): Promise<void> => {
    const res = await send(objectUrl(key), { method: 'DELETE' });
    if (res.status === 404) {
      await res.body?.cancel();
      return;
    }
    await expectOk(res, `DELETE ${key}`);
    await res.body?.cancel();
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
      return { url: rfc3986Query(signed.url), method, headers, expires_in: expiresIn };
    },

    async head(key) {
      const res = await send(objectUrl(key), { method: 'HEAD' });
      if (res.status === 404) return null;
      if (!res.ok) throw new S3Error(`HTTP${res.status}`, res.status, `R2 HEAD ${key} failed`);
      const len = res.headers.get('content-length');
      if (len === null) throw new Error(`R2 HEAD ${key}: no content-length`);
      return Number(len);
    },

    async peek(key, bytes) {
      const res = await send(objectUrl(key), {
        method: 'GET',
        headers: { range: `bytes=0-${bytes - 1}` },
      });
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      // No byte of an empty object can be served: 416 with `bytes */0`.
      if (res.status === 416 && res.headers.get('content-range')?.trim() === 'bytes */0') {
        await res.body?.cancel();
        return { size: 0, head: new Uint8Array(0) };
      }
      if (!res.ok) throw new S3Error(`HTTP${res.status}`, res.status, `R2 GET ${key} failed`);
      // 206: `bytes 0-<last>/<size>`. 200: the server ignored Range and sends everything.
      const total =
        res.status === 206
          ? res.headers.get('content-range')?.match(/\/(\d+)\s*$/)?.[1]
          : res.headers.get('content-length');
      const size = Number(total ?? NaN);
      if (!Number.isSafeInteger(size) || size < 0) {
        await res.body?.cancel();
        throw new Error(`R2 GET ${key}: no object size in the answer`);
      }
      return { size, head: await readPrefix(res, bytes) };
    },

    delete: deleteOne,

    async deleteMany(keys) {
      if (keys.length === 0) return;
      if (keys.length > DELETE_BATCH) throw new Error(`deleteMany: more than ${DELETE_BATCH} keys`);
      try {
        const body = deleteXml(keys);
        const u = new URL(base);
        u.searchParams.set('delete', '');
        const res = await send(u, {
          method: 'POST',
          headers: {
            'content-type': 'application/xml',
            // S3 requires an integrity header on DeleteObjects.
            'content-md5': createHash('md5').update(body).digest('base64'),
          },
          body,
        });
        await expectOk(res, 'DeleteObjects');
        // Quiet mode: the answer names only the keys that could not be deleted.
        const failed = xmlAll(await res.text(), 'Error')[0];
        if (failed !== undefined) {
          const code = xmlText(failed, 'Code') ?? 'InternalError';
          throw new S3Error(code, 200, `R2 DeleteObjects failed for a key (${code})`);
        }
        return;
      } catch (e) {
        console.error(
          'share: R2 DeleteObjects failed, deleting one by one:',
          e instanceof Error ? e.message : e,
        );
      }
      // One request per key does the same, and names the key that fails.
      await mapLimit(keys, STORE_CONCURRENCY, deleteOne);
    },

    async listObjects(prefix) {
      const out: StoredObject[] = [];
      let token = '';
      for (;;) {
        const u = new URL(base);
        u.searchParams.set('list-type', '2');
        u.searchParams.set('prefix', prefix);
        if (token) u.searchParams.set('continuation-token', token);
        const res = await send(u, { method: 'GET' });
        await expectOk(res, `ListObjectsV2 ${prefix}`);
        const xml = await res.text();
        for (const o of xmlAll(xml, 'Contents')) {
          const key = xmlText(o, 'Key');
          const size = Number(xmlText(o, 'Size') ?? NaN);
          if (key === null || !key.startsWith(prefix) || !Number.isSafeInteger(size)) {
            throw new Error(`R2 ListObjectsV2 ${prefix}: an entry without key or size`);
          }
          out.push({ key, size });
        }
        const next = xmlText(xml, 'NextContinuationToken') ?? '';
        if (xmlText(xml, 'IsTruncated') !== 'true' || next === '' || next === token) break;
        token = next;
      }
      return out;
    },

    async putEmpty(key) {
      const res = await send(objectUrl(key), { method: 'PUT', body: new Uint8Array(0) });
      await expectOk(res, `PUT ${key}`);
      await res.body?.cancel();
    },

    async createMultipart(key) {
      const res = await send(objectUrl(key, { uploads: '' }), { method: 'POST' });
      await expectOk(res, `CreateMultipartUpload ${key}`);
      const id = xmlText(await res.text(), 'UploadId');
      if (!id) throw new Error(`R2 CreateMultipartUpload ${key}: no UploadId`);
      return id;
    },

    async listParts(key, uploadId, max) {
      const parts: StoredPart[] = [];
      const perRequest = String(Math.min(max ?? 1000, 1000));
      let marker = '0';
      for (;;) {
        const res = await send(
          objectUrl(key, { uploadId, 'max-parts': perRequest, 'part-number-marker': marker }),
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
        if (max !== undefined && parts.length >= max) break;
        if (xmlText(xml, 'IsTruncated') !== 'true' || !next || next === marker) break;
        marker = next;
      }
      return max === undefined ? parts : parts.slice(0, max);
    },

    async completeMultipart(key, uploadId, parts) {
      // No timeout: assembling a file of thousands of parts can take minutes.
      const res = await send(
        objectUrl(key, { uploadId }),
        {
          method: 'POST',
          headers: { 'content-type': 'application/xml' },
          body: completeXml(parts),
        },
        false,
      );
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

/** A short text field of `meta`, or null when absent or not text. */
function metaText(meta: Record<string, unknown>, key: string): string | null {
  const v = meta?.[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, 200) : null;
}

/**
 * The email's subject and text for a share ready for review. Shares from the
 * Storage page (app 'general') show their task and analysis tool instead of
 * the app.
 */
export function notificationText(row: ShareRow, adminUrl: string | null, pullOverdue = 0) {
  const size = formatBytes(row.declared_bytes);
  const types = row.kinds.join(', ');
  const general = row.app === 'general';
  const subject = `New CaLab share: ${row.title} (${general ? types : row.app}, ${size})`;
  const lines = [
    'A new share was uploaded and is waiting for review.',
    '',
    `Title:      ${row.title}`,
    `From:       ${row.uploader_email ?? '-'} (contact OK: ${row.contact_ok ? 'yes' : 'no'})`,
  ];
  if (!general) lines.push(`App:        ${row.app}`);
  lines.push(`Data types: ${types}`);
  if (general) {
    const task = metaText(row.meta, 'task');
    const tool = metaText(row.meta, 'analysis_tool');
    const measures = row.meta?.behavior_measures;
    if (Array.isArray(measures) && measures.length > 0) {
      lines.push(`Behavior:   ${measures.map(String).join(', ')}`);
    }
    if (task) lines.push(`Task:       ${task}`);
    if (tool) lines.push(`Analysis:   ${tool}`);
  }
  lines.push(
    `Size:       ${size} in ${row.files.length} file(s)`,
    `Credit:     ${row.credit_name ?? '-'}, ${row.credit_lab ?? '-'}`,
    `Terms:      ${row.terms_version}`,
    `Share:      ${row.id}`,
  );
  if (row.notes) lines.push('', `Notes: ${row.notes}`);
  if (pullOverdue > 0) {
    lines.push(
      '',
      `Warning: ${pullOverdue} other share(s) finished more than ${PULL_OVERDUE_HOURS} h ago and the lab server has not pulled them. Check the backup job on the lab server (its log, and the free disk space).`,
    );
  }
  if (adminUrl) lines.push('', `Review: ${adminUrl}`);
  return { subject, text: lines.join('\n') };
}

/** The email's subject and text for usage that passed an alert threshold. */
export function alertText(alert: UsageAlert, adminUrl: string | null) {
  const percent = Math.round(alert.share * 100);
  const usage = `${formatBytes(alert.used)} of ${formatBytes(alert.cap)}`;
  const bucket = alert.scope === 'bucket';
  const subject = bucket
    ? `CaLab storage passed ${percent}%: ${usage}`
    : `CaLab new-account storage passed ${percent}%: ${usage}`;
  const lines = bucket
    ? [
        `The shares waiting in R2 for the lab server now hold ${usage} (declared sizes).`,
        'At the cap nobody can start a share. R2 empties as the lab server pulls: if this does not go down, check the backup job on the lab server, or raise SHARE_GLOBAL_CAP_BYTES.',
      ]
    : [
        `Accounts without an approved share now hold ${usage} together.`,
        'At the cap no new account can start a share. Many first shares at once can mean abuse: review the waiting shares; approving one moves its account out of this pool, rejecting frees the space.',
      ];
  if (adminUrl) lines.push('', `Review: ${adminUrl}`);
  return { subject, text: lines.join('\n') };
}

/** Send one email through the Resend API. */
async function sendMail(
  cfg: NotifyConfig,
  fetchFn: typeof fetch,
  mail: { subject: string; text: string },
): Promise<void> {
  const res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: cfg.from, to: cfg.to, ...mail }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
  await res.body?.cancel().catch(() => {});
}

/** Send the review notification through the Resend API. */
export function resendNotifier(
  cfg: NotifyConfig,
  fetchFn: typeof fetch = fetch,
): (row: ShareRow, pullOverdue?: number) => Promise<void> {
  return (row, pullOverdue = 0) =>
    sendMail(cfg, fetchFn, notificationText(row, cfg.adminUrl, pullOverdue));
}

/** Send the usage alert through the Resend API, to the same people. */
export function resendAlerter(
  cfg: NotifyConfig,
  fetchFn: typeof fetch = fetch,
): (alert: UsageAlert) => Promise<void> {
  return (alert) => sendMail(cfg, fetchFn, alertText(alert, cfg.adminUrl));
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
  const notifyConfig = readNotifyConfig((k) => Deno.env.get(k));
  const handler = createHandler({
    db: supabaseDb(supabase),
    store: r2Store(readR2Config((k) => Deno.env.get(k))),
    env: readEnv((k) => Deno.env.get(k)),
    resolveUser: supabaseResolveUser(supabase),
    notify: notifyConfig ? resendNotifier(notifyConfig) : undefined,
    alert: notifyConfig ? resendAlerter(notifyConfig) : undefined,
  });
  Deno.serve(handler);
}
