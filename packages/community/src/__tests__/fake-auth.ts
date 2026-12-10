// A stand-in auth server and client for the sign-in link tests: accounts are
// known by their tokens, and the client records what it was asked to do.

import { vi } from 'vitest';
import type { LinkAccount, SignInTokens } from '../signin-link.ts';

/** An account of the fake auth server. */
export interface FakeAccount {
  id: string;
  email: string;
  is_anonymous?: boolean;
}

/** The tokens a sign-in link for `name` carries. */
export function tokensOf(name: string): SignInTokens {
  return { access_token: `at-${name}`, refresh_token: `rt-${name}` };
}

/** The fragment of a sign-in link for `name`. */
export function linkFragment(name: string): string {
  const t = tokensOf(name);
  return `#access_token=${t.access_token}&refresh_token=${t.refresh_token}&expires_in=3600&token_type=bearer&type=magiclink`;
}

/** Which account each token of `accounts` (by name) belongs to. */
function owners(accounts: Record<string, FakeAccount>): Map<string, FakeAccount> {
  const map = new Map<string, FakeAccount>();
  for (const [name, account] of Object.entries(accounts)) {
    const t = tokensOf(name);
    map.set(t.access_token, account);
    map.set(t.refresh_token, account);
  }
  return map;
}

/**
 * A fake auth server over `accounts` (by name) and one client of it, signed
 * in as `session` at the start. As on the real server, `setSession` signs in
 * as the owner of the refresh token, and `accountOf` names the owner of the
 * access token.
 */
export function fakeAuth(
  accounts: Record<string, FakeAccount>,
  session: FakeAccount | null = null,
) {
  const byToken = owners(accounts);
  let current = session;
  const listeners: ((event: string, session: { user: FakeAccount } | null) => void)[] = [];
  const notify = (event: string) =>
    listeners.forEach((cb) => cb(event, current ? { user: current } : null));

  const setSession = vi.fn(async (tokens: SignInTokens) => {
    const user = byToken.get(tokens.refresh_token);
    if (!user) return { data: { user: null, session: null }, error: { message: 'Invalid JWT' } };
    current = user;
    notify('SIGNED_IN');
    return { data: { user, session: { user } }, error: null };
  });
  const signOut = vi.fn(async (_options: { scope: 'local' }) => {
    current = null;
    notify('SIGNED_OUT');
    return { error: null };
  });
  const signInWithOtp = vi.fn(
    async (_request: { email: string; options: { emailRedirectTo: string } }) => ({
      data: {},
      error: null,
    }),
  );
  const accountOf = vi.fn(async (accessToken: string): Promise<LinkAccount | null> => {
    const user = byToken.get(accessToken);
    return user ? { id: user.id, email: user.email } : null;
  });
  /** `fetch` as the auth server's `/auth/v1/user` answers it. */
  const fetchUser = vi.fn(async (_url: string, init?: { headers?: Record<string, string> }) => {
    const user = byToken.get((init?.headers?.Authorization ?? '').replace(/^Bearer /, ''));
    return {
      ok: !!user,
      status: user ? 200 : 403,
      json: async () => user ?? { code: 403, error_code: 'bad_jwt' },
    };
  });

  return {
    client: {
      auth: {
        getSession: async () => ({ data: { session: current ? { user: current } : null } }),
        setSession,
        signOut,
        signInWithOtp,
        onAuthStateChange: (cb: (typeof listeners)[number]) => {
          listeners.push(cb);
          return { data: { subscription: { unsubscribe: () => {} } } };
        },
      },
    },
    setSession,
    signOut,
    signInWithOtp,
    accountOf,
    fetchUser,
    /** The account the client is signed in as. */
    signedInAs: () => current,
  };
}
