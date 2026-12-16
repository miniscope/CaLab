// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = {
  signInWithOtp: vi.fn(async (): Promise<{ error: { message: string } | null }> => ({
    error: null,
  })),
  signOut: vi.fn(async () => ({ error: null })),
};
const createClient = vi.fn((..._args: unknown[]) => ({ auth }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => createClient(...args),
}));

import { mountLandingAuth } from '../landing-auth.ts';

const CONFIG = { supabaseUrl: 'https://abcdefgh.supabase.co', supabaseAnonKey: 'anon-key' };
const STORAGE_KEY = 'sb-abcdefgh-auth-token';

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

beforeEach(() => {
  document.body.innerHTML = '<div id="auth-menu"></div><main><p>apps</p></main>';
  menu = document.getElementById('auth-menu')!;
  window.location.hash = '';
});

afterEach(() => {
  localStorage.clear();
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
    );
    expect(auth.signInWithOtp).toHaveBeenCalledExactlyOnceWith({
      email: 'a@lab.edu',
      options: { emailRedirectTo: window.location.origin + window.location.pathname },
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

  it.each(['#access_token=a.b.c&refresh_token=r&type=magiclink', '#token_hash=abc&type=email'])(
    'on the return of a sign-in link (%s) confirms and creates the client',
    async (hash) => {
      window.location.hash = hash;
      mountLandingAuth(menu, CONFIG);
      expect(document.querySelector('main .auth-cb__heading')?.textContent).toBe(
        "You're signed in",
      );
      expect(document.querySelector('main')?.textContent).not.toContain('apps');
      expect(menu.childElementCount).toBe(0);
      await vi.waitFor(() =>
        expect(createClient).toHaveBeenCalledExactlyOnceWith(
          CONFIG.supabaseUrl,
          CONFIG.supabaseAnonKey,
        ),
      );
    },
  );
});
