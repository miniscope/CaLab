import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';

type Account = { email: string; app_metadata?: { role?: string } } | null;

const state = vi.hoisted(() => ({
  setUser: null as unknown as (u: Account) => void,
  setLoading: null as unknown as (v: boolean) => void,
  user: null as unknown as () => Account,
  loading: null as unknown as () => boolean,
}));

vi.mock('@calab/community', () => ({
  supabaseEnabled: true,
  communityCaptchaSiteKey: undefined,
  signInWithEmail: async () => ({ error: null }),
}));
vi.mock('@calab/community-ui', () => ({ CaptchaCheck: () => null }));
vi.mock('../lib/admin-store.ts', () => {
  const [user, setUser] = createSignal<Account>(null);
  const [loading, setLoading] = createSignal(false);
  Object.assign(state, { user, setUser, loading, setLoading });
  return {
    user,
    authLoading: loading,
    isAdmin: () => user()?.app_metadata?.role === 'admin',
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
  const hasPanel = () => el.querySelector('[data-testid="panel"]') !== null;
  afterEach(() => {
    dispose();
    el.remove();
    state.setUser(null);
    state.setLoading(false);
  });

  it('offers the sign-in to a signed-out viewer', () => {
    mount();
    expect(el.textContent).toContain('Sign in with your admin account.');
    expect(hasPanel()).toBe(false);
  });

  it('opens the panel for an admin', () => {
    state.setUser(ADMIN);
    mount();
    expect(hasPanel()).toBe(true);
  });

  it('denies an account without the admin role, naming it', () => {
    state.setUser(PLAIN);
    mount();
    expect(el.textContent).toContain('Access Denied');
    expect(el.textContent).toContain('user@lab.example');
    expect(hasPanel()).toBe(false);
  });

  it('waits for the sign-in state before denying', () => {
    state.setUser(PLAIN);
    state.setLoading(true);
    mount();
    expect(el.textContent).toContain('Loading...');
    expect(el.textContent).not.toContain('Access Denied');
    state.setLoading(false);
    expect(el.textContent).toContain('Access Denied');
  });
});
