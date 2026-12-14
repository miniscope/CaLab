import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureRequested, FIXTURE_MODE } from '../lib/fixture/flag.ts';
import { SHARE_TERMS_VERSION } from '@calab/community';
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

  it('serves a user, five shares in every status, and a fake upload', async () => {
    vi.useFakeTimers();
    localStorage.clear();
    const { installFixtureBackend } = await import('../lib/fixture/backend.ts');
    installFixtureBackend();
    const settle = async <T>(p: Promise<T>): Promise<T> => {
      await vi.advanceTimersByTimeAsync(10_000);
      return p;
    };
    expect(api.user()?.email).toBe('you@example.org');
    const all = await settle(api.listShares());
    expect(new Set(all.map((s) => s.status))).toEqual(
      new Set(['uploading', 'uploaded', 'approved', 'backed_up', 'rejected']),
    );
    expect(all).toHaveLength(5);
    expect(all.every((s) => s.user_id === api.user()?.id)).toBe(true);
    const limits = await settle(api.getShareLimits());
    expect(limits.open_used).toBe(2);
    expect(limits.user.used).toBeGreaterThan(0);
    expect(limits.user.limit).toBe(500 * 1024 ** 3);

    // Sample shares say what they hold (data types and their fields) and carry credit.
    const behavior = all.find((s) => s.kinds.includes('behavior'))!;
    expect(behavior.meta).toMatchObject({ task: 'open field', annotation_tool: 'DeepLabCut' });
    // Raw imaging shares carry the required fields, fps as a number.
    const raw = all.filter((s) => s.kinds.includes('raw-imaging'));
    for (const s of raw) {
      expect(typeof s.meta?.fps).toBe('number');
      for (const k of ['indicator', 'species', 'brain_region', 'scope']) {
        expect(s.meta?.[k]).toBeTruthy();
      }
    }
    expect(all.every((s) => s.credit_name && s.credit_lab)).toBe(true);
    expect(all.filter((s) => s.app !== 'cala').every((s) => s.app === 'general')).toBe(true);

    const file = new File([new Uint8Array(1000)], 'x.npz');
    const newShare = {
      app: 'general' as const,
      kinds: ['traces' as const],
      title: 't',
      meta: { data_types: ['analyzed'] },
      files: [{ name: 'x.npz', bytes: 1000, sha256: '0'.repeat(64), kind: 'traces' as const }],
      benchmark_ok: true,
      terms_accepted: true,
      rights_attested: true,
      protocol_attested: true,
      credit_name: 'Jane Doe',
      credit_lab: 'Doe Lab',
      contact_ok: true,
      terms_version: SHARE_TERMS_VERSION,
    };
    const refused = expect(api.createShare({ ...newShare, credit_lab: ' ' })).rejects.toThrow(
      'credit_lab is required',
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await refused;
    const oldTerms = expect(api.createShare({ ...newShare, terms_version: 'old' })).rejects.toThrow(
      'terms_version',
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await oldTerms;
    const notAgreed = expect(
      api.createShare({ ...newShare, terms_accepted: false }),
    ).rejects.toThrow('terms_accepted');
    await vi.advanceTimersByTimeAsync(10_000);
    await notAgreed;
    const id = await settle(api.createShare(newShare));
    const progress: number[] = [];
    await settle(api.uploadShareFile(id, file, { onProgress: (s) => progress.push(s) }));
    expect(progress.at(-1)).toBe(1000);
    expect(await settle(api.finishShare(id))).toBe('uploaded');
  });
});
