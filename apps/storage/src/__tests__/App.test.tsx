import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import App from '../App.tsx';
import { auth, flush, GiB, LAB, LIMITS, ME, mocks, resetMocks } from './mock-community.ts';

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
    expect(text).toContain('500 GB per share');
    expect(text).not.toContain('3 TB'); // bucket-wide figures are for the CaLab team
    expect(q('[data-testid="terms"]')!.textContent).toContain(
      'never published or shared with anyone outside CaLab',
    );
    expect(q('[data-testid="kind-list"]')!.textContent).toContain('.avi');
    expect(q('[data-testid="kind-list"]')!.textContent).toContain('timeStamps.csv');
    expect(q('[data-testid="terms"]')).not.toBeNull();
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
    expect(mocks.signInForDonation).toHaveBeenCalledWith('new@lab.edu');
  });
});

describe('signed in', () => {
  beforeEach(() => {
    auth.user = ME;
  });

  it('shows the spaces, usage and the personal shares with readable statuses', async () => {
    const root = mount();
    await flush();
    expect(q('[data-testid="signed-in"]')).not.toBeNull();
    expect(q('[data-testid="account"]')!.textContent).toContain(ME.email);
    expect(q('[data-testid="space-personal"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(q(`[data-testid="space-${LAB.id}"]`)!.textContent).toBe(LAB.name);
    expect(q('[data-testid="usage-personal"]')!.textContent).toContain('12.0 GB of 500.0 GB');
    expect(q(`[data-testid="usage-${LAB.id}"]`)!.textContent).toContain(LAB.name);
    expect(q('[data-testid="usage-open"]')!.textContent).toContain('1 of 3');
    // Bucket-wide usage is admin information: no bar, no free-space figure.
    expect(q('[data-testid="usage-all"]')).toBeNull();
    expect(q('[data-testid="global-low"]')).toBeNull();
    expect(root.textContent).not.toContain('2.00 TB');
    expect(q('[data-testid="space-help"]')!.textContent).toContain(
      'Lab: every member of the lab sees and can download them',
    );
    expect(mocks.listShares).toHaveBeenCalledWith({ lab_id: null });
    // Deleted shares are left out.
    expect(qa('[data-testid="share-row"]')).toHaveLength(3);
    expect(qa('[data-testid="share-status"]').map((b) => b.textContent)).toEqual([
      'awaiting review',
      'backed up',
      'rejected',
    ]);
    expect(qa('[data-testid="share-uploader"]').map((c) => c.textContent)).toEqual([
      'you',
      'you',
      'you',
    ]);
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
    mocks.getShareLimits.mockResolvedValue({ ...LIMITS, global_free: 200 * GiB });
    mount();
    await flush();
    expect(q('[data-testid="global-low"]')!.textContent).toContain('CaLab storage is nearly full');
    expect(q('[data-testid="global-low"]')!.textContent).not.toMatch(/GB|TB/);
  });

  it('switches to a lab and names the member who uploaded', async () => {
    mount();
    await flush();
    q<HTMLButtonElement>(`[data-testid="space-${LAB.id}"]`)!.click();
    await flush();
    expect(mocks.listShares).toHaveBeenLastCalledWith({ lab_id: LAB.id });
    expect(mocks.listLabMembers).toHaveBeenCalledWith(LAB.id);
    expect(qa('[data-testid="share-row"]')).toHaveLength(1);
    expect(q('[data-testid="share-uploader"]')!.textContent).toBe('other@lab.edu');
    expect(q('[data-testid="share-status"]')!.textContent).toBe('approved');
    expect(q('[data-testid="share-summary"]')!.textContent).toBe(
      'Behavior, Traces · open field · SLEAP',
    );
  });

  it('opens a share to its files and downloads one through a presigned URL', async () => {
    const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    mocks.shareDownloadUrl.mockResolvedValue({
      url: 'https://r2.example/get',
      method: 'GET',
      headers: {},
      expires_in: 3600,
    });
    mount();
    await flush();
    q<HTMLButtonElement>('[data-testid="share-row"] button')!.click();
    expect(q('[data-testid="share-files"]')!.textContent).toContain('0.avi');
    q<HTMLButtonElement>('[data-testid="download"]')!.click();
    await flush();
    expect(mocks.shareDownloadUrl).toHaveBeenCalledWith('s1', '0.avi');
    expect(tab.location.href).toBe('https://r2.example/get');
    expect(tab.opener).toBeNull();
    open.mockRestore();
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

  it('deletes a share only after the confirmation, and shows the server error', async () => {
    mount();
    await flush();
    q<HTMLButtonElement>('[data-testid="share-row"] button')!.click();
    // Cancel: nothing is deleted.
    q<HTMLButtonElement>('[data-testid="delete-share"]')!.click();
    await flush(1);
    expect(q('[data-testid="confirm"]')!.textContent).toContain('cannot be undone');
    q<HTMLButtonElement>('[data-testid="confirm-cancel"]')!.click();
    await flush();
    expect(mocks.deleteShare).not.toHaveBeenCalled();

    // Confirm, but the server refuses.
    mocks.deleteShare.mockRejectedValueOnce(new Error('only the uploader or lab manager'));
    q<HTMLButtonElement>('[data-testid="delete-share"]')!.click();
    await flush(1);
    q<HTMLButtonElement>('[data-testid="confirm-ok"]')!.click();
    await flush();
    expect(mocks.deleteShare).toHaveBeenCalledWith('s1');
    expect(q('[data-testid="share-error"]')!.textContent).toContain('only the uploader');

    // Confirm again: deleted and the list reloads.
    const listed = mocks.listShares.mock.calls.length;
    q<HTMLButtonElement>('[data-testid="delete-share"]')!.click();
    await flush(1);
    q<HTMLButtonElement>('[data-testid="confirm-ok"]')!.click();
    await flush();
    expect(mocks.deleteShare).toHaveBeenCalledTimes(2);
    expect(mocks.listShares.mock.calls.length).toBeGreaterThan(listed);
  });

  it('adds a lab member by email and explains a missing account', async () => {
    mount();
    await flush();
    q<HTMLButtonElement>('[data-testid="tab-labs"]')!.click();
    await flush();
    expect(qa('[data-testid="member"]').map((m) => m.textContent)).toEqual([
      expect.stringContaining('me@lab.edu (you)'),
      expect.stringContaining('other@lab.edu'),
    ]);
    expect(q('[data-testid="labs"]')!.textContent).toContain('must sign in once');
    const form = q<HTMLFormElement>('[data-testid="add-member"]')!;
    const email = form.querySelector<HTMLInputElement>('input[type="email"]')!;
    const role = form.querySelector<HTMLSelectElement>('select')!;
    email.value = 'new@lab.edu';
    email.dispatchEvent(new Event('input', { bubbles: true }));
    role.value = 'manager';
    role.dispatchEvent(new Event('change', { bubbles: true }));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(mocks.addLabMember).toHaveBeenCalledWith(LAB.id, 'new@lab.edu', 'manager');
    expect(mocks.listLabMembers.mock.calls.filter((c) => c[0] === LAB.id).length).toBeGreaterThan(
      1,
    );

    mocks.addLabMember.mockRejectedValueOnce(
      Object.assign(new Error('no CaLab account for this email yet'), { status: 404 }),
    );
    email.value = 'stranger@lab.edu';
    email.dispatchEvent(new Event('input', { bubbles: true }));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(q('[data-testid="lab-error"]')!.textContent).toContain('sign in once');
  });

  it('creates a lab', async () => {
    mocks.createLab.mockResolvedValue('lab-2');
    mount();
    await flush();
    q<HTMLButtonElement>('[data-testid="tab-labs"]')!.click();
    await flush();
    const name = q<HTMLInputElement>('[data-testid="lab-name"]')!;
    name.value = 'New Lab';
    name.dispatchEvent(new Event('input', { bubbles: true }));
    name.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(mocks.createLab).toHaveBeenCalledWith({ name: 'New Lab', pi: null, institution: null });
    expect(mocks.listLabs.mock.calls.length).toBeGreaterThan(1);
  });
});
