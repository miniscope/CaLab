// Pure helpers for the Shares view
// (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md): table
// filters, status labels, usage per uploader, and the text-head preview.

import type { PresignedRequest, Share, ShareApp, ShareStatus } from '@calab/community';
import type { DeclaredRecording } from './donations.ts';

// ---------------------------------------------------------------------------
// Limits (the edge function is the authority; these are its defaults)
// ---------------------------------------------------------------------------

const GiB = 1024 ** 3;
const TiB = 1024 * GiB;
/** `SHARE_USER_LIMIT_BYTES` default: each login's storage. */
export const USER_LIMIT_BYTES = 500 * GiB;
/** `SHARE_GLOBAL_CAP_BYTES` default: what R2 may hold at once, waiting for the lab server. */
export const BUCKET_CAP_BYTES = 1 * TiB;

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

export interface ShareFilters {
  status: ShareStatus | 'all';
  app: ShareApp | 'all';
}

/** What the Shares view opens with: what needs a decision. */
export const DEFAULT_SHARE_FILTERS: ShareFilters = { status: 'uploaded', app: 'all' };

export function filterShares(rows: readonly Share[], f: ShareFilters): Share[] {
  return rows.filter(
    (r) => (f.status === 'all' || r.status === f.status) && (f.app === 'all' || r.app === f.app),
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

/** The lab server holds the share's files, and R2 does not. */
export function onLabServer(r: Pick<Share, 'status' | 'backed_up_at'>): boolean {
  return holdsStorage(r) && r.backed_up_at !== null && r.backed_up_at !== undefined;
}

/** The edge function signs downloads for a finished share while R2 holds its files. */
export function canDownloadShare(r: Pick<Share, 'status' | 'backed_up_at'>): boolean {
  const finished = r.status === 'uploaded' || r.status === 'approved' || r.status === 'backed_up';
  return finished && !onLabServer(r);
}

/**
 * The share's folder under the lab server's backup root, or null while R2
 * holds the files: unreviewed shares sit apart until the lab server files an
 * approved one with the reviewed shares (status `backed_up`).
 */
export function labServerFolder(
  r: Pick<Share, 'id' | 'user_id' | 'status' | 'backed_up_at'>,
): string | null {
  if (!onLabServer(r)) return null;
  const folder = `${r.user_id}/${r.id}`;
  return r.status === 'backed_up' ? folder : `unreviewed/${folder}`;
}

/** Where a share's files are, for the table. */
export function whereText(r: Pick<Share, 'status' | 'backed_up_at'>): string {
  if (!holdsStorage(r)) return '-';
  if (onLabServer(r)) return 'lab server';
  return r.status === 'uploading' ? 'R2 (uploading)' : 'R2';
}

export function canDeleteShare(r: Pick<Share, 'status'>): boolean {
  return r.status !== 'deleted';
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

/** Shares that count against storage: every share not rejected or deleted (as the edge function counts). */
export function holdsStorage(r: Pick<Share, 'status'>): boolean {
  return r.status !== 'rejected' && r.status !== 'deleted';
}

export function totalUsage(rows: readonly Share[]): number {
  let n = 0;
  for (const r of rows) if (holdsStorage(r)) n += r.declared_bytes ?? 0;
  return n;
}

/** Declared bytes R2 holds: the shares the lab server has not pulled yet (the bucket cap counts these). */
export function bucketUsage(rows: readonly Share[]): number {
  let n = 0;
  for (const r of rows) if (holdsStorage(r) && !onLabServer(r)) n += r.declared_bytes ?? 0;
  return n;
}

/** One uploader's storage use. */
export interface UploaderUsage {
  user_id: string;
  /** Their sign-in email (from the first row that has one), else the user id. */
  label: string;
  used: number;
}

/**
 * Declared bytes held per uploader (shares not rejected or deleted), largest
 * first; ties by label. Uploaders with nothing held are left out.
 */
export function usageByUploader(rows: readonly Share[]): UploaderUsage[] {
  const by = new Map<string, UploaderUsage>();
  for (const r of rows) {
    if (!holdsStorage(r)) continue;
    const u = by.get(r.user_id) ?? { user_id: r.user_id, label: '', used: 0 };
    u.used += r.declared_bytes ?? 0;
    if (!u.label && r.uploader_email) u.label = r.uploader_email;
    by.set(r.user_id, u);
  }
  return [...by.values()]
    .map((u) => ({ ...u, label: u.label || u.user_id }))
    .sort((a, b) => b.used - a.used || a.label.localeCompare(b.label));
}

/** Used share of a limit as "12%" (one decimal under 10%). */
export function percent(used: number, limit: number): string {
  if (!(limit > 0)) return '-';
  const p = (100 * used) / limit;
  return p < 10 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`;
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
