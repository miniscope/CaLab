// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeAuth, linkFragment, tokensOf } from './fake-auth.ts';

const sdk = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: sdk.createClient }));

const PROJECT_URL = 'https://community.supabase.test';
const NONCE_KEY = 'test-signin-nonce';
const ALICE = { id: 'u-alice', email: 'alice@lab.edu' };
const MALLORY = { id: 'u-mallory', email: 'mallory@evil.example' };
const ACCOUNTS = { alice: ALICE, mallory: MALLORY };

type Auth = ReturnType<typeof fakeAuth>;

/**
 * Create a client as a page opened at `url` would, with `auth` as its project
 * and `signin` as the parameter of its links' nonce.
 */
async function openPage(url: string, auth: Auth, ownsLanding = true) {
  window.history.replaceState(null, '', url);
  vi.resetModules();
  sdk.createClient.mockReset().mockReturnValue(auth.client);
  vi.stubGlobal('fetch', auth.fetchUser);
  const { createLinkClient, fetchTokenAccount } = await import('../supabase.ts');
  const { createSignInLink } = await import('../signin-link.ts');
  const link = createSignInLink(NONCE_KEY);
  const client = await createLinkClient({
    url: PROJECT_URL,
    anonKey: 'anon-key',
    link,
    param: 'signin',
    ownsLanding,
  });
  return { client, link, fetchTokenAccount };
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a client on the page a sign-in link opens', () => {
  it('never lets the SDK take a session from the URL', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const { client } = await openPage(`/CaTune/${linkFragment('mallory')}`, auth);
    expect(client).toBe(auth.client);
    expect(sdk.createClient).toHaveBeenCalledExactlyOnceWith(PROJECT_URL, 'anon-key', {
      auth: { detectSessionInUrl: false },
    });
  });

  it('signs in at once with the nonce this browser stored, which is then spent', async () => {
    localStorage.setItem(NONCE_KEY, 'n-mine');
    const auth = fakeAuth(ACCOUNTS);
    const { link } = await openPage(`/CaTune/?signin=n-mine${linkFragment('alice')}`, auth);

    expect(auth.setSession).toHaveBeenCalledExactlyOnceWith(tokensOf('alice'));
    expect(auth.signedInAs()).toEqual(ALICE);
    expect(link.pending()).toBeNull();
    expect(localStorage.getItem(NONCE_KEY)).toBeNull();
    expect(window.location.href).toBe('http://localhost:3000/CaTune/');
  });

  it.each([
    ['no nonce', ''],
    ['a nonce that is not the stored one', '?signin=n-forged'],
  ])('does not sign in a link with %s, and names the account', async (_label, query) => {
    localStorage.setItem(NONCE_KEY, 'n-mine');
    const auth = fakeAuth(ACCOUNTS, ALICE);
    const { link } = await openPage(`/CaTune/${query}${linkFragment('mallory')}`, auth);

    expect(auth.setSession).not.toHaveBeenCalled();
    expect(auth.signedInAs()).toEqual(ALICE);
    expect(link.pending()).toEqual({ email: MALLORY.email, replaces: { email: ALICE.email } });
    expect(window.location.href).toBe('http://localhost:3000/CaTune/');

    await link.confirm();
    expect(auth.signedInAs()).toEqual(MALLORY);
  });

  it('does not sign in on Cancel', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const { link } = await openPage(`/CaTune/${linkFragment('mallory')}`, auth);
    link.cancel();
    expect(auth.setSession).not.toHaveBeenCalled();
    expect(auth.signedInAs()).toBeNull();
  });

  it("leaves another project's link alone, even with this project's nonce", async () => {
    localStorage.setItem(NONCE_KEY, 'n-mine');
    const auth = fakeAuth(ACCOUNTS);
    const { link } = await openPage(
      `/Storage/?signin=n-mine${linkFragment('mallory')}`,
      auth,
      false,
    );

    expect(auth.setSession).not.toHaveBeenCalled();
    expect(auth.fetchUser).not.toHaveBeenCalled();
    expect(link.pending()).toBeNull();
    expect(localStorage.getItem(NONCE_KEY)).toBe('n-mine');
    expect(window.location.href).toBe('http://localhost:3000/Storage/');
  });

  it("keeps the session under the project's own storage key when one is given", async () => {
    const auth = fakeAuth(ACCOUNTS);
    window.history.replaceState(null, '', '/Storage/');
    vi.resetModules();
    sdk.createClient.mockReset().mockReturnValue(auth.client);
    const { createLinkClient } = await import('../supabase.ts');
    const { createSignInLink } = await import('../signin-link.ts');
    await createLinkClient({
      url: PROJECT_URL,
      anonKey: 'anon-key',
      storageKey: 'calab-donation-auth',
      link: createSignInLink(NONCE_KEY),
      param: 'donation_auth',
      ownsLanding: false,
    });
    expect(sdk.createClient).toHaveBeenCalledExactlyOnceWith(PROJECT_URL, 'anon-key', {
      auth: { detectSessionInUrl: false, storageKey: 'calab-donation-auth' },
    });
  });
});

describe('fetchTokenAccount', () => {
  it("asks the project's auth server whose token it is", async () => {
    const auth = fakeAuth(ACCOUNTS);
    const { fetchTokenAccount } = await openPage('/CaTune/', auth);
    const token = tokensOf('alice').access_token;

    expect(await fetchTokenAccount(`${PROJECT_URL}/`, 'anon-key', token)).toEqual(ALICE);
    expect(auth.fetchUser).toHaveBeenCalledWith(`${PROJECT_URL}/auth/v1/user`, {
      headers: { apikey: 'anon-key', Authorization: `Bearer ${token}` },
    });
  });

  it('gives null for a refused token', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const { fetchTokenAccount } = await openPage('/CaTune/', auth);
    expect(await fetchTokenAccount(PROJECT_URL, 'anon-key', 'at-nobody')).toBeNull();
  });
});
