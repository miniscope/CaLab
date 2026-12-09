// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { Share } from '@calab/community';
import {
  BUCKET_CAP_BYTES,
  DEFAULT_SHARE_FILTERS,
  USER_LIMIT_BYTES,
  countShareStatuses,
  expectedHeader,
  fetchHead,
  filterShares,
  headLines,
  percent,
  previewKind,
  statusLabel,
  totalUsage,
  usageByUploader,
} from '../lib/shares.ts';

const s = (over: Partial<Share>) => ({ status: 'uploaded', ...over }) as Share;
const enc = (t: string) => new TextEncoder().encode(t);

describe('filters and labels', () => {
  const rows = [
    s({ id: 'a', app: 'cala' }),
    s({ id: 'b', app: 'cabana', status: 'approved' }),
    s({ id: 'c', app: 'cala' }),
  ];

  it('defaults to shares awaiting review', () => {
    expect(filterShares(rows, DEFAULT_SHARE_FILTERS).map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('filters by app and status', () => {
    const all = { status: 'all', app: 'all' } as const;
    expect(filterShares(rows, { ...all, app: 'cabana' }).map((r) => r.id)).toEqual(['b']);
    expect(filterShares(rows, all).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('counts statuses and labels them', () => {
    expect(countShareStatuses(rows)).toMatchObject({ uploaded: 2, approved: 1, deleted: 0 });
    expect(statusLabel('uploaded')).toBe('awaiting review');
    expect(statusLabel('backed_up')).toBe('backed up');
  });
});

describe('usage and limits', () => {
  const rows = [
    s({ user_id: 'u1', uploader_email: 'a@x.org', declared_bytes: 10 }),
    s({ user_id: 'u1', uploader_email: 'a@x.org', declared_bytes: 5, status: 'backed_up' }),
    s({ user_id: 'u1', uploader_email: 'a@x.org', declared_bytes: 100, status: 'rejected' }),
    s({ user_id: 'u2', uploader_email: null, declared_bytes: 7, status: 'deleted' }),
    s({ user_id: 'u2', uploader_email: null, declared_bytes: 3 }),
    s({ user_id: 'u3', uploader_email: 'c@x.org', declared_bytes: 9, status: 'rejected' }),
  ];

  it('counts every share not rejected or deleted', () => {
    expect(totalUsage(rows)).toBe(18);
  });

  it('sums per uploader, largest first, email or user id as the label', () => {
    expect(usageByUploader(rows)).toEqual([
      { user_id: 'u1', label: 'a@x.org', used: 15 },
      { user_id: 'u2', label: 'u2', used: 3 },
    ]);
    expect(usageByUploader([])).toEqual([]);
  });

  it('has the edge function default limits, in binary units', () => {
    expect(USER_LIMIT_BYTES).toBe(500 * 1024 ** 3);
    expect(BUCKET_CAP_BYTES).toBe(3 * 1024 ** 4);
    expect(percent(5, 100)).toBe('5.0%');
    expect(percent(50, 100)).toBe('50%');
  });
});

describe('previews', () => {
  it('picks the preview by file name', () => {
    expect(previewKind('frames-0000.CALARAW.gz')).toBe('calaraw');
    for (const n of ['a.csv', 'a.tsv', 'a.txt', 'a.json', 'README.md']) {
      expect(previewKind(n)).toBe('text');
    }
    expect(previewKind('pose.h5')).toBeNull();
  });

  it('fetches the head with a Range header and stops at the limit', async () => {
    const fetchFn = vi.fn(async () => new Response(enc('x'.repeat(100)), { status: 200 }));
    const head = await fetchHead(
      { url: 'https://r2/x', headers: { 'x-a': '1' }, expires_in: 60 },
      16,
      fetchFn as unknown as typeof fetch,
    );
    expect(head.length).toBe(16);
    expect(fetchFn).toHaveBeenCalledWith('https://r2/x', {
      method: 'GET',
      headers: { 'x-a': '1', Range: 'bytes=0-15' },
    });
  });

  it('fails on an error status', async () => {
    const fetchFn = vi.fn(async () => new Response('no', { status: 403 }));
    await expect(
      fetchHead({ url: 'u', headers: {}, expires_in: 1 }, 16, fetchFn as unknown as typeof fetch),
    ).rejects.toThrow('download failed (403)');
  });

  it('drops a cut-off last line and caps the line count', () => {
    expect(headLines(enc('a\nb\nc'), 100)).toEqual({ lines: ['a', 'b'], more: true });
    expect(headLines(enc('a\r\nb\n'), 5)).toEqual({ lines: ['a', 'b'], more: false });
    expect(headLines(enc('1\n2\n3\n4'), 7, 2)).toEqual({ lines: ['1', '2'], more: true });
    expect(headLines(enc(''), 0)).toEqual({ lines: [], more: false });
  });

  it('reads declared recording fields from meta', () => {
    expect(expectedHeader({ width: 600, fps: 20, indicator: 'GCaMP6f', height: '4' })).toEqual({
      width: 600,
      fps: 20,
    });
    expect(expectedHeader(null)).toEqual({});
  });
});
