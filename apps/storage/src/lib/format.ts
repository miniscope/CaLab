// Labels and number formats for the Storage page.

import type { Share, ShareKind, ShareStatus } from '@calab/community';
import type { Tone } from '@calab/ui';

const KiB = 1024;

/** Bytes in binary units, labelled kB / MB / GB / TB as the limits are (500 GB = 500 GiB). */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < KiB) return `${n} B`;
  if (n < KiB ** 2) return `${Math.max(1, Math.round(n / KiB))} kB`;
  if (n < KiB ** 3) return `${(n / KiB ** 2).toFixed(n < 10 * KiB ** 2 ? 1 : 0)} MB`;
  if (n < KiB ** 4) return `${(n / KiB ** 3).toFixed(1)} GB`;
  return `${(n / KiB ** 4).toFixed(2)} TB`;
}

/** A date as `8 Dec 2026` in the reader's locale. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export const STATUS_LABEL: Record<ShareStatus, string> = {
  uploading: 'uploading',
  uploaded: 'awaiting review',
  approved: 'approved',
  backed_up: 'backed up',
  rejected: 'rejected',
  deleted: 'deleted',
};

export const STATUS_TONE: Record<ShareStatus, Tone> = {
  uploading: 'accent',
  uploaded: 'neutral',
  approved: 'ok',
  backed_up: 'ok',
  rejected: 'critical',
  deleted: 'neutral',
};

/** What each status means, for the badge's tooltip. */
export const STATUS_HELP: Record<ShareStatus, string> = {
  uploading: 'The upload has not finished yet. Unfinished uploads are removed after 48 hours.',
  uploaded: 'Uploaded. The CaLab team reviews it next.',
  approved: 'Reviewed and approved. It is backed up to the lab server next.',
  backed_up: 'Approved and backed up to the lab server. The files stay here too.',
  rejected: 'The CaLab team did not accept this share; its files were deleted.',
  deleted: 'Deleted; its files are gone.',
};

/** Statuses whose files can be downloaded. */
export const DOWNLOADABLE: ReadonlySet<ShareStatus> = new Set([
  'uploaded',
  'approved',
  'backed_up',
]);

export const KIND_LABEL: Record<ShareKind, string> = {
  'raw-imaging': 'Raw imaging',
  behavior: 'Behavior',
  traces: 'Traces',
  results: 'Results',
  other: 'Other',
};

/** A string meta field, trimmed, or null. */
function metaText(share: Share, key: string): string | null {
  const v = share.meta?.[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

/**
 * What a share holds, in a few words for the shares table: its kinds, then the
 * behavior task and the analysis tool when given, and "from cala" for cala's
 * in-app shares. E.g. "Behavior, Traces · open field · DeepLabCut".
 */
export function shareSummary(share: Share): string {
  const parts = [share.kinds.map((k) => KIND_LABEL[k] ?? k).join(', ')];
  for (const key of ['task', 'annotation_tool', 'analysis_tool']) {
    const v = metaText(share, key);
    if (v) parts.push(v);
  }
  if (share.app === 'cala') parts.push('from cala');
  return parts.filter((p) => p !== '').join(' · ');
}
