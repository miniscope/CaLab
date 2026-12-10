// Client for CaLab data sharing (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md).
//
// Every write goes through the `share` edge function (supabase/functions/share),
// which holds the R2 keys and the service role: the browser never writes
// `shares` and only ever sees presigned URLs. Lists go straight to the table;
// RLS returns what the signed-in user may see (own shares, or everything for
// an admin). Every login has its own storage limit (see `getShareLimits`).
//
// Shares live in the same Supabase project as donations, so this reuses the
// donation sign-in and client (donation-auth.ts).

import { getDonationSupabase } from './donation-auth.ts';
import type { PresignedRequest } from './donation-service.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export const SHARE_STATUSES = [
  'uploading',
  'uploaded',
  'approved',
  'rejected',
  'backed_up',
  'deleted',
] as const;
export type ShareStatus = (typeof SHARE_STATUSES)[number];

export const SHARE_APPS = ['cala', 'cabana', 'cadecon', 'catune', 'general'] as const;
export type ShareApp = (typeof SHARE_APPS)[number];

export const SHARE_KINDS = ['raw-imaging', 'behavior', 'traces', 'results', 'other'] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

/** One file of a share: its exact size and SHA-256 (lowercase hex). */
export interface ShareFile {
  name: string;
  bytes: number;
  sha256: string;
  kind: ShareKind;
}

/** A row of `shares`, as RLS returns it. */
export interface Share {
  id: string;
  user_id: string;
  /** The uploader's sign-in email at create time (set by the edge function). */
  uploader_email: string | null;
  app: ShareApp;
  kinds: ShareKind[];
  title: string;
  notes: string | null;
  /** Biology and optics fields (indicator, species, ...) and app-specific extras. */
  meta: Record<string, unknown> | null;
  files: ShareFile[];
  declared_bytes: number;
  benchmark_ok: boolean;
  rights_attested: boolean;
  protocol_attested: boolean;
  credit_name: string | null;
  credit_lab: string | null;
  contact_ok: boolean;
  /** The version of the sharing terms the share was made under. */
  terms_version: string;
  /** The "I agree to the terms" box was checked; null on v1 shares (agreed in the rights box). */
  terms_accepted: boolean | null;
  status: ShareStatus;
  review_note: string | null;
  backup_removed: boolean;
  created_at: string;
  updated_at: string;
  uploaded_at: string | null;
  reviewed_at: string | null;
  /** When the lab server confirmed its copy (the files then leave R2); null while they are in R2. */
  backed_up_at: string | null;
  deleted_at: string | null;
}

/** What `create` takes: a new share and the files it will hold. */
export interface NewShare {
  app: ShareApp;
  kinds: ShareKind[];
  title: string;
  notes?: string | null;
  meta?: Record<string, unknown> | null;
  files: ShareFile[];
  /** Always true from the share forms: the use disclaimer (`SHARE_USE_TEXT`) covers it. */
  benchmark_ok: boolean;
  /** "I am authorized to share this data" (`SHARE_RIGHTS_TEXT`); must be true. */
  rights_attested: boolean;
  /** Animal work approved, no human-subject data (`SHARE_PROTOCOL_TEXT`); must be true. */
  protocol_attested: boolean;
  /** "I agree to the CaLab Data Sharing Terms" (`SHARE_TERMS_AGREE_TEXT`); must be true. */
  terms_accepted: boolean;
  /** Required: the sharer's name and lab, for credit (trimmed, non-empty). */
  credit_name: string;
  credit_lab: string;
  contact_ok: boolean;
  /** The sharing terms agreed to: must be SHARE_TERMS_VERSION. */
  terms_version: string;
}

export interface UsageLimit {
  limit: number;
  used: number;
}

/** `new` until the CaLab team has approved one of the account's shares. */
export type ShareTier = 'new' | 'approved';

/** The `limits` action: every limit that applies to the signed-in user, in bytes. */
export interface ShareLimits {
  /** The account's tier (a backend without tiers sends none: treat as approved). */
  tier?: ShareTier;
  max_share_bytes: number;
  /** Shares `uploading` or `uploaded` allowed at once, and how many are open now. */
  open_max: number;
  open_used: number;
  /** The signed-in user's storage (every share not rejected or deleted). */
  user: UsageLimit;
  /** The storage of an approved account: what a new one has after its first approval. */
  full_user_limit?: number;
  /** What all new accounts together may still add; null or absent for an approved account. */
  new_pool_free?: number | null;
  global_free: number;
  /** The whole bucket: its cap and the bytes held by every share not rejected or deleted. */
  global_cap: number;
  global_used: number;
}

/** A presigned request: send it exactly as given (method, URL, headers). */
export interface SharePresignedRequest extends PresignedRequest {
  method: string;
}

/** One part of a multipart upload already stored in R2. */
export interface UploadedPart {
  part: number;
  etag: string;
}

export interface PartRequest {
  part: number;
  request: SharePresignedRequest;
}

/**
 * The `upload_start` answer. Every file is a multipart upload (possibly
 * resumed): a small file is one part, an empty one has none (the edge
 * function stores it).
 */
export interface UploadStart {
  mode: 'multipart';
  upload_id: string;
  part_size: number;
  n_parts: number;
  /** Parts already stored (resume). */
  done: UploadedPart[];
  /** Presigned PUTs for the first parts still to send (may be absent or empty). */
  requests?: PartRequest[];
}

// ---------------------------------------------------------------------------
// Limits mirrored from the edge function (it is the authority)
// ---------------------------------------------------------------------------

const MiB = 1024 * 1024;

/** Part size of a multipart upload (the last part is smaller). */
export const SHARE_PART_SIZE = 64 * MiB;
/** Most part URLs one `upload_parts` call signs. */
export const SHARE_MAX_PARTS_PER_CALL = 100;
export const SHARE_FILE_NAME_MAX = 200;
export const SHARE_TITLE_MAX = 200;
export const SHARE_NOTES_MAX = 4000;
export const SHARE_META_MAX_BYTES = 16 * 1024;
export const SHARE_CREDIT_NAME_MAX = 120;
export const SHARE_CREDIT_LAB_MAX = 200;
/** S3 allows 10000 parts, which caps one file at 625 GiB. */
export const SHARE_MAX_FILE_BYTES = SHARE_PART_SIZE * 10000;
export const SHARE_MAX_FILES = 10000;

// ---------------------------------------------------------------------------
// Consent wording, the same in every share form
// ---------------------------------------------------------------------------

/** The `terms_accepted` checkbox. */
export const SHARE_TERMS_AGREE_TEXT = 'I agree to the CaLab Data Sharing Terms (v2).';
/** The `rights_attested` checkbox. */
export const SHARE_RIGHTS_TEXT = 'I am authorized to share this data.';
/** The `protocol_attested` checkbox. */
export const SHARE_PROTOCOL_TEXT =
  'The animal work was approved, and the data holds no human-subject or identifying information.';
/** How shared data is used; shown right above every share form's submit button. */
export const SHARE_USE_TEXT =
  'The data stays inside the CaLab team, to develop and test the CaLab tools. It is never shared outside the team without your permission.';

// ---------------------------------------------------------------------------
// Sharing terms (versioned; every share records the version it was made under)
// ---------------------------------------------------------------------------

/**
 * The terms in force; `create` refuses any other version (the edge function
 * holds the same value). The `share_terms` table keeps the text of every
 * version (migration 024); a test checks it matches `SHARE_TERMS`.
 */
export const SHARE_TERMS_VERSION = '2026-12-v2';
export const SHARE_TERMS_TITLE = 'CaLab Data Sharing Terms (v2)';

/** One point of the sharing terms: a short heading and its text. */
export interface ShareTermsPoint {
  heading: string;
  text: string;
}

/** The sharing terms, in order (shown as a numbered list). */
export const SHARE_TERMS: readonly ShareTermsPoint[] = [
  {
    heading: 'Copyright',
    text: 'You, or your institution, keep the copyright and all other rights in the data you upload.',
  },
  {
    heading: 'License',
    text: 'You give the CaLab team a royalty-free, non-exclusive, non-transferable license to store the data privately, analyze it, and make derivative works from it, only to develop, test and validate the CaLab tools.',
  },
  {
    heading: 'No distribution',
    text: 'The CaLab team does not publish, share or distribute the data, or any derivative work from which it could be rebuilt, outside the team without your written permission. Results that do not contain the data and cannot rebuild it, such as accuracy figures, benchmark scores and default settings, may appear in CaLab software, documentation and papers.',
  },
  {
    heading: 'Credit',
    text: 'If the data contributes to a CaLab paper, you and your lab are named in its acknowledgments. If it contributes to a software release, you are named on the Data contributors page of the CaLab documentation.',
  },
  {
    heading: 'Deletion',
    text: 'On request, the CaLab team deletes your data from CaLab storage and its backup within 30 days, and the license ends. Results already released under point 3 stay released.',
  },
  {
    heading: 'Your confirmation',
    text: 'You confirm that you may share the data, that the animal work was approved, and that the data holds no human-subject or personally identifying information.',
  },
  {
    heading: 'Security and liability',
    text: 'The CaLab team keeps the data with access limited to the team, and tells you if a security incident affects it. The service is provided as is. As far as the law allows, the CaLab team is not liable for loss of the data, unauthorized access to it, or damages arising from the service.',
  },
];

// ---------------------------------------------------------------------------
// File names and kinds
// ---------------------------------------------------------------------------

const DATA_EXTENSIONS = ['.npz', '.npy', '.h5', '.nwb', '.csv', '.json', '.zip'] as const;

/** Accepted file extensions per kind (lower case; matched case-insensitively). */
export const SHARE_KIND_EXTENSIONS: Readonly<Record<ShareKind, readonly string[]>> = {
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
  other: ['.txt', '.md', '.pdf', '.yaml', '.abf', '.mat', '.nwb', '.h5', '.rhd', '.smr'],
};

/**
 * Whole file names accepted per kind besides the extensions (lower case): the
 * Miniscope DAQ's timeStamps.csv / metaData.json, and cala's in-app share
 * files timestamps.csv / meta.json.
 */
export const SHARE_KIND_NAMES: Readonly<Partial<Record<ShareKind, readonly string[]>>> = {
  'raw-imaging': ['timestamps.csv', 'metadata.json', 'meta.json'],
};

const FILE_NAME_CHARS = /^[A-Za-z0-9._ -]+$/;

/** Why `name` is not a valid share file name, or null if it is. */
export function shareFileNameError(name: string): string | null {
  if (name.length === 0) return 'file name is empty';
  if (name.length > SHARE_FILE_NAME_MAX)
    return `file name is longer than ${SHARE_FILE_NAME_MAX} characters`;
  if (!FILE_NAME_CHARS.test(name))
    return 'file name may only hold letters, digits, dots, dashes, underscores and spaces';
  if (!/^[A-Za-z0-9]/.test(name)) return 'file name must start with a letter or a digit';
  return null;
}

/** True if a file called `name` is accepted as `kind`. */
export function kindAccepts(kind: ShareKind, name: string): boolean {
  const lower = name.toLowerCase();
  // Whole names also match at the end of a folder path (`M1__day3__timeStamps.csv`).
  if (SHARE_KIND_NAMES[kind]?.some((n) => lower === n || lower.endsWith(`_${n}`))) return true;
  return SHARE_KIND_EXTENSIONS[kind].some((e) => lower.length > e.length && lower.endsWith(e));
}

/** Every kind that accepts a file called `name`. */
export function kindsFor(name: string): ShareKind[] {
  return SHARE_KINDS.filter((k) => kindAccepts(k, name));
}

const BEHAVIOR_HINT =
  /dlc|deeplabcut|sleap|boris|moseq|behav|pose|keypoint|track|ethovision|syllable/i;

/**
 * The most likely kind for a file, from its name; null if no kind accepts it.
 * Ambiguous endings: `.avi` is raw imaging unless the name hints at behavior;
 * `.csv` / `.h5` / `.npy` / `.nwb` / `.mat` are behavior if the name hints at it
 * (DeepLabCut, SLEAP, BORIS, MoSeq, tracking), otherwise traces or other; `.zip` and `.json` are results. The user
 * can always change it.
 */
export function guessKind(name: string): ShareKind | null {
  const kinds = kindsFor(name);
  if (kinds.length <= 1) return kinds[0] ?? null;
  if (SHARE_KIND_NAMES['raw-imaging']?.includes(name.toLowerCase())) return 'raw-imaging';
  const lower = name.toLowerCase();
  const behaviorHint = BEHAVIOR_HINT.test(name);
  if (kinds.includes('behavior') && behaviorHint) return 'behavior';
  if (kinds.includes('raw-imaging')) return 'raw-imaging';
  if (lower.endsWith('.zip') || lower.endsWith('.json')) return 'results';
  if (kinds.includes('traces')) return 'traces';
  if (kinds.includes('other')) return 'other';
  return kinds[0];
}

/**
 * Why a share's file list would be refused, or null if it is fine. Names are
 * unique case-insensitively (so the files stay distinct on macOS and Windows).
 * The per-share and storage limits come from `getShareLimits`.
 */
export function shareFilesError(files: readonly ShareFile[]): string | null {
  if (files.length === 0) return 'a share needs at least one file';
  if (files.length > SHARE_MAX_FILES) return `a share holds at most ${SHARE_MAX_FILES} files`;
  const seen = new Set<string>();
  let total = 0;
  for (const f of files) {
    const nameError = shareFileNameError(f.name);
    if (nameError) return `${f.name}: ${nameError}`;
    const key = f.name.toLowerCase();
    if (seen.has(key)) return `${f.name}: file name appears twice`;
    seen.add(key);
    if (!SHARE_KINDS.includes(f.kind)) return `${f.name}: unknown kind ${f.kind}`;
    if (!kindAccepts(f.kind, f.name)) return `${f.name}: not accepted as ${f.kind}`;
    if (!Number.isSafeInteger(f.bytes) || f.bytes < 0) return `${f.name}: bad size`;
    if (f.bytes > SHARE_MAX_FILE_BYTES) return `${f.name}: larger than one file may be`;
    total += f.bytes;
  }
  if (total === 0) return 'the share is empty: every file has 0 bytes';
  return null;
}

/**
 * For a new account with less than the full storage: what it starts with and
 * when the rest opens. Null for an approved account. `format` writes a byte
 * count the way the app does.
 */
export function newAccountNote(
  limits: ShareLimits,
  format: (bytes: number) => string,
): string | null {
  const full = limits.full_user_limit;
  if (limits.tier !== 'new' || full === undefined || full <= limits.user.limit) return null;
  return `New accounts start with ${format(limits.user.limit)}, so start with a small share. The full ${format(full)} opens once the CaLab team has approved your first share.`;
}

/**
 * Why a new account cannot add `bytes` now although its own storage has room
 * (all new accounts together are at their limit), or null.
 */
export function newPoolError(limits: ShareLimits, bytes: number): string | null {
  const free = limits.new_pool_free;
  if (free === undefined || free === null || bytes <= free) return null;
  return 'CaLab is reviewing many first shares right now, so new accounts cannot add more. Please try again in a few days.';
}

// ---------------------------------------------------------------------------
// Edge function calls
// ---------------------------------------------------------------------------

export class ShareApiError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'ShareApiError';
    this.status = status;
  }
}

async function requireClient() {
  const client = await getDonationSupabase();
  if (!client) throw new ShareApiError('Sharing is not configured');
  return client;
}

/** Call one action of the `share` edge function as the signed-in user. */
async function call<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  const client = await requireClient();
  const { data, error } = await client.functions.invoke('share', {
    body: { action, ...body },
  });
  if (error) {
    // FunctionsHttpError carries the Response; the function answers {error}.
    const context = (error as { context?: unknown }).context;
    if (context instanceof Response) {
      let message = error.message;
      try {
        const payload = (await context.json()) as { error?: string };
        if (payload.error) message = payload.error;
      } catch {
        // not JSON: keep the SDK's message
      }
      throw new ShareApiError(message, context.status);
    }
    throw new ShareApiError(error.message);
  }
  return data as T;
}

/** Every limit that applies to the signed-in user, with current usage. */
export function getShareLimits(): Promise<ShareLimits> {
  return call<ShareLimits>('limits');
}

/** Register a share; the edge function checks every limit. Returns its id. */
export async function createShare(share: NewShare): Promise<string> {
  const r = await call<{ share_id: string }>('create', { ...share });
  return r.share_id;
}

/** Start (or resume) the upload of one declared file. */
export function shareUploadStart(shareId: string, name: string): Promise<UploadStart> {
  return call<UploadStart>('upload_start', { share_id: shareId, name });
}

/** Presigned PUTs for parts of a multipart upload (at most SHARE_MAX_PARTS_PER_CALL). */
export async function shareUploadParts(
  shareId: string,
  name: string,
  uploadId: string,
  parts: number[],
): Promise<PartRequest[]> {
  if (parts.length > SHARE_MAX_PARTS_PER_CALL)
    throw new ShareApiError(`at most ${SHARE_MAX_PARTS_PER_CALL} parts per call`);
  const r = await call<{ requests: PartRequest[] }>('upload_parts', {
    share_id: shareId,
    name,
    upload_id: uploadId,
    parts,
  });
  return r.requests;
}

/** Complete a multipart upload from every part's ETag (sorted by part number here). */
export async function shareUploadComplete(
  shareId: string,
  name: string,
  uploadId: string,
  parts: UploadedPart[],
): Promise<void> {
  const sorted = [...parts].sort((a, b) => a.part - b.part);
  await call('upload_complete', { share_id: shareId, name, upload_id: uploadId, parts: sorted });
}

/** Check every uploaded file; the share becomes `uploaded` (awaiting review). */
export async function finishShare(shareId: string): Promise<ShareStatus> {
  const r = await call<{ status: ShareStatus }>('finish', { share_id: shareId });
  return r.status;
}

/**
 * A presigned GET (valid 1 hour) for one file of an uploaded, approved or
 * backed-up share. Admins only: CaLab hosts no files, so an uploader cannot
 * download their shares (the function answers 404). The file is served as an
 * `application/octet-stream` attachment under its name.
 */
export async function shareDownloadUrl(
  shareId: string,
  name: string,
): Promise<SharePresignedRequest> {
  const r = await call<{ request: SharePresignedRequest }>('download_url', {
    share_id: shareId,
    name,
  });
  return r.request;
}

/**
 * Delete a share; its files are deleted. An uploader can only cancel an
 * upload that is still `uploading` (403 otherwise: the CaLab team deletes a
 * finished share on request); an admin deletes any share.
 */
export async function deleteShare(shareId: string): Promise<void> {
  await call('delete', { share_id: shareId });
}

/** Approve or reject (files deleted) an uploaded share. Admin only. */
export async function reviewShare(
  shareId: string,
  decision: 'approve' | 'reject',
  note?: string | null,
): Promise<void> {
  await call('review', { share_id: shareId, decision, note: note ?? null });
}

// ---------------------------------------------------------------------------
// Lists (RLS reads)
// ---------------------------------------------------------------------------

/**
 * Shares the signed-in user may see (own shares; every share for an admin),
 * newest first. Deleted shares only with `includeDeleted`.
 */
export async function listShares(opts: { includeDeleted?: boolean } = {}): Promise<Share[]> {
  const client = await requireClient();
  let query = client.from('shares').select('*');
  if (!opts.includeDeleted) query = query.neq('status', 'deleted');
  const { data, error } = await query.order('created_at', { ascending: false });
  if (error) throw new ShareApiError(error.message);
  return (data as Share[]) ?? [];
}
