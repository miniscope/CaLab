// Stand-ins for the @calab/community backend calls, shared by the tests:
//
//   vi.mock('@calab/community', async (orig) => ({
//     ...(await orig<object>()),
//     ...(await import('./mock-community.ts')).mocks,
//   }));
//
// Everything else (kind rules, constants, field options) stays real.

import { vi } from 'vitest';
import type { Lab, LabMember, Share, ShareLimits } from '@calab/community';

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
  listLabs: vi.fn(),
  listShares: vi.fn(),
  listLabMembers: vi.fn(),
  createLab: vi.fn(),
  addLabMember: vi.fn(),
  removeLabMember: vi.fn(),
  createShare: vi.fn(),
  sha256File: vi.fn(),
  uploadShareFile: vi.fn(),
  finishShare: vi.fn(),
  shareDownloadUrl: vi.fn(),
  deleteShare: vi.fn(),
};

export const ME = { id: 'me', email: 'me@lab.edu' };

export const LAB: Lab = {
  id: 'lab-1',
  name: 'Ziv Lab',
  pi: 'Y. Ziv',
  institution: 'Weizmann',
  limit_bytes: null,
  created_by: ME.id,
  created_at: '2026-11-01T00:00:00Z',
};

export const MEMBERS: LabMember[] = [
  {
    lab_id: LAB.id,
    user_id: ME.id,
    email: ME.email,
    role: 'manager',
    added_at: '2026-11-01T00:00:00Z',
  },
  {
    lab_id: LAB.id,
    user_id: 'other',
    email: 'other@lab.edu',
    role: 'member',
    added_at: '2026-11-02T00:00:00Z',
  },
];

export const LIMITS: ShareLimits = {
  max_share_bytes: 500 * GiB,
  open_max: 3,
  open_used: 1,
  personal: { limit: 500 * GiB, used: 12 * GiB },
  labs: [{ lab_id: LAB.id, limit: 500 * GiB, used: 120 * GiB }],
  global_free: 2048 * GiB,
  lab_limit_default: 500 * GiB,
  global_cap: 3072 * GiB,
  global_used: 1024 * GiB,
};

export function makeShare(p: Partial<Share> & Pick<Share, 'id' | 'status'>): Share {
  return {
    user_id: ME.id,
    uploader_email: p.user_id && p.user_id !== ME.id ? null : ME.email,
    lab_id: null,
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

export const PERSONAL_SHARES: Share[] = [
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
];

export const LAB_SHARES: Share[] = [
  makeShare({
    id: 'l1',
    status: 'approved',
    lab_id: LAB.id,
    user_id: 'other',
    title: 'Open field',
    app: 'general',
    kinds: ['behavior', 'traces'],
    meta: { data_types: ['behavior', 'analyzed'], task: 'open field', annotation_tool: 'SLEAP' },
  }),
];

/** Default answers: a signed-in user with one lab. */
export function resetMocks(): void {
  calls.length = 0;
  auth.user = null;
  for (const m of Object.values(mocks)) if (vi.isMockFunction(m)) m.mockReset();
  mocks.signInForDonation.mockResolvedValue({ error: null });
  mocks.getShareLimits.mockResolvedValue(LIMITS);
  mocks.listLabs.mockResolvedValue([LAB]);
  mocks.listShares.mockImplementation(async (f: { lab_id?: string | null } = {}) =>
    f.lab_id ? LAB_SHARES : PERSONAL_SHARES,
  );
  mocks.listLabMembers.mockResolvedValue(MEMBERS);
  mocks.deleteShare.mockResolvedValue(undefined);
  mocks.addLabMember.mockResolvedValue('new-user');
}

/** Let pending promises and Solid effects run. */
export async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0));
}
