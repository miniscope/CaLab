import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import type { AdminView } from '../lib/types.ts';

type Account = { email: string; app_metadata?: { role?: string } } | null;

const state = vi.hoisted(() => ({
  separate: true,
  setUser: null as unknown as (u: Account) => void,
  setDonationUser: null as unknown as (u: Account) => void,
  setLoading: null as unknown as (v: boolean) => void,
  setDonationLoading: null as unknown as (v: boolean) => void,
  user: null as unknown as () => Account,
  donationUser: null as unknown as () => Account,
  loading: null as unknown as () => boolean,
  donationLoading: null as unknown as () => boolean,
}));

vi.mock('@calab/community', () => {
  const [user, setUser] = createSignal<Account>(null);
  const [donationUser, setDonationUser] = createSignal<Account>(null);
  const [loading, setLoading] = createSignal(false);
  const [donationLoading, setDonationLoading] = createSignal(false);
  Object.assign(state, {
    user,
    setUser,
    donationUser,
    setDonationUser,
    loading,
    setLoading,
    donationLoading,
    setDonationLoading,
  });
  return {
    supabaseEnabled: true,
    get separateDonationProject() {
      return state.separate;
    },
    communityCaptchaSiteKey: undefined,
    donationCaptchaSiteKey: undefined,
    donationUser: () => state.donationUser(),
    donationAuthLoading: () => state.donationLoading(),
    signInWithEmail: async () => ({ error: null }),
    signInForDonation: async () => ({ error: null }),
    signOutDonation: async () => {},
  };
});
vi.mock('@calab/community-ui', () => ({
  AuthGate: (props: { prompt?: string }) => <div data-testid="auth-gate">{props.prompt}</div>,
  CaptchaCheck: () => null,
}));
vi.mock('../lib/admin-store.ts', async () => {
  const { hasAdminRole, viewsFor } = await import('../lib/access.ts');
  const isAdmin = () => hasAdminRole(state.user());
  return {
    user: () => state.user(),
    authLoading: () => state.loading(),
    isAdmin,
    allowedViews: (): readonly AdminView[] =>
      viewsFor(isAdmin(), state.separate && hasAdminRole(state.donationUser())),
  };
});

import { AdminGuard } from '../components/AdminGuard.tsx';

const ADMIN = { email: 'admin@lab.example', app_metadata: { role: 'admin' } };
const PLAIN = { email: 'user@lab.example', app_metadata: {} };

describe('AdminGuard', () => {
  let dispose: () => void = () => {};
  const el = document.createElement('div');
  const mount = () => {
    document.body.appendChild(el);
    dispose = render(
      () => (
        <AdminGuard>
          <div data-testid="panel">panel</div>
        </AdminGuard>
      ),
      el,
    );
  };
  const has = (id: string) => el.querySelector(`[data-testid="${id}"]`) !== null;
  afterEach(() => {
    dispose();
    el.remove();
    state.separate = true;
    state.setUser(null);
    state.setDonationUser(null);
    state.setLoading(false);
    state.setDonationLoading(false);
  });

  it('offers both sign-ins to a signed-out viewer', () => {
    mount();
    expect(el.textContent).toContain('Sign in with your admin account.');
    expect(has('donation-project-sign-in')).toBe(true);
    expect(el.textContent).toContain('Sign in to review shares');
    expect(has('panel')).toBe(false);
  });

  it('opens the panel for an admin of the community project', () => {
    state.setUser(ADMIN);
    mount();
    expect(has('panel')).toBe(true);
  });

  it('opens the panel for an admin of the donation project who is denied on the community project', () => {
    state.setUser(PLAIN);
    mount();
    expect(el.textContent).toContain('Access Denied');
    expect(has('donation-project-sign-in')).toBe(true);
    state.setDonationUser(ADMIN);
    expect(has('panel')).toBe(true);
    expect(el.textContent).not.toContain('Access Denied');
  });

  it('opens the panel for an admin of the donation project with no community sign-in', () => {
    state.setDonationUser(ADMIN);
    mount();
    expect(has('panel')).toBe(true);
  });

  it('names a donation-project account that is not an admin', () => {
    state.setDonationUser(PLAIN);
    mount();
    expect(has('panel')).toBe(false);
    expect(el.querySelector('[data-testid="donation-project-denied"]')?.textContent).toContain(
      'user@lab.example is not an admin of that project',
    );
  });

  it('waits for the donation sign-in state before denying', () => {
    state.setUser(PLAIN);
    state.setDonationLoading(true);
    mount();
    expect(el.textContent).toContain('Loading...');
    expect(el.textContent).not.toContain('Access Denied');
    state.setDonationLoading(false);
    expect(el.textContent).toContain('Access Denied');
  });

  it('does not make an admin of the community project wait for the donation sign-in state', () => {
    state.setUser(ADMIN);
    state.setDonationLoading(true);
    mount();
    expect(has('panel')).toBe(true);
  });

  it('has no second sign-in when donations use the community project', () => {
    state.separate = false;
    state.setUser(PLAIN);
    state.setDonationUser(ADMIN);
    mount();
    expect(el.textContent).toContain('Access Denied');
    expect(has('donation-project-sign-in')).toBe(false);
    expect(has('panel')).toBe(false);
  });
});
