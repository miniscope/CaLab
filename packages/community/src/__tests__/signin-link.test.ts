// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSignInLink,
  isAuthReturnFragment,
  linkError,
  readSignInReturn,
  signInReturnUrl,
  tokensFromHash,
  urlWithoutSignInReturn,
} from '../signin-link.ts';
import type { SignInReturn } from '../signin-link.ts';
import { fakeAuth, linkFragment, tokensOf } from './fake-auth.ts';

const ALICE = { id: 'u-alice', email: 'alice@lab.edu' };
const MALLORY = { id: 'u-mallory', email: 'mallory@evil.example' };
const ANON = { id: 'u-anon', email: '', is_anonymous: true };
const ACCOUNTS = { alice: ALICE, mallory: MALLORY };
const NONCE_KEY = 'test-signin-nonce';

/** The return of a link for `name`, with `nonce` in its address. */
function linkFor(name: string, nonce: string | null): SignInReturn {
  return { tokens: tokensOf(name), nonce, error: null };
}

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  localStorage.clear();
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('sign-in link helpers', () => {
  it('builds the return address: the nonce in the parameter, no fragment, other params kept', () => {
    const u = new URL(
      signInReturnUrl('https://miniscope.github.io/CaLab/cala/?compress#x', 'donation_auth', 'n1'),
    );
    expect(u.pathname).toBe('/CaLab/cala/');
    expect(u.searchParams.get('compress')).toBe('');
    expect(u.searchParams.get('donation_auth')).toBe('n1');
    expect(u.hash).toBe('');
  });

  it('reads both tokens from a magic-link fragment', () => {
    expect(tokensFromHash('#access_token=a.b.c&refresh_token=r1&type=magiclink')).toEqual({
      access_token: 'a.b.c',
      refresh_token: 'r1',
    });
    expect(tokensFromHash('#error=access_denied&error_description=expired')).toBeNull();
    expect(tokensFromHash('')).toBeNull();
  });

  it('reads tokens, nonce and failure from a return address', () => {
    expect(
      readSignInReturn('http://localhost:5173/?signin=n1#access_token=a&refresh_token=b', 'signin'),
    ).toEqual({ tokens: { access_token: 'a', refresh_token: 'b' }, nonce: 'n1', error: null });
    expect(
      readSignInReturn('http://localhost:5173/#access_token=a&refresh_token=b', 'signin').nonce,
    ).toBeNull();
  });

  it('cleans the nonce and the tokens out of the URL', () => {
    expect(
      urlWithoutSignInReturn(
        'http://localhost:5173/?donation_auth=n1&compress#access_token=a&refresh_token=b',
      ),
    ).toBe('http://localhost:5173/?compress=');
    expect(
      urlWithoutSignInReturn('http://localhost:5173/?signin=n1#access_token=a&refresh_token=b'),
    ).toBe('http://localhost:5173/');
  });

  it("keeps an app's own route fragment when cleaning up", () => {
    expect(urlWithoutSignInReturn('http://localhost:5173/?donation_auth=n1#/donations')).toBe(
      'http://localhost:5173/#/donations',
    );
  });

  it("reports Supabase's reason for a failed link", () => {
    expect(
      linkError(
        'http://localhost:5173/?donation_auth=n1#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
      ),
    ).toBe('Email link is invalid or has expired');
    expect(linkError('http://localhost:5173/?donation_auth=n1&code=abc')).toContain('PKCE');
    expect(linkError('http://localhost:5173/?donation_auth=n1')).toBeNull();
  });

  it('spots a sign-in link result in a fragment and leaves app routes alone', () => {
    expect(isAuthReturnFragment('#access_token=a&refresh_token=b&type=magiclink')).toBe(true);
    expect(isAuthReturnFragment('#error=access_denied&error_description=expired')).toBe(true);
    expect(isAuthReturnFragment('')).toBe(false);
    expect(isAuthReturnFragment('#/overview')).toBe(false);
    expect(isAuthReturnFragment('#/cala?app=cala&range=30d')).toBe(false);
  });
});

describe('the nonce of a sign-in link', () => {
  it('is random, 128 bits, and kept in this browser', () => {
    const link = createSignInLink(NONCE_KEY);
    const a = link.issueNonce();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(localStorage.getItem(NONCE_KEY)).toBe(a);
    const b = link.issueNonce();
    expect(b).not.toBe(a);
    expect(localStorage.getItem(NONCE_KEY)).toBe(b);
  });

  it('signs in at once when the link returns it, and is spent', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const link = createSignInLink(NONCE_KEY);
    const nonce = link.issueNonce();

    await link.consume(auth.client, linkFor('alice', nonce), auth.accountOf);
    expect(auth.setSession).toHaveBeenCalledExactlyOnceWith(tokensOf('alice'));
    expect(auth.signedInAs()).toEqual(ALICE);
    expect(link.pending()).toBeNull();
    expect(link.error()).toBeNull();
    expect(localStorage.getItem(NONCE_KEY)).toBeNull();

    // The same address again, with another account's tokens: the nonce is gone.
    await link.consume(auth.client, linkFor('mallory', nonce), auth.accountOf);
    expect(auth.setSession).toHaveBeenCalledTimes(1);
    expect(auth.signedInAs()).toEqual(ALICE);
    expect(link.pending()?.email).toBe(MALLORY.email);
  });

  it('is not spent by a link with another nonce', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const link = createSignInLink(NONCE_KEY);
    const nonce = link.issueNonce();

    await link.consume(auth.client, linkFor('mallory', 'f'.repeat(32)), auth.accountOf);
    expect(auth.setSession).not.toHaveBeenCalled();
    expect(localStorage.getItem(NONCE_KEY)).toBe(nonce);
  });

  it('asks for every link where storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const auth = fakeAuth(ACCOUNTS);
    const link = createSignInLink(NONCE_KEY);
    const nonce = link.issueNonce();

    await link.consume(auth.client, linkFor('alice', nonce), auth.accountOf);
    expect(auth.setSession).not.toHaveBeenCalled();
    expect(link.pending()?.email).toBe(ALICE.email);
  });
});

describe('a sign-in link this browser did not ask for', () => {
  it.each([
    ['no nonce', null],
    ['an empty nonce', ''],
    ['the nonce of older links', '1'],
    ['another nonce', 'f'.repeat(32)],
  ])('does not sign in with %s, and names the account', async (_label, nonce) => {
    const auth = fakeAuth(ACCOUNTS);
    const link = createSignInLink(NONCE_KEY);
    link.issueNonce();

    await link.consume(auth.client, linkFor('mallory', nonce), auth.accountOf);
    expect(auth.setSession).not.toHaveBeenCalled();
    expect(auth.signedInAs()).toBeNull();
    expect(link.pending()).toEqual({ email: MALLORY.email, replaces: null });
    expect(link.confirmed()).toBe(false);
    expect(link.error()).toBeNull();
  });

  it('signs in on Continue', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const link = createSignInLink(NONCE_KEY);
    await link.consume(auth.client, linkFor('alice', null), auth.accountOf);

    await link.confirm();
    expect(auth.setSession).toHaveBeenCalledExactlyOnceWith(tokensOf('alice'));
    expect(auth.signedInAs()).toEqual(ALICE);
    expect(link.pending()).toBeNull();
    expect(link.confirmed()).toBe(true);

    await link.confirm();
    expect(auth.setSession).toHaveBeenCalledTimes(1);
  });

  it('does not sign in on Cancel, and drops the link', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const link = createSignInLink(NONCE_KEY);
    await link.consume(auth.client, linkFor('mallory', null), auth.accountOf);

    link.cancel();
    expect(link.pending()).toBeNull();
    expect(link.cancelled()).toBe(true);
    await link.confirm();
    expect(auth.setSession).not.toHaveBeenCalled();
    expect(auth.signedInAs()).toBeNull();
    expect(link.confirmed()).toBe(false);
  });

  it('leaves another account signed in until Continue, and says it will be replaced', async () => {
    const auth = fakeAuth(ACCOUNTS, ALICE);
    const link = createSignInLink(NONCE_KEY);

    await link.consume(auth.client, linkFor('mallory', null), auth.accountOf);
    expect(auth.setSession).not.toHaveBeenCalled();
    expect(auth.signedInAs()).toEqual(ALICE);
    expect(link.pending()).toEqual({ email: MALLORY.email, replaces: { email: ALICE.email } });

    await link.confirm();
    expect(auth.signedInAs()).toEqual(MALLORY);
  });

  it('keeps another account signed in on Cancel', async () => {
    const auth = fakeAuth(ACCOUNTS, ALICE);
    const link = createSignInLink(NONCE_KEY);
    await link.consume(auth.client, linkFor('mallory', null), auth.accountOf);

    link.cancel();
    expect(auth.setSession).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(auth.signedInAs()).toEqual(ALICE);
  });

  it('does not count an anonymous analytics session as a sign-in to replace', async () => {
    const auth = fakeAuth(ACCOUNTS, ANON);
    const link = createSignInLink(NONCE_KEY);
    await link.consume(auth.client, linkFor('alice', null), auth.accountOf);
    expect(link.pending()).toEqual({ email: ALICE.email, replaces: null });
  });

  it('does not ask when the link is for the account already signed in', async () => {
    const auth = fakeAuth(ACCOUNTS, ALICE);
    const link = createSignInLink(NONCE_KEY);
    await link.consume(auth.client, linkFor('alice', null), auth.accountOf);
    expect(link.pending()).toBeNull();
    expect(link.error()).toBeNull();
    expect(auth.setSession).not.toHaveBeenCalled();
  });

  it('fails, without a prompt, when the auth server refuses the token', async () => {
    const auth = fakeAuth(ACCOUNTS, ALICE);
    const link = createSignInLink(NONCE_KEY);
    await link.consume(auth.client, linkFor('nobody', null), auth.accountOf);
    expect(link.pending()).toBeNull();
    expect(link.error()).toBe('the link is invalid or has expired');
    expect(auth.setSession).not.toHaveBeenCalled();
    expect(auth.signedInAs()).toEqual(ALICE);
  });

  it('signs out again when Continue signed in to another account than the one named', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const link = createSignInLink(NONCE_KEY);
    const mixed = {
      access_token: tokensOf('alice').access_token,
      refresh_token: tokensOf('mallory').refresh_token,
    };
    await link.consume(auth.client, { tokens: mixed, nonce: null, error: null }, auth.accountOf);
    expect(link.pending()?.email).toBe(ALICE.email);

    await link.confirm();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(auth.signedInAs()).toBeNull();
    expect(link.confirmed()).toBe(false);
    expect(link.error()).toContain('another account');
  });
});

describe('a failed sign-in link', () => {
  it("reports the link's own reason and never signs in", async () => {
    const auth = fakeAuth(ACCOUNTS);
    const link = createSignInLink(NONCE_KEY);
    await link.consume(
      auth.client,
      { tokens: null, nonce: link.issueNonce(), error: 'Email link is invalid or has expired' },
      auth.accountOf,
    );
    expect(link.error()).toBe('Email link is invalid or has expired');
    expect(auth.setSession).not.toHaveBeenCalled();
  });

  it('reports a refused session, and a thrown error, without rejecting', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const link = createSignInLink(NONCE_KEY);
    await link.consume(auth.client, linkFor('nobody', link.issueNonce()), auth.accountOf);
    expect(link.error()).toBe('Invalid JWT');

    const offline = createSignInLink(NONCE_KEY);
    await offline.consume(auth.client, linkFor('alice', null), async () => {
      throw new Error('Failed to fetch');
    });
    expect(offline.error()).toBe('Failed to fetch');
    expect(offline.pending()).toBeNull();
  });

  it('never logs a token', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const link = createSignInLink(NONCE_KEY);
    await link.consume(auth.client, linkFor('nobody', null), auth.accountOf);
    await link.consume(auth.client, linkFor('nobody', link.issueNonce()), auth.accountOf);
    expect(logged).toHaveBeenCalled();
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/at-|rt-/);
  });
});

describe('the address the page was opened with', () => {
  /** Load the module as a page opened at `url` would. */
  async function openPage(url: string) {
    window.history.replaceState(null, '', url);
    vi.resetModules();
    return import('../signin-link.ts');
  }

  it('loses the tokens and the nonce at once; the page still reads them', async () => {
    const page = await openPage(`/Storage/?donation_auth=n1&compress${linkFragment('alice')}`);
    expect(window.location.href).toBe('http://localhost:3000/Storage/?compress=');
    expect(page.landingSignInReturn('donation_auth')).toEqual({
      tokens: tokensOf('alice'),
      nonce: 'n1',
      error: null,
    });
    expect(page.landingHasParam('donation_auth')).toBe(true);
    expect(page.landingHasAuthReturn()).toBe(true);
    expect(page.isAuthCallback()).toBe(true);
  });

  it('loses a community link, a failed link and a nonce without tokens alike', async () => {
    await openPage(`/CaTune/?signin=n1${linkFragment('alice')}`);
    expect(window.location.href).toBe('http://localhost:3000/CaTune/');

    const failed = await openPage('/CaTune/#error=access_denied&error_description=expired');
    expect(window.location.href).toBe('http://localhost:3000/CaTune/');
    expect(failed.landingSignInReturn('signin').error).toBe('expired');
    expect(failed.isAuthCallback()).toBe(false);

    await openPage('/Admin/?donation_auth=n1#/donations');
    expect(window.location.href).toBe('http://localhost:3000/Admin/#/donations');
  });

  it('is left as it is without a sign-in link', async () => {
    const page = await openPage('/Cala/?compress&debug#/run');
    expect(window.location.href).toBe('http://localhost:3000/Cala/?compress&debug#/run');
    expect(page.landingHasAuthReturn()).toBe(false);
    expect(page.isAuthCallback()).toBe(false);
    expect(page.landingSignInReturn('signin')).toEqual({ tokens: null, nonce: null, error: null });
  });
});
