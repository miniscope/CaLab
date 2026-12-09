import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureRequested, FIXTURE_MODE } from '../lib/fixture/flag.ts';
import { api } from '../lib/api.ts';

vi.mock('uplot', () => ({ default: class {} }));

describe('fixture flag', () => {
  it('needs a dev server and ?fixture=1', () => {
    expect(fixtureRequested(true, '?fixture=1')).toBe(true);
    expect(fixtureRequested(true, '?fixture=0')).toBe(false);
    expect(fixtureRequested(false, '?fixture=1')).toBe(false);
    expect(FIXTURE_MODE).toBe(false);
  });
});

describe('fixture backend', () => {
  afterEach(() => vi.useRealTimers());

  it('serves a user, two spaces, shares in every status, and a fake upload', async () => {
    vi.useFakeTimers();
    localStorage.clear();
    const { installFixtureBackend } = await import('../lib/fixture/backend.ts');
    installFixtureBackend();
    const settle = async <T>(p: Promise<T>): Promise<T> => {
      await vi.advanceTimersByTimeAsync(10_000);
      return p;
    };
    expect(api.user()?.email).toBe('you@lab.example');
    const labs = await settle(api.listLabs());
    expect(labs).toHaveLength(1);
    expect(await settle(api.listLabMembers(labs[0].id))).toHaveLength(2);
    const all = await settle(api.listShares());
    expect(new Set(all.map((s) => s.status))).toEqual(
      new Set(['uploading', 'uploaded', 'approved', 'backed_up', 'rejected']),
    );
    const limits = await settle(api.getShareLimits());
    expect(limits.open_used).toBe(1);
    expect(limits.personal.used).toBeGreaterThan(0);

    const file = new File([new Uint8Array(1000)], 'x.npz');
    const id = await settle(
      api.createShare({
        app: 'general',
        kinds: ['traces'],
        title: 't',
        files: [{ name: 'x.npz', bytes: 1000, sha256: '0'.repeat(64), kind: 'traces' }],
        benchmark_ok: false,
        rights_attested: true,
        protocol_attested: true,
        contact_ok: false,
      }),
    );
    const progress: number[] = [];
    await settle(api.uploadShareFile(id, file, { onProgress: (s) => progress.push(s) }));
    expect(progress.at(-1)).toBe(1000);
    expect(await settle(api.finishShare(id))).toBe('uploaded');
  });
});
