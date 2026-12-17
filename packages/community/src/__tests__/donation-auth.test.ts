// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeAuth, linkFragment, tokensOf } from './fake-auth.ts';

const sdk = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: sdk.createClient }));

const DONATION_URL = 'https://donation.supabase.test';
const NONCE_KEY = 'calab-donation-signin-nonce';
const ALICE = { id: 'u-alice', email: 'alice@lab.edu' };
const MALLORY = { id: 'u-mallory', email: 'mallory@evil.example' };
const ACCOUNTS = { alice: ALICE, mallory: MALLORY };

type Auth = ReturnType<typeof fakeAuth>;

/** Load donation-auth as a page opened at `url` would, with `auth` as the donation project. */
async function openPage(url: string, auth: Auth) {
  window.history.replaceState(null, '', url);
  vi.resetModules();
  // supabase.ts as it is with a separate donation project configured.
  vi.doMock('../supabase.ts', async (importOriginal) => {
    const { DONATION_AUTH_PARAM, landingHasParam } = await import('../signin-link.ts');
    return {
      ...(await importOriginal<typeof import('../supabase.ts')>()),
      separateDonationProject: true,
      donationSupabaseUrl: DONATION_URL,
      donationSupabaseAnonKey: 'anon-key',
      isDonationAuthReturn: () => landingHasParam(DONATION_AUTH_PARAM),
    };
  });
  sdk.createClient.mockReset().mockReturnValue(auth.client);
  vi.stubGlobal('fetch', auth.fetchUser);
  const page = await import('../donation-auth.ts');
  page.initDonationAuth();
  await vi.waitFor(() => expect(page.donationAuthLoading()).toBe(false));
  return page;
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

describe('asking for a donation sign-in link', () => {
  it('returns to this page with a nonce kept in this browser', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const page = await openPage('/cala/?compress#/run', auth);

    expect(await page.signInForDonation('alice@lab.edu', 'captcha-1')).toEqual({ error: null });
    const request = auth.signInWithOtp.mock.calls[0][0];
    expect(request).toMatchObject({
      email: 'alice@lab.edu',
      options: { captchaToken: 'captcha-1' },
    });
    const returnTo = new URL(request.options.emailRedirectTo);
    expect(returnTo.pathname).toBe('/cala/');
    expect(returnTo.searchParams.get('compress')).toBe('');
    expect(returnTo.hash).toBe('');
    expect(returnTo.searchParams.get('donation_auth')).toMatch(/^[0-9a-f]{32}$/);
    expect(returnTo.searchParams.get('donation_auth')).toBe(localStorage.getItem(NONCE_KEY));
  });
});

describe('asking for a sign-in link where sharing uses the community project', () => {
  it("sends the attempt's CAPTCHA token to the community project", async () => {
    const auth = fakeAuth(ACCOUNTS);
    window.history.replaceState(null, '', '/Storage/');
    vi.resetModules();
    vi.doMock('../supabase.ts', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../supabase.ts')>()),
      separateDonationProject: false,
      supabaseEnabled: true,
      getSupabase: async () => auth.client,
    }));
    const page = await import('../donation-auth.ts');

    expect(await page.signInForDonation('alice@lab.edu', 'captcha-2')).toEqual({ error: null });
    const request = auth.signInWithOtp.mock.calls[0][0];
    expect(request).toMatchObject({
      email: 'alice@lab.edu',
      options: { captchaToken: 'captcha-2' },
    });
    expect(new URL(request.options.emailRedirectTo).searchParams.has('signin')).toBe(true);
  });
});

describe('the page a donation sign-in link opens', () => {
  it('signs in at once with the nonce this browser stored, which is then spent', async () => {
    localStorage.setItem(NONCE_KEY, 'n-mine');
    const auth = fakeAuth(ACCOUNTS);
    const page = await openPage(`/Storage/?donation_auth=n-mine${linkFragment('alice')}`, auth);

    expect(page.isDonationAuthReturn()).toBe(true);
    expect(auth.setSession).toHaveBeenCalledExactlyOnceWith(tokensOf('alice'));
    expect(page.donationUser()).toEqual(ALICE);
    expect(page.donationSignInLink.pending()).toBeNull();
    expect(page.donationSignInLink.error()).toBeNull();
    expect(localStorage.getItem(NONCE_KEY)).toBeNull();
    expect(window.location.href).toBe('http://localhost:3000/Storage/');
    expect(sdk.createClient).toHaveBeenCalledWith(
      DONATION_URL,
      'anon-key',
      expect.objectContaining({ auth: expect.objectContaining({ detectSessionInUrl: false }) }),
    );
  });

  it.each([
    ['without a stored nonce (another browser)', null, 'n-other'],
    ['with the flag of older links', 'n-mine', '1'],
    ['with a nonce that is not the stored one', 'n-mine', 'n-forged'],
  ])('does not sign in %s, and names the account', async (_label, stored, inLink) => {
    if (stored) localStorage.setItem(NONCE_KEY, stored);
    const auth = fakeAuth(ACCOUNTS);
    const page = await openPage(
      `/Storage/?donation_auth=${inLink}${linkFragment('mallory')}`,
      auth,
    );

    expect(auth.setSession).not.toHaveBeenCalled();
    expect(page.donationUser()).toBeNull();
    expect(page.donationSignInLink.pending()).toEqual({ email: MALLORY.email, replaces: null });
    expect(localStorage.getItem(NONCE_KEY)).toBe(stored);
    expect(window.location.href).toBe('http://localhost:3000/Storage/');
    expect(auth.fetchUser).toHaveBeenCalledWith(`${DONATION_URL}/auth/v1/user`, {
      headers: { apikey: 'anon-key', Authorization: `Bearer ${tokensOf('mallory').access_token}` },
    });
  });

  it('signs in on Continue', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const page = await openPage(`/Storage/?donation_auth=n-other${linkFragment('alice')}`, auth);

    await page.donationSignInLink.confirm();
    expect(auth.setSession).toHaveBeenCalledExactlyOnceWith(tokensOf('alice'));
    expect(page.donationUser()).toEqual(ALICE);
    expect(page.donationSignInLink.pending()).toBeNull();
    expect(page.donationSignInLink.confirmed()).toBe(true);
  });

  it('does not sign in on Cancel', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const page = await openPage(`/Storage/?donation_auth=n-other${linkFragment('mallory')}`, auth);

    page.donationSignInLink.cancel();
    await page.donationSignInLink.confirm();
    expect(auth.setSession).not.toHaveBeenCalled();
    expect(page.donationUser()).toBeNull();
    expect(page.donationSignInLink.cancelled()).toBe(true);
    expect(window.location.href).toBe('http://localhost:3000/Storage/');
  });

  it('keeps the account signed in here until Continue replaces it', async () => {
    const auth = fakeAuth(ACCOUNTS, ALICE);
    const page = await openPage(`/Storage/?donation_auth=1${linkFragment('mallory')}`, auth);

    expect(auth.setSession).not.toHaveBeenCalled();
    expect(page.donationUser()).toEqual(ALICE);
    expect(page.donationSignInLink.pending()).toEqual({
      email: MALLORY.email,
      replaces: { email: ALICE.email },
    });

    await page.donationSignInLink.confirm();
    expect(page.donationUser()).toEqual(MALLORY);
  });

  it("reports a failed link's reason, and cleans the address", async () => {
    const auth = fakeAuth(ACCOUNTS, ALICE);
    const page = await openPage(
      '/Admin/?donation_auth=n1#error=access_denied&error_description=Email+link+is+invalid+or+has+expired',
      auth,
    );
    expect(page.donationSignInLink.error()).toBe('Email link is invalid or has expired');
    expect(auth.setSession).not.toHaveBeenCalled();
    expect(page.donationUser()).toEqual(ALICE);
    expect(window.location.href).toBe('http://localhost:3000/Admin/');
  });

  it('takes a link straight from its request to a silent sign-in', async () => {
    const auth = fakeAuth(ACCOUNTS);
    const asking = await openPage('/Storage/', auth);
    await asking.signInForDonation('alice@lab.edu');
    const returnTo = auth.signInWithOtp.mock.calls[0][0].options.emailRedirectTo;

    const page = await openPage(`${returnTo}${linkFragment('alice')}`, auth);
    expect(page.donationSignInLink.pending()).toBeNull();
    expect(page.donationUser()).toEqual(ALICE);
  });
});
