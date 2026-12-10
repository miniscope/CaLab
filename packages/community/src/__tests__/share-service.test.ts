import { beforeEach, describe, expect, it, vi } from 'vitest';

// A fake Supabase client: `functions.invoke` and a chainable, awaitable query.
const invoke = vi.fn();
let queryResult: { data: unknown; error: { message: string } | null } = { data: [], error: null };
const calls: [string, unknown[]][] = [];
function builder(): Record<string, unknown> {
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'is', 'order']) {
    b[m] = (...args: unknown[]) => {
      calls.push([m, args]);
      return b;
    };
  }
  b.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(queryResult).then(resolve, reject);
  return b;
}
const from = vi.fn((table: string) => {
  calls.push(['from', [table]]);
  return builder();
});
const getDonationSupabase = vi.fn(async (): Promise<unknown> => ({ functions: { invoke }, from }));
vi.mock('../donation-auth.ts', () => ({ getDonationSupabase: () => getDonationSupabase() }));

import {
  createShare,
  deleteShare,
  finishShare,
  getShareLimits,
  guessKind,
  kindAccepts,
  listShares,
  newAccountNote,
  newPoolError,
  type NewShare,
  reviewShare,
  ShareApiError,
  shareDownloadUrl,
  shareFileNameError,
  shareFilesError,
  type ShareLimits,
  shareUploadComplete,
  shareUploadParts,
  shareUploadStart,
} from '../share-service.ts';

beforeEach(() => {
  invoke.mockReset();
  from.mockClear();
  calls.length = 0;
  queryResult = { data: [], error: null };
});

/** The body of the last `share` invoke. */
function lastBody(): Record<string, unknown> {
  const [name, opts] = invoke.mock.calls.at(-1)!;
  expect(name).toBe('share');
  return (opts as { body: Record<string, unknown> }).body;
}

describe('edge function calls', () => {
  it('sends each action with its fields and unwraps the answer', async () => {
    const limits = {
      max_share_bytes: 1,
      open_max: 3,
      open_used: 0,
      user: { limit: 1, used: 0 },
      global_free: 1,
      global_cap: 2,
      global_used: 1,
    };
    invoke.mockResolvedValueOnce({ data: limits, error: null });
    expect(await getShareLimits()).toEqual(limits);
    expect(lastBody()).toEqual({ action: 'limits' });

    const share: NewShare = {
      app: 'cala',
      kinds: ['raw-imaging'],
      title: 't',
      files: [{ name: 'a.avi', bytes: 3, sha256: 'ab', kind: 'raw-imaging' }],
      benchmark_ok: true,
      terms_accepted: true,
      rights_attested: true,
      protocol_attested: true,
      credit_name: 'A. Sharer',
      credit_lab: 'Sharer Lab',
      contact_ok: false,
      terms_version: '2026-12-v2',
    };
    invoke.mockResolvedValueOnce({ data: { share_id: 'S' }, error: null });
    expect(await createShare(share)).toBe('S');
    expect(lastBody()).toEqual({ action: 'create', ...share });

    const start = { mode: 'multipart', upload_id: 'u', part_size: 2, n_parts: 2, done: [] };
    invoke.mockResolvedValueOnce({ data: start, error: null });
    expect(await shareUploadStart('S', 'a.avi')).toEqual(start);
    expect(lastBody()).toEqual({ action: 'upload_start', share_id: 'S', name: 'a.avi' });

    const requests = [
      { part: 1, request: { url: 'x', method: 'PUT', headers: {}, expires_in: 1 } },
    ];
    invoke.mockResolvedValueOnce({ data: { requests }, error: null });
    expect(await shareUploadParts('S', 'a.avi', 'u', [1])).toEqual(requests);
    expect(lastBody()).toEqual({
      action: 'upload_parts',
      share_id: 'S',
      name: 'a.avi',
      upload_id: 'u',
      parts: [1],
    });

    invoke.mockResolvedValueOnce({ data: {}, error: null });
    await shareUploadComplete('S', 'a.avi', 'u', [
      { part: 2, etag: '"b"' },
      { part: 1, etag: '"a"' },
    ]);
    expect(lastBody()).toEqual({
      action: 'upload_complete',
      share_id: 'S',
      name: 'a.avi',
      upload_id: 'u',
      parts: [
        { part: 1, etag: '"a"' },
        { part: 2, etag: '"b"' },
      ],
    });

    invoke.mockResolvedValueOnce({ data: { status: 'uploaded' }, error: null });
    expect(await finishShare('S')).toBe('uploaded');
    expect(lastBody()).toEqual({ action: 'finish', share_id: 'S' });

    const get = { url: 'g', method: 'GET', headers: {}, expires_in: 3600 };
    invoke.mockResolvedValueOnce({ data: { request: get }, error: null });
    expect(await shareDownloadUrl('S', 'a.avi')).toEqual(get);
    expect(lastBody()).toEqual({ action: 'download_url', share_id: 'S', name: 'a.avi' });

    invoke.mockResolvedValueOnce({ data: {}, error: null });
    await deleteShare('S');
    expect(lastBody()).toEqual({ action: 'delete', share_id: 'S' });

    invoke.mockResolvedValueOnce({ data: {}, error: null });
    await reviewShare('S', 'reject');
    expect(lastBody()).toEqual({ action: 'review', share_id: 'S', decision: 'reject', note: null });
  });

  it('refuses more than 100 parts per upload_parts call without calling', async () => {
    const parts = Array.from({ length: 101 }, (_, i) => i + 1);
    await expect(shareUploadParts('S', 'a.avi', 'u', parts)).rejects.toThrow(ShareApiError);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("turns an HTTP error into a ShareApiError with the function's message and status", async () => {
    const context = new Response(JSON.stringify({ error: 'share not found' }), {
      status: 404,
    });
    invoke.mockResolvedValueOnce({ data: null, error: { message: 'non-2xx', context } });
    const err = await deleteShare('S').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ShareApiError);
    expect((err as ShareApiError).message).toBe('share not found');
    expect((err as ShareApiError).status).toBe(404);
  });

  it("keeps the SDK's message when the error body is not JSON", async () => {
    const context = new Response('<html>', { status: 502 });
    invoke.mockResolvedValueOnce({
      data: null,
      error: { message: 'Edge Function failed', context },
    });
    await expect(deleteShare('S')).rejects.toMatchObject({
      message: 'Edge Function failed',
      status: 502,
    });
  });

  it('reports a network error without a status', async () => {
    invoke.mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } });
    await expect(finishShare('S')).rejects.toMatchObject({
      message: 'Failed to fetch',
      status: null,
    });
  });

  it('fails clearly when sharing is not configured', async () => {
    getDonationSupabase.mockResolvedValueOnce(null);
    await expect(getShareLimits()).rejects.toThrow('Sharing is not configured');
  });
});

describe('new accounts', () => {
  const GiB = 1024 ** 3;
  const base: ShareLimits = {
    max_share_bytes: 25 * GiB,
    open_max: 1,
    open_used: 0,
    user: { limit: 25 * GiB, used: 0 },
    global_free: 1000 * GiB,
    global_cap: 3000 * GiB,
    global_used: 2000 * GiB,
  };
  const gib = (n: number) => `${n / GiB} GiB`;

  it('newAccountNote: only for a new account with less than the full storage', () => {
    expect(newAccountNote({ ...base, tier: 'new', full_user_limit: 500 * GiB }, gib)).toBe(
      'New accounts start with 25 GiB, so start with a small share. The full 500 GiB opens once the CaLab team has approved your first share.',
    );
    expect(
      newAccountNote({ ...base, tier: 'approved', full_user_limit: 500 * GiB }, gib),
    ).toBeNull();
    expect(newAccountNote({ ...base, tier: 'new', full_user_limit: 25 * GiB }, gib)).toBeNull();
    expect(newAccountNote(base, gib)).toBeNull();
  });

  it('newPoolError: only when the share is above what new accounts may still add', () => {
    expect(newPoolError({ ...base, new_pool_free: 5 * GiB }, 6 * GiB)).toMatch(/first shares/);
    expect(newPoolError({ ...base, new_pool_free: 5 * GiB }, 5 * GiB)).toBeNull();
    expect(newPoolError({ ...base, new_pool_free: null }, 6 * GiB)).toBeNull();
    expect(newPoolError(base, 6 * GiB)).toBeNull();
  });
});

describe('lists', () => {
  it('lists every visible share but deleted ones, newest first', async () => {
    queryResult = { data: [{ id: 'a' }], error: null };
    expect(await listShares()).toEqual([{ id: 'a' }]);
    expect(calls).toEqual([
      ['from', ['shares']],
      ['select', ['*']],
      ['neq', ['status', 'deleted']],
      ['order', ['created_at', { ascending: false }]],
    ]);
  });

  it('lists deleted shares too when asked', async () => {
    await listShares({ includeDeleted: true });
    expect(calls).toEqual([
      ['from', ['shares']],
      ['select', ['*']],
      ['order', ['created_at', { ascending: false }]],
    ]);
  });

  it('turns a database error into a ShareApiError', async () => {
    queryResult = { data: null, error: { message: 'boom' } };
    await expect(listShares()).rejects.toThrow(ShareApiError);
  });

  it('returns [] for a null result', async () => {
    queryResult = { data: null, error: null };
    expect(await listShares()).toEqual([]);
  });
});

describe('file names and kinds', () => {
  it('validates names as the edge function does', () => {
    expect(shareFileNameError('rec 01_a-b.avi')).toBeNull();
    expect(shareFileNameError('')).not.toBeNull();
    expect(shareFileNameError('a'.repeat(200))).toBeNull();
    expect(shareFileNameError('a'.repeat(201))).not.toBeNull();
    expect(shareFileNameError('.hidden.csv')).not.toBeNull();
    for (const name of ['-rf.avi', ' a.avi', '_a.avi']) {
      expect(shareFileNameError(name)).toBe('file name must start with a letter or a digit');
    }
    expect(shareFileNameError('a-b _c.avi')).toBeNull();
    expect(shareFileNameError('dir/a.avi')).not.toBeNull();
    expect(shareFileNameError('ä.avi')).not.toBeNull();
  });

  it('accepts endings per kind, case-insensitively', () => {
    expect(kindAccepts('raw-imaging', 'frames-0001.calaraw.gz')).toBe(true);
    expect(kindAccepts('raw-imaging', '0.AVI')).toBe(true);
    expect(kindAccepts('raw-imaging', 'timeStamps.csv')).toBe(true);
    expect(kindAccepts('raw-imaging', 'other.csv')).toBe(false);
    expect(kindAccepts('raw-imaging', 'metaData.json')).toBe(true);
    expect(kindAccepts('raw-imaging', 'x.gz')).toBe(false);
    expect(kindAccepts('other', 'notes.yaml')).toBe(true);
    expect(kindAccepts('other', 'run.exe')).toBe(false);
    expect(kindAccepts('other', '.pdf')).toBe(false);
  });

  it('guesses the likely kind from the name', () => {
    expect(guessKind('0.avi')).toBe('raw-imaging');
    expect(guessKind('stack.TIFF')).toBe('raw-imaging');
    expect(guessKind('frames-0003.calaraw.gz')).toBe('raw-imaging');
    expect(guessKind('timeStamps.csv')).toBe('raw-imaging');
    expect(guessKind('metaData.json')).toBe('raw-imaging');
    expect(guessKind('meta.json')).toBe('raw-imaging');
    expect(guessKind('behavCam.avi')).toBe('behavior');
    expect(guessKind('mouse1DLC_resnet50.h5')).toBe('behavior');
    expect(guessKind('session.boris')).toBe('behavior');
    expect(guessKind('arena.mp4')).toBe('behavior');
    expect(guessKind('M1.slp')).toBe('behavior');
    expect(guessKind('M1_tracking.npy')).toBe('behavior');
    expect(guessKind('arena.mov')).toBe('behavior');
    expect(guessKind('ephys.mat')).toBe('other');
    expect(guessKind('traces.csv')).toBe('traces');
    expect(guessKind('C.npy')).toBe('traces');
    expect(guessKind('results.zip')).toBe('results');
    expect(guessKind('params.json')).toBe('results');
    expect(guessKind('README.md')).toBe('other');
    expect(guessKind('setup.exe')).toBeNull();
  });

  it('checks a whole file list', () => {
    const f = (name: string, kind: 'raw-imaging' | 'other' = 'raw-imaging') => ({
      name,
      bytes: 1,
      sha256: 'x',
      kind,
    });
    expect(shareFilesError([f('a.avi'), f('timeStamps.csv')])).toBeNull();
    expect(shareFilesError([])).not.toBeNull();
    expect(shareFilesError([f('a.avi'), f('a.avi')])).toMatch(/twice/);
    expect(shareFilesError([f('a.avi'), f('A.AVI')])).toMatch(/twice/);
    expect(shareFilesError([{ ...f('a.avi'), bytes: 0 }])).toMatch(/empty/);
    expect(shareFilesError([f('a.avi', 'other')])).toMatch(/not accepted/);
    expect(shareFilesError([f('.a.avi')])).toMatch(/start with a letter or a digit/);
    expect(shareFilesError([{ ...f('a.avi'), bytes: -1 }])).toMatch(/size/);
  });
});
