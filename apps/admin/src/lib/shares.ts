// Pure helpers for the Shares and Labs views
// (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md): table
// filters, status labels, usage per lab, and the text-head preview.

import type { Lab, PresignedRequest, Share, ShareApp, ShareStatus } from '@calab/community';
import type { DeclaredRecording } from './donations.ts';

// ---------------------------------------------------------------------------
// Limits (the edge function is the authority; these are its defaults)
// ---------------------------------------------------------------------------

const GiB = 1024 ** 3;
export const BYTES_PER_GB = GiB;
/** `SHARE_LAB_LIMIT_BYTES` default, in force when `labs.limit_bytes` is null. */
export const DEFAULT_LAB_LIMIT_BYTES = 500 * GiB;
/** `SHARE_GLOBAL_CAP_BYTES` default: the whole bucket. */
export const BUCKET_CAP_BYTES = 3 * 1024 * GiB;

// ---------------------------------------------------------------------------
// Statuses and filters
// ---------------------------------------------------------------------------

/** Statuses in lifecycle order, for the filter and the counts. */
export const SHARE_STATUS_ORDER: readonly ShareStatus[] = [
  'uploading',
  'uploaded',
  'approved',
  'backed_up',
  'rejected',
  'deleted',
];

const STATUS_LABELS: Record<ShareStatus, string> = {
  uploading: 'uploading',
  uploaded: 'awaiting review',
  approved: 'approved',
  backed_up: 'backed up',
  rejected: 'rejected',
  deleted: 'deleted',
};

export function statusLabel(s: ShareStatus): string {
  return STATUS_LABELS[s] ?? s;
}

/** Lab filter: every share, the personal spaces only, or one lab's id. */
export type LabFilter = 'all' | 'personal' | string;

export interface ShareFilters {
  status: ShareStatus | 'all';
  app: ShareApp | 'all';
  lab: LabFilter;
}

/** What the Shares view opens with: what needs a decision. */
export const DEFAULT_SHARE_FILTERS: ShareFilters = { status: 'uploaded', app: 'all', lab: 'all' };

export function filterShares(rows: readonly Share[], f: ShareFilters): Share[] {
  return rows.filter(
    (r) =>
      (f.status === 'all' || r.status === f.status) &&
      (f.app === 'all' || r.app === f.app) &&
      (f.lab === 'all' || (f.lab === 'personal' ? r.lab_id === null : r.lab_id === f.lab)),
  );
}

export function countShareStatuses(rows: readonly Share[]): Record<ShareStatus, number> {
  const counts = Object.fromEntries(SHARE_STATUS_ORDER.map((s) => [s, 0])) as Record<
    ShareStatus,
    number
  >;
  for (const r of rows) if (r.status in counts) counts[r.status] += 1;
  return counts;
}

/** A share's lab name; "Personal" for the uploader's personal space. */
export function labName(labs: readonly Pick<Lab, 'id' | 'name'>[], labId: string | null): string {
  if (labId === null) return 'Personal';
  return labs.find((l) => l.id === labId)?.name ?? `lab ${labId.slice(0, 8)}`;
}

/** Who uploaded: their sign-in email, else the credit name, else the start of the user id. */
export function uploaderText(r: Pick<Share, 'user_id' | 'credit_name' | 'uploader_email'>): string {
  if (r.uploader_email) return r.uploader_email;
  const credit = r.credit_name?.trim();
  return credit ? `${credit} (${r.user_id.slice(0, 8)})` : r.user_id.slice(0, 8);
}

/** Only an uploaded share can be approved or rejected (the edge function enforces it too). */
export function canReviewShare(r: Pick<Share, 'status'>): boolean {
  return r.status === 'uploaded';
}

/** The edge function signs downloads only for these statuses. */
export function canDownloadShare(r: Pick<Share, 'status'>): boolean {
  return r.status === 'uploaded' || r.status === 'approved' || r.status === 'backed_up';
}

export function canDeleteShare(r: Pick<Share, 'status'>): boolean {
  return r.status !== 'deleted';
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

/** Shares that hold space: every share not rejected or deleted (as the edge function counts). */
export function holdsSpace(r: Pick<Share, 'status'>): boolean {
  return r.status !== 'rejected' && r.status !== 'deleted';
}

/** Declared bytes held per lab id; the personal spaces together under `null`. */
export function usageByLab(rows: readonly Share[]): Map<string | null, number> {
  const out = new Map<string | null, number>();
  for (const r of rows) {
    if (!holdsSpace(r)) continue;
    out.set(r.lab_id, (out.get(r.lab_id) ?? 0) + (r.declared_bytes ?? 0));
  }
  return out;
}

export function totalUsage(rows: readonly Share[]): number {
  let n = 0;
  for (const r of rows) if (holdsSpace(r)) n += r.declared_bytes ?? 0;
  return n;
}

/** The limit in force for a lab. */
export function labLimit(lab: Pick<Lab, 'limit_bytes'>): number {
  return lab.limit_bytes ?? DEFAULT_LAB_LIMIT_BYTES;
}

/** Used share of a limit as "12%" (one decimal under 10%). */
export function percent(used: number, limit: number): string {
  if (!(limit > 0)) return '-';
  const p = (100 * used) / limit;
  return p < 10 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`;
}

/** A limit typed in GB (binary, like formatBytes) as bytes, or null if not a positive number. */
export function parseLimitGb(text: string): number | null {
  const t = text.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const gb = Number(t);
  if (!(gb > 0) || !Number.isFinite(gb)) return null;
  return Math.round(gb * BYTES_PER_GB);
}

// ---------------------------------------------------------------------------
// Previews
// ---------------------------------------------------------------------------

export type PreviewKind = 'calaraw' | 'text';

const TEXT_EXTENSIONS = ['.csv', '.tsv', '.txt', '.json', '.md'];

/** Which preview a file gets, from its name; null for none. */
export function previewKind(name: string): PreviewKind | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.calaraw.gz')) return 'calaraw';
  if (TEXT_EXTENSIONS.some((e) => lower.endsWith(e))) return 'text';
  return null;
}

/** Bytes fetched for a text preview: the first 64 KiB. */
export const TEXT_HEAD_BYTES = 65536;
/** Lines shown in a text preview. */
export const TEXT_HEAD_LINES = 50;

/**
 * GET the first `maxBytes` of a file through its presigned URL with a Range
 * header. A server that ignores Range sends the whole file; reading stops at
 * `maxBytes` either way. `fetchFn` is injectable for tests.
 */
export async function fetchHead(
  req: PresignedRequest,
  maxBytes: number = TEXT_HEAD_BYTES,
  fetchFn: typeof fetch = fetch,
): Promise<Uint8Array> {
  const res = await fetchFn(req.url, {
    method: 'GET',
    headers: { ...req.headers, Range: `bytes=0-${maxBytes - 1}` },
  });
  if (!res.ok) throw new Error(`download failed (${res.status})`);
  const out = new Uint8Array(maxBytes);
  let n = 0;
  const reader = res.body?.getReader();
  if (!reader) {
    const all = new Uint8Array(await res.arrayBuffer());
    return all.slice(0, maxBytes);
  }
  while (n < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    const take = Math.min(value.length, maxBytes - n);
    out.set(value.subarray(0, take), n);
    n += take;
  }
  await reader.cancel().catch(() => {});
  return out.slice(0, n);
}

export interface TextHead {
  lines: string[];
  /** True when the file goes on past the lines shown. */
  more: boolean;
}

/**
 * The first `maxLines` lines of a file's head. `fileBytes` is the whole file's
 * size: when the head is shorter, its cut-off last line is dropped.
 */
export function headLines(
  head: Uint8Array,
  fileBytes: number,
  maxLines: number = TEXT_HEAD_LINES,
): TextHead {
  let text = new TextDecoder('utf-8').decode(head);
  const cut = head.length < fileBytes;
  if (cut) {
    const nl = text.lastIndexOf('\n');
    text = nl >= 0 ? text.slice(0, nl) : text;
  } else if (text.endsWith('\n')) {
    text = text.slice(0, -1);
  }
  const all = text.length === 0 ? [] : text.split(/\r?\n/);
  return { lines: all.slice(0, maxLines), more: cut || all.length > maxLines };
}

/**
 * The recording fields a cala share declares in `meta` (width, height,
 * n_frames, bytes_per_pixel, fps), for checking a CALARAW chunk header; only
 * numeric ones are kept.
 */
export function expectedHeader(meta: Share['meta']): DeclaredRecording {
  const out: Record<string, number> = {};
  for (const k of ['width', 'height', 'n_frames', 'bytes_per_pixel', 'fps'] as const) {
    const v = meta?.[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out as DeclaredRecording;
}
