import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { AuthMenuWrapper } from '../AuthMenuWrapper.tsx';
import {
  fakeTurnstile,
  flush,
  installTurnstile,
  removeTurnstile,
  submit,
} from './fake-turnstile.ts';
import type { FakeTurnstile } from './fake-turnstile.ts';

let dispose: (() => void) | undefined;
let turnstile: FakeTurnstile;
const signIn = vi.fn(async (_email: string, _token?: string) => ({ error: null as string | null }));
const signOut = vi.fn(async () => {});

beforeEach(() => {
  turnstile = fakeTurnstile();
  installTurnstile(turnstile);
  signIn.mockClear();
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  removeTurnstile();
  document.body.replaceChildren();
});

function mount(captchaSiteKey?: string): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  dispose = render(
    () => (
      <AuthMenuWrapper
        user={() => null}
        loading={() => false}
        enabled={true}
        signInWithEmail={signIn}
        signOut={signOut}
        captchaSiteKey={captchaSiteKey}
      />
    ),
    root,
  );
  return root;
}

/** Press the menu's Sign In button, which opens or closes the menu. */
function toggleMenu(root: HTMLElement): void {
  root.querySelector<HTMLButtonElement>('button[aria-haspopup="true"]')!.click();
}

describe('the header sign-in menu with a CAPTCHA', () => {
  it('sends no token without a site key', async () => {
    const root = mount();
    toggleMenu(root);
    await flush();
    expect(root.querySelector('[data-testid="captcha"]')).toBeNull();
    submit(root, 'a@lab.edu');
    await flush();
    expect(signIn).toHaveBeenCalledWith('a@lab.edu', undefined);
  });

  it('runs the check only while the menu is open', async () => {
    const root = mount('site-key');
    await flush();
    expect(turnstile.api.render).not.toHaveBeenCalled();

    toggleMenu(root);
    await flush();
    expect(turnstile.api.render).toHaveBeenCalledTimes(1);
    expect(turnstile.api.render.mock.calls[0][1].sitekey).toBe('site-key');

    toggleMenu(root);
    expect(turnstile.api.remove).toHaveBeenCalledWith('w1');
  });

  it('keeps the button off until the check passes, then sends the token once', async () => {
    const root = mount('site-key');
    toggleMenu(root);
    await flush();
    const button = () => root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(button().disabled).toBe(true);
    submit(root, 'a@lab.edu');
    await flush();
    expect(signIn).not.toHaveBeenCalled();

    turnstile.opts().callback('token-1');
    expect(button().disabled).toBe(false);
    signIn.mockResolvedValueOnce({ error: 'captcha verification process failed' });
    submit(root, 'a@lab.edu');
    await flush();
    expect(signIn).toHaveBeenCalledExactlyOnceWith('a@lab.edu', 'token-1');
    // The token is spent: the widget runs again and the button waits for it.
    expect(turnstile.api.reset).toHaveBeenCalledWith('w1');
    expect(button().disabled).toBe(true);
    expect(root.textContent).toContain('captcha verification process failed');
  });

  it('does not send the token of a menu that was closed', async () => {
    const root = mount('site-key');
    toggleMenu(root);
    await flush();
    turnstile.opts().callback('token-1');
    toggleMenu(root);
    toggleMenu(root);
    await flush();
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    submit(root, 'a@lab.edu');
    await flush();
    expect(signIn).not.toHaveBeenCalled();
  });

  it('says so when the check cannot run', async () => {
    const root = mount('site-key');
    toggleMenu(root);
    await flush();
    turnstile.opts()['error-callback']();
    expect(root.querySelector('[data-testid="captcha-error"]')!.textContent).toContain(
      'challenges.cloudflare.com',
    );
  });
});
