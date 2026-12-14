import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { AuthGate, type TurnstileApi } from '@calab/community-ui';
import { flush } from './mock-community.ts';

// uPlot (pulled in through @calab/community-ui) needs a real browser.
vi.mock('uplot', () => ({ default: class {} }));
vi.mock('@dschz/solid-uplot', () => ({ SolidUplot: () => null }));

/** `window.turnstile` as Cloudflare's script would set it; `opts` are the rendered widget's. */
function fakeTurnstile() {
  let opts: Parameters<TurnstileApi['render']>[1] | undefined;
  const api = {
    render: vi.fn((_el: HTMLElement, o: Parameters<TurnstileApi['render']>[1]) => {
      opts = o;
      return 'w1';
    }),
    reset: vi.fn(),
    remove: vi.fn(),
  };
  return { api, opts: () => opts! };
}

let dispose: (() => void) | undefined;
let turnstile: ReturnType<typeof fakeTurnstile>;
const signIn = vi.fn(async (_email: string, _token?: string) => ({ error: null as string | null }));

beforeEach(() => {
  turnstile = fakeTurnstile();
  (window as unknown as { turnstile?: TurnstileApi }).turnstile = turnstile.api;
  signIn.mockClear();
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  delete (window as unknown as { turnstile?: TurnstileApi }).turnstile;
  document.body.replaceChildren();
});

function mount(captchaSiteKey?: string): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  dispose = render(
    () => (
      <AuthGate
        user={() => null}
        authLoading={() => false}
        signInWithEmail={signIn}
        signOut={() => {}}
        captchaSiteKey={captchaSiteKey}
      />
    ),
    root,
  );
  return root;
}

function submit(root: HTMLElement, email: string): void {
  const input = root.querySelector<HTMLInputElement>('input[type="email"]')!;
  input.value = email;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  root
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

describe('AuthGate with a CAPTCHA', () => {
  it('shows no check and sends no token without a site key', async () => {
    const root = mount();
    await flush();
    expect(root.querySelector('[data-testid="captcha"]')).toBeNull();
    expect(turnstile.api.render).not.toHaveBeenCalled();
    submit(root, 'a@lab.edu');
    await flush();
    expect(signIn).toHaveBeenCalledWith('a@lab.edu', undefined);
  });

  it('keeps the button off until the check passes, then sends the token once', async () => {
    const root = mount('site-key');
    await flush();
    const button = root.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(turnstile.api.render.mock.calls[0][1].sitekey).toBe('site-key');
    expect(button.disabled).toBe(true);
    submit(root, 'a@lab.edu');
    await flush();
    expect(signIn).not.toHaveBeenCalled();

    turnstile.opts().callback('token-1');
    expect(button.disabled).toBe(false);
    turnstile.opts()['expired-callback']();
    expect(button.disabled).toBe(true);
    turnstile.opts().callback('token-2');
    signIn.mockResolvedValueOnce({ error: 'captcha verification process failed' });
    submit(root, 'a@lab.edu');
    await flush();
    expect(signIn).toHaveBeenCalledWith('a@lab.edu', 'token-2');
    // The token is spent: the widget runs again and the button waits for it.
    expect(turnstile.api.reset).toHaveBeenCalledWith('w1');
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    expect(root.textContent).toContain('captcha verification process failed');
  });

  it('says so when the check cannot run, and removes the widget with the form', async () => {
    const root = mount('site-key');
    await flush();
    turnstile.opts()['error-callback']();
    expect(root.querySelector('[data-testid="captcha-error"]')!.textContent).toContain(
      'challenges.cloudflare.com',
    );
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    dispose!();
    dispose = undefined;
    expect(turnstile.api.remove).toHaveBeenCalledWith('w1');
  });
});
