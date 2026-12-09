import { beforeEach, describe, expect, it, vi } from 'vitest';

// A fake Supabase client: `functions.invoke` and a chainable, awaitable query.
const invoke = vi.fn();
let queryResult: { data: unknown; error: { message: string } | null } = { data: [], error: null };
const calls: [string, unknown[]][] = [];
function builder(): Record<string, unknown> {
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'order']) {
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
  ShareApiError,
  addLabMember,
  createLab,
  createShare,
  deleteShare,
  finishShare,
  getShareLimits,
  guessKind,
  kindAccepts,
  listAllLabMembers,
  listLabMembers,
  listLabs,
  listShares,
  removeLabMember,
  reviewShare,
  setLabLimit,
  shareDownloadUrl,
  shareFileNameError,
  shareFilesError,
  shareUploadComplete,
  shareUploadParts,
  shareUploadStart,
  type NewShare,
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
      personal: { limit: 1, used: 0 },
      labs: [],
      global_free: 1,
      lab_limit_default: 1,
      global_cap: 2,
      global_used: 1,
    };
    invoke.mockResolvedValueOnce({ data: limits, error: null });
    expect(await getShareLimits()).toEqual(limits);
    expect(lastBody()).toEqual({ action: 'limits' });

    invoke.mockResolvedValueOnce({ data: { lab_id: 'L' }, error: null });
    expect(await createLab({ name: 'Lab', pi: 'P' })).toBe('L');
    expect(lastBody()).toEqual({ action: 'lab_create', name: 'Lab', pi: 'P' });

    invoke.mockResolvedValueOnce({ data: { user_id: 'U' }, error: null });
    expect(await addLabMember('L', 'a@b.c')).toBe('U');
    expect(lastBody()).toEqual({ action: 'lab_add_member', lab_id: 'L', email: 'a@b.c' });

    invoke.mockResolvedValueOnce({ data: { user_id: 'U' }, error: null });
    await addLabMember('L', 'a@b.c', 'manager');
    expect(lastBody()).toEqual({
      action: 'lab_add_member',
      lab_id: 'L',
      email: 'a@b.c',
      role: 'manager',
    });

    invoke.mockResolvedValueOnce({ data: {}, error: null });
    await removeLabMember('L', 'U');
    expect(lastBody()).toEqual({ action: 'lab_remove_member', lab_id: 'L', user_id: 'U' });

    const share: NewShare = {
      lab_id: null,
      app: 'cala',
      kinds: ['raw-imaging'],
      title: 't',
      files: [{ name: 'a.avi', bytes: 3, sha256: 'ab', kind: 'raw-imaging' }],
      benchmark_ok: true,
      rights_attested: true,
      protocol_attested: true,
      credit_name: 'A. Sharer',
      credit_lab: 'Sharer Lab',
      contact_ok: false,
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

    invoke.mockResolvedValueOnce({ data: {}, error: null });
    await setLabLimit('L', null);
    expect(lastBody()).toEqual({ action: 'set_lab_limit', lab_id: 'L', limit_bytes: null });
  });

  it('refuses more than 100 parts per upload_parts call without calling', async () => {
    const parts = Array.from({ length: 101 }, (_, i) => i + 1);
    await expect(shareUploadParts('S', 'a.avi', 'u', parts)).rejects.toThrow(ShareApiError);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("turns an HTTP error into a ShareApiError with the function's message and status", async () => {
    const context = new Response(JSON.stringify({ error: 'no CaLab account for this email yet' }), {
      status: 404,
    });
    invoke.mockResolvedValueOnce({ data: null, error: { message: 'non-2xx', context } });
    const err = await addLabMember('L', 'x@y.z').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ShareApiError);
    expect((err as ShareApiError).message).toBe('no CaLab account for this email yet');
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

describe('lists', () => {
  it('lists every visible share, newest first', async () => {
    queryResult = { data: [{ id: 'a' }], error: null };
    expect(await listShares()).toEqual([{ id: 'a' }]);
    expect(calls).toEqual([
      ['from', ['shares']],
      ['select', ['*']],
      ['order', ['created_at', { ascending: false }]],
    ]);
  });

  it('filters by lab, or to the personal space with null', async () => {
    await listShares({ lab_id: 'L' });
    expect(calls).toContainEqual(['eq', ['lab_id', 'L']]);
    calls.length = 0;
    await listShares({ lab_id: null });
    expect(calls).toContainEqual(['is', ['lab_id', null]]);
    expect(calls.some(([m]) => m === 'eq')).toBe(false);
  });

  it('lists labs by name and one lab’s members', async () => {
    await listLabs();
    expect(calls).toEqual([
      ['from', ['labs']],
      ['select', ['*']],
      ['order', ['name']],
    ]);
    calls.length = 0;
    await listLabMembers('L');
    expect(calls).toEqual([
      ['from', ['lab_members']],
      ['select', ['*']],
      ['eq', ['lab_id', 'L']],
      ['order', ['added_at']],
    ]);
  });

  it('lists the members of every visible lab in one read, by lab then added_at', async () => {
    queryResult = { data: [{ lab_id: 'A', user_id: 'u' }], error: null };
    expect(await listAllLabMembers()).toEqual([{ lab_id: 'A', user_id: 'u' }]);
    expect(calls).toEqual([
      ['from', ['lab_members']],
      ['select', ['*']],
      ['order', ['lab_id']],
      ['order', ['added_at']],
    ]);
    queryResult = { data: null, error: null };
    expect(await listAllLabMembers()).toEqual([]);
  });

  it('turns a database error into a ShareApiError', async () => {
    queryResult = { data: null, error: { message: 'boom' } };
    await expect(listLabs()).rejects.toThrow(ShareApiError);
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
    expect(shareFilesError([f('.a.avi')])).toMatch(/dot/);
    expect(shareFilesError([{ ...f('a.avi'), bytes: -1 }])).toMatch(/size/);
  });
});
