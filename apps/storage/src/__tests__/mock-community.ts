// Stand-ins for the @calab/community backend calls, shared by the tests:
//
//   vi.mock('@calab/community', async (orig) => ({
//     ...(await orig<object>()),
//     ...(await import('./mock-community.ts')).mocks,
//   }));
//
// Everything else (kind rules, constants, field options) stays real.

import { vi } from 'vitest';
import { SHARE_TERMS_VERSION, type Share, type ShareLimits } from '@calab/community';

export const GiB = 1024 ** 3;

export const auth = {
  user: null as { id: string; email: string; is_anonymous?: boolean } | null,
};

/** Calls in order, for the submit-flow test. */
export const calls: string[] = [];

export const mocks = {
  donationEnabled: true,
  donationUser: () => auth.user,
  donationAuthLoading: () => false,
  donationAuthError: () => null,
  isDonationAuthReturn: () => false,
  initDonationAuth: vi.fn(),
  signInForDonation: vi.fn(async () => ({ error: null })),
  signOutDonation: vi.fn(async () => {}),
  getShareLimits: vi.fn(),
  listShares: vi.fn(),
  createShare: vi.fn(),
  sha256File: vi.fn(),
  uploadShareFile: vi.fn(),
  finishShare: vi.fn(),
  shareDownloadUrl: vi.fn(),
  deleteShare: vi.fn(),
};

export const ME = { id: 'me', email: 'me@lab.edu' };

export const LIMITS: ShareLimits = {
  max_share_bytes: 500 * GiB,
  open_max: 3,
  open_used: 1,
  user: { limit: 500 * GiB, used: 12 * GiB },
  global_free: 2048 * GiB,
  global_cap: 3072 * GiB,
  global_used: 1024 * GiB,
};

export function makeShare(p: Partial<Share> & Pick<Share, 'id' | 'status'>): Share {
  return {
    user_id: ME.id,
    uploader_email: p.user_id && p.user_id !== ME.id ? 'other@lab.edu' : ME.email,
    app: 'cala',
    kinds: ['raw-imaging'],
    title: `Share ${p.id}`,
    notes: null,
    meta: null,
    files: [{ name: '0.avi', bytes: 2 * GiB, sha256: 'a'.repeat(64), kind: 'raw-imaging' }],
    declared_bytes: 2 * GiB,
    benchmark_ok: false,
    rights_attested: true,
    protocol_attested: true,
    credit_name: null,
    credit_lab: null,
    contact_ok: false,
    terms_version: SHARE_TERMS_VERSION,
    review_note: null,
    backup_removed: false,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    uploaded_at: '2026-12-01T10:00:00Z',
    reviewed_at: null,
    backed_up_at: null,
    deleted_at: null,
    ...p,
  };
}

export const SHARES: Share[] = [
  makeShare({ id: 's1', status: 'uploaded', title: 'CA1 session' }),
  makeShare({
    id: 's2',
    status: 'backed_up',
    title: 'Old session',
    app: 'general',
    kinds: ['traces'],
    meta: { data_types: ['analyzed'], analysis_tool: 'CaTune', deconvolved: true },
    credit_name: 'A. Sharer',
    credit_lab: 'Sharer Lab',
  }),
  makeShare({ id: 's3', status: 'rejected', title: 'Duplicate' }),
  makeShare({ id: 's4', status: 'deleted', title: 'Gone' }),
  // Another user's share: RLS returns it to an admin only; the page leaves it out.
  makeShare({ id: 'o1', status: 'approved', user_id: 'other', title: 'Not mine' }),
];

/** Default answers: a signed-in user with some shares. */
export function resetMocks(): void {
  calls.length = 0;
  auth.user = null;
  for (const m of Object.values(mocks)) if (vi.isMockFunction(m)) m.mockReset();
  mocks.signInForDonation.mockResolvedValue({ error: null });
  mocks.getShareLimits.mockResolvedValue(LIMITS);
  mocks.listShares.mockResolvedValue(SHARES);
  mocks.deleteShare.mockResolvedValue(undefined);
}

/** Let pending promises and Solid effects run. */
export async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0));
}
