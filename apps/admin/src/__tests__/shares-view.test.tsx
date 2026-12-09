import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import type { Lab, Share } from '@calab/community';

const api = vi.hoisted(() => ({
  listShares: vi.fn(),
  listLabs: vi.fn(),
  reviewShare: vi.fn(),
  deleteShare: vi.fn(),
  shareDownloadUrl: vi.fn(),
}));
vi.mock('@calab/community', () => ({
  ...api,
  SHARE_APPS: ['cala', 'cabana', 'cadecon', 'catune', 'general'],
  DONATION_MAX_CHUNK_BYTES: 100 * 1024 * 1024,
  // One Supabase project for everything: no separate sign-in.
  separateDonationProject: false,
  donationUser: () => null,
  donationAuthLoading: () => false,
  signInForDonation: async () => ({ error: null }),
  signOutDonation: async () => {},
}));
vi.mock('@calab/community-ui', () => ({ AuthGate: () => null }));

import { SharesView } from '../components/SharesView.tsx';

function share(over: Partial<Share>): Share {
  return {
    id: 'aaaaaaaa-0000',
    user_id: 'u1111111-0000',
    uploader_email: 'alice@lab.example',
    lab_id: null,
    app: 'cala',
    kinds: ['raw-imaging'],
    title: 'CA1 session 1',
    notes: null,
    meta: null,
    files: [{ name: 'frames-0000.calaraw.gz', bytes: 2048, sha256: 'ab', kind: 'raw-imaging' }],
    declared_bytes: 2048,
    benchmark_ok: true,
    rights_attested: true,
    protocol_attested: true,
    credit_name: null,
    credit_lab: null,
    contact_ok: true,
    status: 'uploaded',
    review_note: null,
    backup_removed: false,
    created_at: '2026-12-08T10:00:00Z',
    updated_at: '2026-12-08T10:00:00Z',
    uploaded_at: '2026-12-08T10:05:00Z',
    reviewed_at: null,
    backed_up_at: null,
    deleted_at: null,
    ...over,
  };
}

const LAB: Lab = {
  id: 'lab-1',
  name: 'Golshani lab',
  pi: 'P. Golshani',
  institution: 'UCLA',
  limit_bytes: null,
  created_by: 'u1',
  created_at: '2026-12-01T00:00:00Z',
};

const flush = () => new Promise((r) => setTimeout(r, 0));
const buttons = (el: HTMLElement, text: string) =>
  Array.from(el.querySelectorAll('button')).filter((b) => b.textContent?.trim() === text);
const select = (el: HTMLElement, label: string) =>
  Array.from(el.querySelectorAll('label'))
    .find((l) => l.textContent?.startsWith(label))!
    .querySelector('select') as HTMLSelectElement;
const choose = async (s: HTMLSelectElement, value: string) => {
  s.value = value;
  s.dispatchEvent(new Event('change'));
  await flush();
};
const openRow = async (el: HTMLElement, text: string) => {
  const row = Array.from(el.querySelectorAll('tbody tr')).find((r) =>
    r.textContent?.includes(text),
  ) as HTMLElement;
  row.click();
  await flush();
};

describe('SharesView', () => {
  let el: HTMLDivElement;
  let dispose: () => void;

  beforeEach(async () => {
    vi.clearAllMocks();
    api.listShares.mockResolvedValue([
      share({ id: 'aaaaaaaa-0000', title: 'CA1 session 1', status: 'uploaded' }),
      share({
        id: 'bbbbbbbb-0000',
        title: 'Open field DLC',
        status: 'uploaded',
        app: 'cabana',
        kinds: ['behavior'],
        lab_id: 'lab-1',
        credit_name: 'Ada',
        files: [{ name: 'pose_dlc.csv', bytes: 300000, sha256: 'cd', kind: 'behavior' }],
        declared_bytes: 300000,
      }),
      share({ id: 'cccccccc-0000', title: 'Old approved', status: 'approved' }),
    ]);
    api.listLabs.mockResolvedValue([LAB]);
    api.reviewShare.mockResolvedValue(undefined);
    el = document.createElement('div');
    document.body.appendChild(el);
    dispose = render(() => <SharesView />, el);
    await flush();
  });

  afterEach(() => {
    dispose();
    el.remove();
    vi.restoreAllMocks();
  });

  it('renders the columns and shows shares awaiting review by default', () => {
    const headers = Array.from(el.querySelectorAll('thead th')).map((th) => th.textContent ?? '');
    for (const h of ['Created', 'Title', 'App', 'Kinds', 'Lab', 'Uploader', 'Size', 'Files']) {
      expect(headers.some((x) => x.includes(h))).toBe(true);
    }
    expect(el.textContent).toContain('CA1 session 1');
    expect(el.textContent).toContain('Open field DLC');
    expect(el.textContent).not.toContain('Old approved');
    expect(el.textContent).toContain('awaiting review');
    // Lab names: the lab's name, and "Personal" for none.
    expect(el.textContent).toContain('Golshani lab');
    expect(el.textContent).toContain('Personal');
    expect(el.textContent).toContain('alice@lab.example');
  });

  it('filters by status, app and lab', async () => {
    await choose(select(el, 'Status'), 'all');
    expect(el.textContent).toContain('Old approved');
    await choose(select(el, 'App'), 'cabana');
    expect(el.textContent).toContain('Open field DLC');
    expect(el.textContent).not.toContain('CA1 session 1');
    await choose(select(el, 'App'), 'all');
    await choose(select(el, 'Lab'), 'personal');
    expect(el.textContent).not.toContain('Open field DLC');
    expect(el.textContent).toContain('CA1 session 1');
  });

  it('approves and rejects with the note through reviewShare', async () => {
    await openRow(el, 'CA1 session 1');
    expect(document.body.textContent).toContain('Share aaaaaaaa');
    const note = document.querySelector('.drawer textarea') as HTMLTextAreaElement;
    note.value = 'looks good';
    note.dispatchEvent(new InputEvent('input', { bubbles: true }));
    buttons(document.body, 'Approve')[0].click();
    await flush();
    expect(api.reviewShare).toHaveBeenCalledWith('aaaaaaaa-0000', 'approve', 'looks good');
    expect(api.listShares).toHaveBeenCalledTimes(2);

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
    buttons(document.body, 'Reject')[0].click();
    expect(confirmSpy).toHaveBeenCalledOnce();
    expect(api.reviewShare).toHaveBeenCalledTimes(1);
    confirmSpy.mockReturnValueOnce(true);
    note.value = 'motion artefacts';
    note.dispatchEvent(new InputEvent('input', { bubbles: true }));
    buttons(document.body, 'Reject')[0].click();
    await flush();
    expect(api.reviewShare).toHaveBeenLastCalledWith('aaaaaaaa-0000', 'reject', 'motion artefacts');
  });

  it('previews a text file from its first bytes with a Range header', async () => {
    await openRow(el, 'Open field DLC');
    api.shareDownloadUrl.mockResolvedValue({
      url: 'https://r2.example/pose_dlc.csv?sig=1',
      method: 'GET',
      headers: {},
      expires_in: 3600,
    });
    const lines = Array.from({ length: 80 }, (_, i) => `frame,${i}`).join('\n');
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(lines, { status: 206 }));
    buttons(document.body, 'Preview')[0].click();
    await vi.waitFor(() => expect(document.querySelector('.share-preview__text')).not.toBeNull());
    expect(api.shareDownloadUrl).toHaveBeenCalledWith('bbbbbbbb-0000', 'pose_dlc.csv');
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://r2.example/pose_dlc.csv?sig=1');
    expect((init?.headers as Record<string, string>).Range).toBe('bytes=0-65535');
    const text = document.querySelector('.share-preview__text')!.textContent!;
    expect(text.split('\n')).toHaveLength(50);
    expect(text.startsWith('frame,0')).toBe(true);
  });

  it('deletes only after confirming', async () => {
    await openRow(el, 'CA1 session 1');
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    buttons(document.body, 'Delete share')[0].click();
    expect(api.deleteShare).not.toHaveBeenCalled();
    confirmSpy.mockReturnValue(true);
    api.deleteShare.mockResolvedValue(undefined);
    buttons(document.body, 'Delete share')[0].click();
    await flush();
    expect(api.deleteShare).toHaveBeenCalledWith('aaaaaaaa-0000');
  });
});
