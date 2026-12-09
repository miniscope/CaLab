import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import type { Lab, LabMember, Share } from '@calab/community';

const api = vi.hoisted(() => ({
  listShares: vi.fn(),
  listLabs: vi.fn(),
  listLabMembers: vi.fn(),
  setLabLimit: vi.fn(),
  addLabMember: vi.fn(),
  removeLabMember: vi.fn(),
}));
vi.mock('@calab/community', () => ({
  ...api,
  separateDonationProject: false,
  donationUser: () => null,
  donationAuthLoading: () => false,
  signInForDonation: async () => ({ error: null }),
  signOutDonation: async () => {},
}));
vi.mock('@calab/community-ui', () => ({ AuthGate: () => null }));

import { LabsView } from '../components/LabsView.tsx';

const GiB = 1024 ** 3;

function lab(over: Partial<Lab>): Lab {
  return {
    id: 'lab-1',
    name: 'Golshani lab',
    pi: 'P. Golshani',
    institution: 'UCLA',
    limit_bytes: null,
    created_by: 'u1',
    created_at: '2026-12-01T00:00:00Z',
    ...over,
  };
}

function share(over: Partial<Share>): Share {
  return {
    id: 's',
    user_id: 'u1',
    uploader_email: 'alice@lab.example',
    lab_id: 'lab-1',
    app: 'cala',
    kinds: ['raw-imaging'],
    title: 't',
    notes: null,
    meta: null,
    files: [],
    declared_bytes: 0,
    benchmark_ok: false,
    rights_attested: true,
    protocol_attested: true,
    credit_name: null,
    credit_lab: null,
    contact_ok: false,
    status: 'approved',
    review_note: null,
    backup_removed: false,
    created_at: '2026-12-08T10:00:00Z',
    updated_at: '2026-12-08T10:00:00Z',
    uploaded_at: null,
    reviewed_at: null,
    backed_up_at: null,
    deleted_at: null,
    ...over,
  };
}

const member = (email: string, role: LabMember['role'] = 'member'): LabMember => ({
  lab_id: 'lab-1',
  user_id: `id-${email}`,
  email,
  role,
  added_at: '2026-12-02T00:00:00Z',
});

const flush = () => new Promise((r) => setTimeout(r, 0));
const buttons = (el: HTMLElement, text: string) =>
  Array.from(el.querySelectorAll('button')).filter((b) => b.textContent?.trim() === text);
const fieldInput = (label: string) =>
  Array.from(document.querySelectorAll('.drawer label'))
    .find((l) => l.textContent?.startsWith(label))!
    .querySelector('input') as HTMLInputElement;

describe('LabsView', () => {
  let el: HTMLDivElement;
  let dispose: () => void;

  beforeEach(async () => {
    vi.clearAllMocks();
    api.listLabs.mockResolvedValue([
      lab({}),
      lab({ id: 'lab-2', name: 'Small lab', limit_bytes: 100 * GiB }),
    ]);
    api.listShares.mockResolvedValue([
      share({ id: 'a', declared_bytes: 50 * GiB }),
      share({ id: 'b', declared_bytes: 10 * GiB, status: 'rejected' }),
      share({ id: 'c', declared_bytes: 5 * GiB, lab_id: null }),
    ]);
    api.listLabMembers.mockImplementation(async (id: string) =>
      id === 'lab-1' ? [member('pi@ucla.edu', 'manager'), member('student@ucla.edu')] : [],
    );
    api.setLabLimit.mockResolvedValue(undefined);
    el = document.createElement('div');
    document.body.appendChild(el);
    dispose = render(() => <LabsView />, el);
    await flush();
  });

  afterEach(() => {
    dispose();
    el.remove();
    vi.restoreAllMocks();
  });

  it('lists labs with members, usage and limits, and the bucket total', () => {
    expect(el.textContent).toContain('Golshani lab');
    expect(el.textContent).toContain('Small lab');
    // Rejected shares hold no space: 50 GB used of the 500 GB default.
    expect(el.textContent).toContain('50.0 GB');
    expect(el.textContent).toContain('500.0 GB (default)');
    expect(el.textContent).toContain('100.0 GB');
    // Bucket: lab and personal shares together, against 3 TB.
    expect(el.querySelector('.labs-totals')?.textContent).toContain('55.0 GB of 3.0 TB');
    const firstRow = el.querySelector('tbody tr')!.textContent!;
    expect(firstRow).toContain('Golshani lab');
    expect(firstRow).toContain('2');
  });

  it('edits the limit through setLabLimit, null for the default', async () => {
    (el.querySelector('tbody tr') as HTMLElement).click();
    await flush();
    const input = fieldInput('Limit in GB');
    expect(input.value).toBe('500');
    input.value = '750';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    buttons(document.body, 'Save limit')[0].click();
    await flush();
    expect(api.setLabLimit).toHaveBeenCalledWith('lab-1', 750 * GiB);
    expect(api.listLabs).toHaveBeenCalledTimes(2);

    input.value = 'lots';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    buttons(document.body, 'Save limit')[0].click();
    await flush();
    expect(api.setLabLimit).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('positive number of GB');
  });

  it('returns a lab with its own limit to the default', async () => {
    const row = Array.from(el.querySelectorAll('tbody tr')).find((r) =>
      r.textContent?.includes('Small lab'),
    ) as HTMLElement;
    row.click();
    await flush();
    buttons(document.body, 'Use default')[0].click();
    await flush();
    expect(api.setLabLimit).toHaveBeenCalledWith('lab-2', null);
  });

  it('adds and removes members', async () => {
    (el.querySelector('tbody tr') as HTMLElement).click();
    await flush();
    expect(document.body.textContent).toContain('student@ucla.edu');
    api.addLabMember.mockResolvedValue('id-new');
    const email = fieldInput('Add by email');
    email.value = 'new@ucla.edu';
    email.dispatchEvent(new InputEvent('input', { bubbles: true }));
    buttons(document.body, 'Add')[0].click();
    await flush();
    expect(api.addLabMember).toHaveBeenCalledWith('lab-1', 'new@ucla.edu', 'member');

    api.removeLabMember.mockResolvedValue(undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    buttons(document.body, 'Remove')[1].click();
    await flush();
    expect(api.removeLabMember).toHaveBeenCalledWith('lab-1', 'id-student@ucla.edu');
  });
});
