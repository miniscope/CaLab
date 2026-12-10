import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import type { Share } from '@calab/community';

const api = vi.hoisted(() => ({
  listShares: vi.fn(),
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
    terms_version: '2026-12-v1',
    terms_accepted: null,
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
        user_id: 'u2222222-0000',
        uploader_email: 'ada@lab.example',
        credit_name: 'Ada',
        files: [{ name: 'pose_dlc.csv', bytes: 300000, sha256: 'cd', kind: 'behavior' }],
        declared_bytes: 300000,
      }),
      // Pulled by the lab server before its review, approved since.
      share({
        id: 'cccccccc-0000',
        title: 'Old approved',
        status: 'approved',
        backed_up_at: '2026-12-08T11:00:00Z',
      }),
      share({
        id: 'dddddddd-0000',
        title: 'Rejected',
        status: 'rejected',
        user_id: 'u3333333-0000',
        uploader_email: 'eve@lab.example',
        declared_bytes: 10 ** 9,
      }),
    ]);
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
    for (const h of ['Created', 'Title', 'App', 'Kinds', 'Uploader', 'Size', 'Files']) {
      expect(headers.some((x) => x.includes(h))).toBe(true);
    }
    expect(headers.some((x) => x.includes('Lab'))).toBe(false);
    expect(el.textContent).toContain('CA1 session 1');
    expect(el.textContent).toContain('Open field DLC');
    expect(el.textContent).not.toContain('Old approved');
    expect(el.textContent).toContain('awaiting review');
    expect(el.textContent).toContain('alice@lab.example');
  });

  it('sums what R2 still holds and the storage per uploader, leaving out rejected shares', () => {
    const usage = el.querySelector('[data-testid="share-usage"]')!;
    // The pulled share left R2 but still counts for its uploader.
    expect(usage.textContent).toMatch(/In R2, waiting for the lab server: 295\.0 KB of 1\.0 TB/);
    expect(usage.querySelector('[data-testid="share-usage-all"]')!.textContent).toContain(
      'All shares: 297.0 KB',
    );
    const items = Array.from(usage.querySelectorAll('li')).map((li) => li.textContent);
    expect(items).toEqual([
      'ada@lab.example 293.0 KB of 500.0 GB',
      'alice@lab.example 4.0 KB of 500.0 GB',
    ]);
    expect(usage.textContent).not.toContain('eve@lab.example');
  });

  it('filters by status and app', async () => {
    await choose(select(el, 'Status'), 'all');
    expect(el.textContent).toContain('Old approved');
    await choose(select(el, 'App'), 'cabana');
    expect(el.textContent).toContain('Open field DLC');
    expect(el.textContent).not.toContain('CA1 session 1');
    expect(el.querySelector('select[aria-label="Lab"]')).toBeNull();
    expect(
      Array.from(el.querySelectorAll('label')).some((l) => l.textContent?.startsWith('Lab')),
    ).toBe(false);
  });

  it('loads deleted shares only while the status filter is "deleted"', async () => {
    expect(api.listShares).toHaveBeenLastCalledWith({ includeDeleted: false });
    const calls = api.listShares.mock.calls.length;
    await choose(select(el, 'App'), 'cabana');
    expect(api.listShares).toHaveBeenCalledTimes(calls);
    await choose(select(el, 'Status'), 'deleted');
    expect(api.listShares).toHaveBeenLastCalledWith({ includeDeleted: true });
    await choose(select(el, 'Status'), 'all');
    expect(api.listShares).toHaveBeenLastCalledWith({ includeDeleted: false });
  });

  it('links the uploader email with the contact flag, else shows the user id', async () => {
    await openRow(el, 'CA1 session 1');
    let uploader = document.querySelector('[data-testid="share-uploader"]')!;
    const link = uploader.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('mailto:alice@lab.example');
    expect(link.textContent).toBe('alice@lab.example');
    expect(uploader.textContent).toContain('(contact OK)');
    const terms = Array.from(document.querySelectorAll('.drawer dt')).find(
      (dt) => dt.textContent === 'Terms',
    )!;
    expect(terms.nextElementSibling!.textContent).toBe('2026-12-v1');
    dispose();
    el.remove();
    api.listShares.mockResolvedValue([
      share({ title: 'No email', uploader_email: null, contact_ok: false }),
    ]);
    el = document.createElement('div');
    document.body.appendChild(el);
    dispose = render(() => <SharesView />, el);
    await flush();
    await openRow(el, 'No email');
    uploader = Array.from(document.querySelectorAll('[data-testid="share-uploader"]')).at(-1)!;
    expect(uploader.querySelector('a')).toBeNull();
    expect(uploader.textContent).toContain('u1111111-0000');
    expect(uploader.textContent).toContain('(no contact)');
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

  it('shows where a pulled share is on the lab server instead of download links', async () => {
    await choose(select(el, 'Status'), 'all');
    const row = Array.from(el.querySelectorAll('tbody tr')).find((r) =>
      r.textContent?.includes('Old approved'),
    )!;
    expect(row.textContent).toContain('lab server');
    await openRow(el, 'Old approved');
    const note = document.querySelector('[data-testid="share-files-note"]')!;
    expect(note.textContent).toMatch(
      /The lab server holds these files, in unreviewed\/\S+\/cccccccc-0000 /,
    );
    expect(note.textContent).toContain('R2 no longer has them');
    expect(buttons(document.body, 'Preview')).toHaveLength(0);
    expect(buttons(document.body, 'Download')).toHaveLength(0);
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
