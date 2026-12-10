import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { SHARE_TERMS, SHARE_TERMS_TITLE } from '@calab/community';
import App from '../App.tsx';
import {
  auth,
  flush,
  GiB,
  LIMITS,
  makeShare,
  ME,
  mocks,
  resetMocks,
  SHARES,
} from './mock-community.ts';

vi.mock('@calab/community', async (orig) => ({
  ...(await orig<object>()),
  ...(await import('./mock-community.ts')).mocks,
}));
// uPlot (pulled in through @calab/ui) needs a real browser.
vi.mock('uplot', () => ({ default: class {} }));
vi.mock('@dschz/solid-uplot', () => ({ SolidUplot: () => null }));

let dispose: (() => void) | undefined;
beforeEach(() => {
  resetMocks();
  localStorage.clear();
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function mount(): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  dispose = render(() => <App />, root);
  return root;
}

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const qa = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];

describe('signed out', () => {
  it('explains sharing, the limits, the accepted files and the terms, with a sign-in form', () => {
    const root = mount();
    expect(q('[data-testid="signed-out"]')).not.toBeNull();
    expect(q('[data-testid="signed-in"]')).toBeNull();
    const text = root.textContent ?? '';
    expect(text).toContain('Nothing is public');
    expect(text).toContain('500 GB of storage per account');
    // A first share is small, and the page says so before sign-in.
    const first = q('[data-testid="first-share-limit"]')!.textContent ?? '';
    expect(first).toContain('Your first share: up to 25 GB, one share at a time.');
    expect(first).toContain('Start with something small');
    expect(text).toContain('Your files move to the lab server');
    expect(text).not.toMatch(/personal space|lab manager|members of/i);
    expect(text).not.toContain('3 TB'); // bucket-wide figures are for the CaLab team
    // The sharing terms, folded: title in the summary, every numbered point; no public contact link.
    const terms = q<HTMLDetailsElement>('[data-testid="share-terms"]')!;
    expect(terms.tagName).toBe('DETAILS');
    expect(terms.id).toBe('share-terms');
    expect(terms.open).toBe(false);
    expect(terms.querySelector('summary')!.textContent).toBe(`Read the ${SHARE_TERMS_TITLE}`);
    const points = [...terms.querySelectorAll('ol > li')];
    expect(points.map((p) => p.textContent)).toEqual(
      SHARE_TERMS.map((p) => `${p.heading}. ${p.text}`),
    );
    expect(terms.querySelector('a')).toBeNull();
    expect(q('[data-testid="kind-list"]')!.textContent).toContain('.avi');
    expect(q('[data-testid="kind-list"]')!.textContent).toContain('timeStamps.csv');
    expect(q('.auth-gate__form input[type="email"]')).not.toBeNull();
    expect(text.toLowerCase()).not.toContain('donat');
    expect(mocks.listShares).not.toHaveBeenCalled();
  });

  it('sends a sign-in link to the address typed', async () => {
    mount();
    const input = q<HTMLInputElement>('.auth-gate__form input[type="email"]')!;
    input.value = 'new@lab.edu';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    q<HTMLFormElement>('.auth-gate__form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await flush();
    expect(mocks.signInForDonation).toHaveBeenCalledWith('new@lab.edu', undefined);
  });
});

describe('signed in', () => {
  beforeEach(() => {
    auth.user = ME;
  });

  it('tells a new account what it starts with and when the rest opens', async () => {
    mocks.getShareLimits.mockResolvedValue({
      ...LIMITS,
      tier: 'new',
      max_share_bytes: 25 * GiB,
      open_max: 1,
      user: { limit: 25 * GiB, used: 0 },
      full_user_limit: 500 * GiB,
      new_pool_free: 200 * GiB,
    });
    mount();
    await flush();
    expect(q('[data-testid="usage-user"]')!.textContent).toContain('0 B of 25.0 GB');
    expect(q('[data-testid="new-account-note"]')!.textContent).toBe(
      'New accounts start with 25.0 GB, so start with a small share. The full 500.0 GB opens once the CaLab team has approved your first share.',
    );
  });

  it('shows the usage and the own shares with readable statuses', async () => {
    const root = mount();
    await flush();
    expect(q('[data-testid="signed-in"]')).not.toBeNull();
    expect(q('[data-testid="account"]')!.textContent).toContain(ME.email);
    expect(q('[data-testid="usage-user"]')!.textContent).toContain('Your storage');
    expect(q('[data-testid="usage-user"]')!.textContent).toContain('12.0 GB of 500.0 GB');
    expect(q('[data-testid="usage-open"]')!.textContent).toContain('Shares awaiting review');
    expect(q('[data-testid="usage-open"]')!.textContent).toContain('1 of 3');
    expect(q('[data-testid="privacy-note"]')!.textContent).toBe(
      'Only you and the CaLab team see your shares.',
    );
    expect(q('.storage-usagebar')!.textContent).not.toMatch(/space|\blab/i);
    expect(q('[data-testid="tab-labs"]')).toBeNull();
    // The terms are on the signed-in page too, folded in the form's consent block.
    expect(document.getElementById('share-terms')!.closest('form')).not.toBeNull();
    // Bucket-wide usage is admin information: no bar, no free-space figure.
    expect(q('[data-testid="usage-all"]')).toBeNull();
    expect(q('[data-testid="global-low"]')).toBeNull();
    expect(q('[data-testid="new-account-note"]')).toBeNull();
    expect(root.textContent).not.toContain('2.00 TB');
    expect(mocks.listShares).toHaveBeenCalledWith();
    // Deleted shares and other users' shares (an admin's RLS view) are left out.
    expect(qa('[data-testid="share-row"]')).toHaveLength(3);
    expect(qa('[data-testid="share-status"]').map((b) => b.textContent)).toEqual([
      'awaiting review',
      'backed up',
      'rejected',
    ]);
    expect(qa('th').map((th) => th.textContent)).not.toContain('Uploaded by');
    // "Shared" says what each share holds (kinds, task / tool), not an app.
    expect(qa('[data-testid="share-summary"]').map((c) => c.textContent)).toEqual([
      'Raw imaging · from cala',
      'Traces · CaTune',
      'Raw imaging · from cala',
    ]);
    expect(qa('th').map((th) => th.textContent)).not.toContain('App');
    expect(root.textContent?.toLowerCase()).not.toContain('donat');
  });

  it('says CaLab storage is nearly full below 10 % free, without figures', async () => {
    mocks.getShareLimits.mockResolvedValue({ ...LIMITS, global_free: 50 * GiB });
    mount();
    await flush();
    expect(q('[data-testid="global-low"]')!.textContent).toContain('CaLab storage is nearly full');
    expect(q('[data-testid="global-low"]')!.textContent).not.toMatch(/GB|TB/);
  });

  it('opens a share to its files, with no download and no delete for a finished share', async () => {
    mount();
    await flush();
    q<HTMLButtonElement>('[data-testid="share-row"] button')!.click();
    expect(q('[data-testid="share-files"]')!.textContent).toContain('0.avi');
    expect(q('[data-testid="download"]')).toBeNull();
    expect(qa('[data-testid="share-details"] button')).toHaveLength(0);
    expect(q('[data-testid="cancel-upload"]')).toBeNull();
    expect(q('[data-testid="delete-note"]')!.textContent).toBe(
      'To delete this share, contact the CaLab team.',
    );
  });

  it("shows a share's fields and credit in its details, no benchmark line", async () => {
    mount();
    await flush();
    qa('[data-testid="share-row"] button')[1].click();
    const meta = q('[data-testid="share-meta"]')!.textContent;
    expect(meta).toContain('Analysis toolCaTune');
    expect(meta).toContain('Deconvolution doneyes');
    expect(meta).toContain('CreditA. Sharer, Sharer Lab');
    expect(q('[data-testid="share-details"]')!.textContent).not.toMatch(/benchmark/i);
  });

  it('cancels an unfinished upload only after the confirmation, and shows the server error', async () => {
    mocks.listShares.mockResolvedValue([
      makeShare({ id: 'u1', status: 'uploading', title: 'Half done', uploaded_at: null }),
      ...SHARES,
    ]);
    mount();
    await flush();
    q<HTMLButtonElement>('[data-testid="share-row"] button')!.click();
    expect(q('[data-testid="delete-note"]')).toBeNull();
    expect(q('[data-testid="cancel-upload"]')!.textContent).toBe('Cancel upload');
    // Cancel the dialog: nothing is deleted.
    q<HTMLButtonElement>('[data-testid="cancel-upload"]')!.click();
    await flush(1);
    expect(q('[data-testid="confirm"]')!.textContent).toContain('cannot be undone');
    q<HTMLButtonElement>('[data-testid="confirm-cancel"]')!.click();
    await flush();
    expect(mocks.deleteShare).not.toHaveBeenCalled();

    // Confirm, but the server refuses.
    mocks.deleteShare.mockRejectedValueOnce(new Error('share status changed meanwhile'));
    q<HTMLButtonElement>('[data-testid="cancel-upload"]')!.click();
    await flush(1);
    q<HTMLButtonElement>('[data-testid="confirm-ok"]')!.click();
    await flush();
    expect(mocks.deleteShare).toHaveBeenCalledWith('u1');
    expect(q('[data-testid="share-error"]')!.textContent).toContain('changed meanwhile');

    // Confirm again: cancelled and the list reloads.
    const listed = mocks.listShares.mock.calls.length;
    q<HTMLButtonElement>('[data-testid="cancel-upload"]')!.click();
    await flush(1);
    q<HTMLButtonElement>('[data-testid="confirm-ok"]')!.click();
    await flush();
    expect(mocks.deleteShare).toHaveBeenCalledTimes(2);
    expect(mocks.listShares.mock.calls.length).toBeGreaterThan(listed);
  });
});
