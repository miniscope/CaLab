// Client for CaLab data sharing (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md).
//
// Every write goes through the `share` edge function (supabase/functions/share),
// which holds the R2 keys and the service role: the browser never writes
// `shares`, `labs` or `lab_members` and only ever sees presigned URLs. Lists go
// straight to the tables; RLS returns what the signed-in user may see (own
// shares, their labs' shares, or everything for an admin).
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

export type LabRole = 'member' | 'manager';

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
  lab_id: string | null;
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
  status: ShareStatus;
  review_note: string | null;
  backup_removed: boolean;
  created_at: string;
  updated_at: string;
  uploaded_at: string | null;
  reviewed_at: string | null;
  backed_up_at: string | null;
  deleted_at: string | null;
}

/** What `create` takes: a new share and the files it will hold. */
export interface NewShare {
  /** The lab, or null / left out for the uploader's personal space. */
  lab_id?: string | null;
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
  protocol_attested: boolean;
  /** Required: the sharer's name and lab, for credit (trimmed, non-empty). */
  credit_name: string;
  credit_lab: string;
  contact_ok: boolean;
}

/** A row of `labs`. */
export interface Lab {
  id: string;
  name: string;
  pi: string | null;
  institution: string | null;
  /** Null: the default lab limit (`ShareLimits.labs[].limit` has the value in force). */
  limit_bytes: number | null;
  created_by: string;
  created_at: string;
}

/** A row of `lab_members`. */
export interface LabMember {
  lab_id: string;
  user_id: string;
  email: string;
  role: LabRole;
  added_at: string;
}

export interface UsageLimit {
  limit: number;
  used: number;
}

/** The `limits` action: every limit that applies to the signed-in user, in bytes. */
export interface ShareLimits {
  max_share_bytes: number;
  /** Shares `uploading` or `uploaded` allowed at once, and how many are open now. */
  open_max: number;
  open_used: number;
  personal: UsageLimit;
  labs: (UsageLimit & { lab_id: string })[];
  global_free: number;
  /** The lab (and personal-space) limit when no admin override is set. */
  lab_limit_default: number;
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

/** The `upload_start` answer: one PUT, or a multipart upload (possibly resumed). */
export type UploadStart =
  | { mode: 'single'; request: SharePresignedRequest }
  | {
      mode: 'multipart';
      upload_id: string;
      part_size: number;
      n_parts: number;
      /** Parts already stored (resume). */
      done: UploadedPart[];
    };

export interface PartRequest {
  part: number;
  request: SharePresignedRequest;
}

// ---------------------------------------------------------------------------
// Limits mirrored from the edge function (it is the authority)
// ---------------------------------------------------------------------------

const MiB = 1024 * 1024;

/** Files above this size are uploaded in parts. */
export const SHARE_MULTIPART_THRESHOLD = 100 * MiB;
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

/** The `rights_attested` checkbox. */
export const SHARE_RIGHTS_TEXT = 'I am authorized to share this data.';
/** The `protocol_attested` checkbox. */
export const SHARE_PROTOCOL_TEXT = 'The animal work was done under an approved animal protocol.';
/** How shared data is used; shown right above every share form's submit button. */
export const SHARE_USE_TEXT =
  "The data is used only inside the CaLab team, to develop and test the CaLab tools. It is never published or shared with anyone outside CaLab. Members of the lab you share into can see that lab's shares.";

// ---------------------------------------------------------------------------
// File names and kinds
// ---------------------------------------------------------------------------

const DATA_EXTENSIONS = ['.npz', '.npy', '.h5', '.nwb', '.csv', '.json', '.zip'] as const;

/** Accepted file extensions per kind (lower case; matched case-insensitively). */
export const SHARE_KIND_EXTENSIONS: Readonly<Record<ShareKind, readonly string[]>> = {
  'raw-imaging': ['.avi', '.tif', '.tiff', '.mkv', '.calaraw.gz'],
  behavior: ['.csv', '.h5', '.tsv', '.boris', '.mp4', '.avi'],
  traces: DATA_EXTENSIONS,
  results: DATA_EXTENSIONS,
  other: ['.txt', '.md', '.pdf', '.yaml'],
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
  if (name.startsWith('.')) return 'file name may not start with a dot';
  return null;
}

/** True if a file called `name` is accepted as `kind`. */
export function kindAccepts(kind: ShareKind, name: string): boolean {
  const lower = name.toLowerCase();
  if (SHARE_KIND_NAMES[kind]?.includes(lower)) return true;
  return SHARE_KIND_EXTENSIONS[kind].some((e) => lower.length > e.length && lower.endsWith(e));
}

/** Every kind that accepts a file called `name`. */
export function kindsFor(name: string): ShareKind[] {
  return SHARE_KINDS.filter((k) => kindAccepts(k, name));
}

const BEHAVIOR_HINT = /dlc|deeplabcut|boris|moseq|behav|pose|keypoint/i;

/**
 * The most likely kind for a file, from its name; null if no kind accepts it.
 * Ambiguous endings: `.avi` is raw imaging unless the name hints at behavior;
 * `.csv` / `.h5` are behavior if the name hints at it (DeepLabCut, BORIS,
 * Keypoint-MoSeq), otherwise traces; `.zip` and `.json` are results. The user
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
  return kinds[0];
}

/**
 * Why a share's file list would be refused, or null if it is fine. Names are
 * unique case-insensitively (so the files stay distinct on macOS and Windows).
 * The per-share and lab limits come from `getShareLimits`.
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

/** Create a lab; the caller becomes its manager. Returns its id. */
export async function createLab(lab: {
  name: string;
  pi?: string | null;
  institution?: string | null;
}): Promise<string> {
  const r = await call<{ lab_id: string }>('lab_create', lab);
  return r.lab_id;
}

/**
 * Add a user to a lab by email (lab manager or admin). Returns their user id.
 * Fails with status 404 if nobody has signed in with that email yet.
 */
export async function addLabMember(labId: string, email: string, role?: LabRole): Promise<string> {
  const r = await call<{ user_id: string }>('lab_add_member', {
    lab_id: labId,
    email,
    ...(role ? { role } : {}),
  });
  return r.user_id;
}

/** Remove a member from a lab (lab manager or admin); the last manager stays. */
export async function removeLabMember(labId: string, userId: string): Promise<void> {
  await call('lab_remove_member', { lab_id: labId, user_id: userId });
}

/** Register a share; the edge function checks lab membership and every limit. Returns its id. */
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

/** A presigned GET (valid 1 hour) for one file of an uploaded, approved or backed-up share. */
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

/** Delete a share (uploader, lab manager or admin); its files are deleted. */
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

/** Override a lab's byte limit; null returns it to the default. Admin only. */
export async function setLabLimit(labId: string, limitBytes: number | null): Promise<void> {
  await call('set_lab_limit', { lab_id: labId, limit_bytes: limitBytes });
}

// ---------------------------------------------------------------------------
// Lists (RLS reads)
// ---------------------------------------------------------------------------

/**
 * Shares the signed-in user may see, newest first. `lab_id`: a lab's shares,
 * null for the personal space only, left out for all of them.
 */
export async function listShares(filter: { lab_id?: string | null } = {}): Promise<Share[]> {
  const client = await requireClient();
  let query = client.from('shares').select('*');
  if (filter.lab_id === null) query = query.is('lab_id', null);
  else if (filter.lab_id !== undefined) query = query.eq('lab_id', filter.lab_id);
  const { data, error } = await query.order('created_at', { ascending: false });
  if (error) throw new ShareApiError(error.message);
  return (data as Share[]) ?? [];
}

/** Labs the signed-in user belongs to (every lab for an admin), by name. */
export async function listLabs(): Promise<Lab[]> {
  const client = await requireClient();
  const { data, error } = await client.from('labs').select('*').order('name');
  if (error) throw new ShareApiError(error.message);
  return (data as Lab[]) ?? [];
}

/** Members of one lab, in the order they were added. */
export async function listLabMembers(labId: string): Promise<LabMember[]> {
  const client = await requireClient();
  const { data, error } = await client
    .from('lab_members')
    .select('*')
    .eq('lab_id', labId)
    .order('added_at');
  if (error) throw new ShareApiError(error.message);
  return (data as LabMember[]) ?? [];
}

/**
 * Members of every lab the signed-in user may see (all labs for an admin),
 * in one read, by lab and then in the order they were added.
 */
export async function listAllLabMembers(): Promise<LabMember[]> {
  const client = await requireClient();
  const { data, error } = await client
    .from('lab_members')
    .select('*')
    .order('lab_id')
    .order('added_at');
  if (error) throw new ShareApiError(error.message);
  return (data as LabMember[]) ?? [];
}
