// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeAuth, linkFragment, tokensOf } from './fake-auth.ts';
import { fakeTurnstile, installTurnstile, removeTurnstile } from './fake-turnstile.ts';

const auth = {
  signInWithOtp: vi.fn(
    async (_request: unknown): Promise<{ error: { message: string } | null }> => ({
      error: null,
    }),
  ),
  signOut: vi.fn(async () => ({ error: null })),
};
const createClient = vi.fn((..._args: unknown[]): unknown => ({ auth }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => createClient(...args),
}));

import { mountLandingAuth } from '../landing-auth.ts';

const CONFIG = { supabaseUrl: 'https://abcdefgh.supabase.co', supabaseAnonKey: 'anon-key' };
const STORAGE_KEY = 'sb-abcdefgh-auth-token';
const NONCE_KEY = 'calab-signin-nonce';
const CLIENT_OPTIONS = { auth: { detectSessionInUrl: false } };
const ALICE = { id: 'u-alice', email: 'alice@lab.edu' };
const MALLORY = { id: 'u-mallory', email: 'mallory@evil.example' };
const ACCOUNTS = { alice: ALICE, mallory: MALLORY };

let menu: HTMLElement;

/** The menu's button or paragraph with exactly this text. */
function byText(text: string): HTMLElement | undefined {
  return [...menu.querySelectorAll<HTMLElement>('button, p')].find((el) => el.textContent === text);
}

/** A turn of the event loop, for asserting that nothing asynchronous was started. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The menu's button or paragraph with this text, once the click handler's awaits have run. */
async function appears(text: string): Promise<HTMLElement> {
  return vi.waitFor(() => {
    const el = byText(text);
    if (!el) throw new Error(`"${text}" is not shown`);
    return el;
  });
}

/** The listeners that close the dropdown are attached on the next animation frame. */
async function nextFrame(): Promise<void> {
  await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
}

/** The element of the sign-in link's card with exactly this text, once it is shown. */
async function inCard(text: string): Promise<HTMLElement> {
  return vi.waitFor(() => {
    const el = [...document.querySelectorAll<HTMLElement>('main .auth-cb__card *')].find(
      (node) => node.textContent === text,
    );
    if (!el) throw new Error(`"${text}" is not in the card`);
    return el;
  });
}

/**
 * Mount the menu as a page opened at `url` would, with `auth` as the project.
 * The module is loaded anew, because it reads the page's address as it loads.
 */
async function openLanding(url: string, auth: ReturnType<typeof fakeAuth>): Promise<void> {
  window.history.replaceState(null, '', url);
  vi.resetModules();
  createClient.mockReturnValueOnce(auth.client);
  vi.stubGlobal('fetch', auth.fetchUser);
  const landing = await import('../landing-auth.ts');
  landing.mountLandingAuth(menu, CONFIG);
}

beforeEach(() => {
  document.body.innerHTML = '<div id="auth-menu"></div><main><p>apps</p></main>';
  menu = document.getElementById('auth-menu')!;
  window.history.replaceState(null, '', '/');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('mountLandingAuth', () => {
  it('refuses a page without the menu element', () => {
    expect(() => mountLandingAuth(null, CONFIG)).toThrow('Missing #auth-menu');
  });

  it('shows Sign In to a signed-out visitor without loading the SDK', async () => {
    mountLandingAuth(menu, CONFIG);
    await settle();
    expect(byText('Sign In')).toBeDefined();
    expect(menu.querySelector('.auth-landing__dropdown')).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    expect(document.querySelector('main')?.textContent).toBe('apps');
  });

  it('sends a sign-in link that returns to this page', async () => {
    mountLandingAuth(menu, CONFIG);
    byText('Sign In')!.click();
    const input = menu.querySelector('input')!;
    expect(input.type).toBe('email');

    // An empty address sends nothing.
    byText('Send Sign-In Link')!.click();
    await settle();
    expect(createClient).not.toHaveBeenCalled();

    input.value = '  a@lab.edu ';
    byText('Send Sign-In Link')!.click();
    await appears('Check your email for a sign-in link.');
    expect(createClient).toHaveBeenCalledExactlyOnceWith(
      CONFIG.supabaseUrl,
      CONFIG.supabaseAnonKey,
      CLIENT_OPTIONS,
    );
    const nonce = localStorage.getItem(NONCE_KEY);
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(auth.signInWithOtp).toHaveBeenCalledExactlyOnceWith({
      email: 'a@lab.edu',
      options: { emailRedirectTo: `http://localhost:3000/?signin=${nonce}` },
    });
    expect(menu.querySelector('input')).toBeNull();
  });

  it("shows Supabase's error and lets the visitor retry with the same client", async () => {
    auth.signInWithOtp.mockResolvedValueOnce({ error: { message: 'Rate limit exceeded' } });
    mountLandingAuth(menu, CONFIG);
    byText('Sign In')!.click();
    menu.querySelector('input')!.value = 'a@lab.edu';
    const send = byText('Send Sign-In Link') as HTMLButtonElement;
    send.click();
    expect(send.disabled).toBe(true);
    const error = await appears('Rate limit exceeded');
    expect(error.className).toBe('auth-landing__error');
    expect(send.disabled).toBe(false);

    send.click();
    await appears('Check your email for a sign-in link.');
    expect(createClient).toHaveBeenCalledTimes(1);
  });

  it('closes the dropdown on Escape and on a press outside the menu', async () => {
    mountLandingAuth(menu, CONFIG);
    byText('Sign In')!.click();
    await nextFrame();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(menu.querySelector('.auth-landing__dropdown')).toBeNull();

    byText('Sign In')!.click();
    await nextFrame();
    menu.querySelector('input')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(menu.querySelector('.auth-landing__dropdown')).not.toBeNull();
    document.querySelector('main')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(menu.querySelector('.auth-landing__dropdown')).toBeNull();
  });

  it("shows the stored session's initial, and signs out locally", async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ user: { email: 'marie@lab.edu' } }));
    mountLandingAuth(menu, CONFIG);
    const avatar = menu.querySelector<HTMLElement>('.auth-landing__avatar')!;
    expect(avatar.textContent).toBe('M');
    expect(createClient).not.toHaveBeenCalled();

    avatar.click();
    expect(menu.querySelector('.auth-landing__email')?.textContent).toBe('marie@lab.edu');
    // The SDK's signOut clears the stored session; the fake stands in for that.
    auth.signOut.mockImplementationOnce(async () => {
      localStorage.removeItem(STORAGE_KEY);
      return { error: null };
    });
    byText('Sign Out')!.click();
    await appears('Sign In');
    expect(auth.signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' });
  });

  it('treats an unreadable stored session as signed out', () => {
    localStorage.setItem(STORAGE_KEY, '{not json');
    mountLandingAuth(menu, CONFIG);
    expect(byText('Sign In')).toBeDefined();
  });
});

describe('mountLandingAuth with a CAPTCHA', () => {
  const WITH_CAPTCHA = { ...CONFIG, captchaSiteKey: 'site-key' };
  let turnstile: ReturnType<typeof fakeTurnstile>;

  beforeEach(() => {
    turnstile = fakeTurnstile();
    installTurnstile(turnstile);
  });
  afterEach(() => removeTurnstile());

  /** Open the sign-in form and wait for the check to be rendered in it. */
  async function openForm(): Promise<HTMLButtonElement> {
    byText('Sign In')!.click();
    await vi.waitFor(() => expect(turnstile.api.render).toHaveBeenCalledTimes(1));
    return byText('Send Sign-In Link') as HTMLButtonElement;
  }

  it('runs the check only while the sign-in form is open', async () => {
    mountLandingAuth(menu, WITH_CAPTCHA);
    await settle();
    expect(turnstile.api.render).not.toHaveBeenCalled();

    await openForm();
    expect(turnstile.host().className).toBe('auth-landing__captcha');
    expect(menu.contains(turnstile.host())).toBe(true);
    expect(turnstile.opts().sitekey).toBe('site-key');

    await nextFrame();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(turnstile.api.remove).toHaveBeenCalledExactlyOnceWith('w1');
  });

  it('keeps the button off until the check passes, then sends the token', async () => {
    mountLandingAuth(menu, WITH_CAPTCHA);
    const send = await openForm();
    menu.querySelector('input')!.value = 'a@lab.edu';
    expect(send.disabled).toBe(true);
    send.click();
    await settle();
    expect(createClient).not.toHaveBeenCalled();

    turnstile.opts().callback('token-1');
    expect(send.disabled).toBe(false);
    turnstile.opts()['expired-callback']();
    expect(send.disabled).toBe(true);
    turnstile.opts().callback('token-2');
    send.click();
    await appears('Check your email for a sign-in link.');
    expect(auth.signInWithOtp).toHaveBeenCalledExactlyOnceWith({
      email: 'a@lab.edu',
      options: {
        emailRedirectTo: `http://localhost:3000/?signin=${localStorage.getItem(NONCE_KEY)}`,
        captchaToken: 'token-2',
      },
    });
    expect(turnstile.api.remove).toHaveBeenCalledExactlyOnceWith('w1');
  });

  it('runs the check again after a refused attempt', async () => {
    auth.signInWithOtp.mockResolvedValueOnce({
      error: { message: 'captcha verification process failed' },
    });
    mountLandingAuth(menu, WITH_CAPTCHA);
    const send = await openForm();
    menu.querySelector('input')!.value = 'a@lab.edu';
    turnstile.opts().callback('token-1');
    send.click();
    await appears('captcha verification process failed');
    expect(turnstile.api.reset).toHaveBeenCalledExactlyOnceWith('w1');
    expect(send.disabled).toBe(true);

    turnstile.opts().callback('token-2');
    expect(send.disabled).toBe(false);
    expect(byText('captcha verification process failed')).toBeUndefined();
  });

  it('says so when the check cannot run', async () => {
    mountLandingAuth(menu, WITH_CAPTCHA);
    const send = await openForm();
    turnstile.opts().callback('token-1');
    turnstile.opts()['error-callback']();
    const error = menu.querySelector('[data-testid="captcha-error"]')!;
    expect(error.textContent).toContain('challenges.cloudflare.com');
    expect(send.disabled).toBe(true);
  });
});

describe('mountLandingAuth on the return of a sign-in link', () => {
  it('signs in at once with the nonce this browser stored, which is then spent', async () => {
    localStorage.setItem(NONCE_KEY, 'n-mine');
    const server = fakeAuth(ACCOUNTS);
    await openLanding(`/?signin=n-mine${linkFragment('alice')}`, server);

    await inCard("You're signed in");
    expect(server.setSession).toHaveBeenCalledExactlyOnceWith(tokensOf('alice'));
    expect(server.signedInAs()).toEqual(ALICE);
    expect(localStorage.getItem(NONCE_KEY)).toBeNull();
    expect(createClient).toHaveBeenCalledExactlyOnceWith(
      CONFIG.supabaseUrl,
      CONFIG.supabaseAnonKey,
      CLIENT_OPTIONS,
    );
    expect(window.location.href).toBe('http://localhost:3000/');
    expect(document.querySelector('main')?.textContent).not.toContain('apps');
    expect(document.querySelector('main button')).toBeNull();
    expect(menu.childElementCount).toBe(0);
  });

  it.each([
    ['without a nonce', ''],
    ['with a nonce this browser did not store', '?signin=n-other'],
  ])('asks before a link %s signs in, and signs in on Continue', async (_name, query) => {
    localStorage.setItem(NONCE_KEY, 'n-mine');
    const server = fakeAuth(ACCOUNTS);
    await openLanding(`/${query}${linkFragment('mallory')}`, server);

    await inCard('Sign in with this link?');
    expect(document.querySelector('[data-testid="signin-link-email"]')?.textContent).toBe(
      MALLORY.email,
    );
    expect(document.querySelector('.auth-cb__text--warning')).toBeNull();
    expect(server.setSession).not.toHaveBeenCalled();
    expect(server.signedInAs()).toBeNull();
    expect(window.location.href).toBe('http://localhost:3000/');

    const proceed = (await inCard('Continue')) as HTMLButtonElement;
    const cancel = (await inCard('Cancel')) as HTMLButtonElement;
    proceed.click();
    expect(proceed.disabled).toBe(true);
    expect(cancel.disabled).toBe(true);
    await inCard('This browser is signed in.');
    expect(server.setSession).toHaveBeenCalledExactlyOnceWith(tokensOf('mallory'));
    expect(server.signedInAs()).toEqual(MALLORY);
    await inCard('Open CaLab');
  });

  it('names the sign-in a link replaces, and keeps it on Cancel', async () => {
    const server = fakeAuth(ACCOUNTS, ALICE);
    await openLanding(`/${linkFragment('mallory')}`, server);

    await inCard(`You are signed in here as ${ALICE.email}. Continuing replaces that sign-in.`);
    (await inCard('Cancel')).click();
    await inCard('Sign-in cancelled');
    expect(server.setSession).not.toHaveBeenCalled();
    expect(server.signedInAs()).toEqual(ALICE);
  });

  it('does not ask for a link of the account already signed in', async () => {
    const server = fakeAuth(ACCOUNTS, ALICE);
    await openLanding(`/${linkFragment('alice')}`, server);

    await inCard("You're signed in");
    expect(server.setSession).not.toHaveBeenCalled();
  });

  it("shows the account's email as text", async () => {
    const markup = '<img src=x onerror=alert(1)>@lab.edu';
    const server = fakeAuth({ eve: { id: 'u-eve', email: markup } });
    await openLanding(`/${linkFragment('eve')}`, server);

    await inCard(markup);
    expect(document.querySelector('main img')).toBeNull();
  });

  it.each([
    ['#token_hash=abc&type=email', 'Reason: the link carried no sign-in tokens'],
    [
      '#access_token=at-nobody&refresh_token=rt-nobody',
      'Reason: the link is invalid or has expired',
    ],
  ])('reports a link that cannot sign in (%s)', async (fragment, reason) => {
    const server = fakeAuth(ACCOUNTS);
    await openLanding(`/${fragment}`, server);

    await inCard('Sign-in failed');
    await inCard(reason);
    expect(server.setSession).not.toHaveBeenCalled();
    expect(menu.childElementCount).toBe(0);
  });
});
