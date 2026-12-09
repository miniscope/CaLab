// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { Share } from '@calab/community';
import {
  DEFAULT_LAB_LIMIT_BYTES,
  DEFAULT_SHARE_FILTERS,
  countShareStatuses,
  expectedHeader,
  fetchHead,
  filterShares,
  headLines,
  labLimit,
  labName,
  parseLimitGb,
  percent,
  previewKind,
  statusLabel,
  totalUsage,
  usageByLab,
} from '../lib/shares.ts';

const s = (over: Partial<Share>) => ({ status: 'uploaded', ...over }) as Share;
const enc = (t: string) => new TextEncoder().encode(t);

describe('filters and labels', () => {
  const rows = [
    s({ id: 'a', app: 'cala', lab_id: null }),
    s({ id: 'b', app: 'cabana', lab_id: 'L', status: 'approved' }),
    s({ id: 'c', app: 'cala', lab_id: 'L' }),
  ];

  it('defaults to shares awaiting review', () => {
    expect(filterShares(rows, DEFAULT_SHARE_FILTERS).map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('filters by app and by lab, personal meaning no lab', () => {
    const all = { status: 'all', app: 'all', lab: 'all' } as const;
    expect(filterShares(rows, { ...all, app: 'cabana' }).map((r) => r.id)).toEqual(['b']);
    expect(filterShares(rows, { ...all, lab: 'personal' }).map((r) => r.id)).toEqual(['a']);
    expect(filterShares(rows, { ...all, lab: 'L' }).map((r) => r.id)).toEqual(['b', 'c']);
  });

  it('counts statuses and labels them', () => {
    expect(countShareStatuses(rows)).toMatchObject({ uploaded: 2, approved: 1, deleted: 0 });
    expect(statusLabel('uploaded')).toBe('awaiting review');
    expect(statusLabel('backed_up')).toBe('backed up');
  });

  it('names labs, Personal for none', () => {
    expect(labName([{ id: 'L', name: 'Lab L' }], 'L')).toBe('Lab L');
    expect(labName([], null)).toBe('Personal');
  });
});

describe('usage and limits', () => {
  const rows = [
    s({ lab_id: 'L', declared_bytes: 10 }),
    s({ lab_id: 'L', declared_bytes: 5, status: 'backed_up' }),
    s({ lab_id: 'L', declared_bytes: 100, status: 'rejected' }),
    s({ lab_id: null, declared_bytes: 7, status: 'deleted' }),
    s({ lab_id: null, declared_bytes: 3 }),
  ];

  it('counts every share not rejected or deleted', () => {
    const u = usageByLab(rows);
    expect(u.get('L')).toBe(15);
    expect(u.get(null)).toBe(3);
    expect(totalUsage(rows)).toBe(18);
  });

  it('uses the default limit when a lab has none', () => {
    expect(labLimit({ limit_bytes: null })).toBe(DEFAULT_LAB_LIMIT_BYTES);
    expect(labLimit({ limit_bytes: 42 })).toBe(42);
    expect(percent(5, 100)).toBe('5.0%');
    expect(percent(50, 100)).toBe('50%');
  });

  it('parses a limit in GB', () => {
    expect(parseLimitGb('2')).toBe(2 * 1024 ** 3);
    expect(parseLimitGb(' 0.5 ')).toBe(1024 ** 3 / 2);
    expect(parseLimitGb('0')).toBeNull();
    expect(parseLimitGb('-1')).toBeNull();
    expect(parseLimitGb('1e3')).toBeNull();
    expect(parseLimitGb('')).toBeNull();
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
