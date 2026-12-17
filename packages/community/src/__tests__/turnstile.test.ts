// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeTurnstile, installTurnstile, removeTurnstile } from './fake-turnstile.ts';
import type { FakeTurnstile } from './fake-turnstile.ts';
import type { TurnstileOptions } from '../turnstile.ts';

type Mod = typeof import('../turnstile.ts');

let turnstile: FakeTurnstile;

/** The module as a page whose Turnstile script has loaded already. */
async function load(): Promise<Mod> {
  vi.resetModules();
  installTurnstile(turnstile);
  return import('../turnstile.ts');
}

/** A turn of the event loop: long enough for a loaded script's `render`. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A background check taken as far as `render`, which is where a real one waits for Cloudflare. */
async function started(m: Mod, timeoutMs?: number): Promise<{ token: Promise<string | null> }> {
  const token = m.backgroundTurnstileToken('site-key', timeoutMs);
  await vi.waitFor(() => expect(turnstile.api.render).toHaveBeenCalledTimes(1));
  return { token };
}

beforeEach(() => {
  turnstile = fakeTurnstile();
});
afterEach(() => {
  removeTurnstile();
  document.head.replaceChildren();
  document.body.replaceChildren();
});

describe('showTurnstile', () => {
  /** A check shown in a form, with spies for what it reports. */
  async function shown(m: Mod) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onToken = vi.fn((_token: string | null) => {});
    const onError = vi.fn(() => {});
    const check = m.showTurnstile(host, 'site-key', onToken, onError);
    await settle();
    return { host, onToken, onError, check };
  }

  it('renders the widget in the form and reports its token, and its end', async () => {
    const { host, onToken, onError } = await shown(await load());
    expect(turnstile.api.render).toHaveBeenCalledExactlyOnceWith(
      host,
      expect.objectContaining({ sitekey: 'site-key' }),
    );
    expect(turnstile.opts().appearance).toBeUndefined();

    turnstile.opts().callback('token-1');
    expect(onToken).toHaveBeenLastCalledWith('token-1');
    turnstile.opts()['expired-callback']();
    expect(onToken).toHaveBeenLastCalledWith(null);
    expect(onError).not.toHaveBeenCalled();
    turnstile.opts()['error-callback']();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('discards the token and runs again on reset', async () => {
    const { onToken, check } = await shown(await load());
    turnstile.opts().callback('token-1');
    check.reset();
    expect(onToken).toHaveBeenLastCalledWith(null);
    expect(turnstile.api.reset).toHaveBeenCalledExactlyOnceWith('w1');
  });

  it('removes the widget once, and reports nothing afterwards', async () => {
    const { onToken, check } = await shown(await load());
    check.remove();
    check.remove();
    expect(turnstile.api.remove).toHaveBeenCalledExactlyOnceWith('w1');
    check.reset();
    expect(onToken).not.toHaveBeenCalled();
    expect(turnstile.api.reset).not.toHaveBeenCalled();
  });

  it('renders nothing for a form that was closed before the script loaded', async () => {
    const m = await load();
    const check = m.showTurnstile(document.createElement('div'), 'site-key', vi.fn(), vi.fn());
    check.remove();
    await settle();
    expect(turnstile.api.render).not.toHaveBeenCalled();
  });

  it('reports a script that cannot load', async () => {
    vi.resetModules();
    const m = await import('../turnstile.ts');
    const onError = vi.fn(() => {});
    m.showTurnstile(document.createElement('div'), 'site-key', vi.fn(), onError);
    document.head.querySelector('script')!.onerror!(new Event('error'));
    await settle();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe('backgroundTurnstileToken', () => {
  it('gives the token of a check that shows only if the visitor must act', async () => {
    const { token } = await started(await load());
    const host = turnstile.host();
    expect(turnstile.opts()).toMatchObject({ sitekey: 'site-key', appearance: 'interaction-only' });
    expect(host.isConnected).toBe(true);
    expect(host.getAttribute('aria-hidden')).toBe('true');

    turnstile.opts().callback('token-1');
    expect(await token).toBe('token-1');
    expect(turnstile.api.remove).toHaveBeenCalledExactlyOnceWith('w1');
    expect(host.isConnected).toBe(false);
  });

  it.each(['error-callback', 'expired-callback', 'before-interactive-callback'] as const)(
    'gives null and removes the widget on %s',
    async (callback) => {
      const { token } = await started(await load());
      turnstile.opts()[callback]!();
      expect(await token).toBeNull();
      expect(turnstile.api.remove).toHaveBeenCalledExactlyOnceWith('w1');
      expect(document.body.childElementCount).toBe(0);
    },
  );

  it('removes a widget whose check passed inside render', async () => {
    turnstile.api.render.mockImplementationOnce((_el: HTMLElement, o: TurnstileOptions) => {
      o.callback('token-now');
      return 'w9';
    });
    const m = await load();
    expect(await m.backgroundTurnstileToken('site-key')).toBe('token-now');
    expect(turnstile.api.remove).toHaveBeenCalledExactlyOnceWith('w9');
    expect(document.body.childElementCount).toBe(0);
  });

  it('gives null when the check takes longer than the timeout', async () => {
    const { token } = await started(await load(), 30);
    expect(await token).toBeNull();
    expect(turnstile.api.remove).toHaveBeenCalledExactlyOnceWith('w1');
    // A late answer changes nothing.
    turnstile.opts().callback('late');
    expect(turnstile.api.remove).toHaveBeenCalledTimes(1);
  });

  it('gives null when the script cannot load, and tries again on the next call', async () => {
    vi.resetModules();
    const m = await import('../turnstile.ts');
    const first = m.backgroundTurnstileToken('site-key');
    const script = document.head.querySelector('script')!;
    expect(script.src).toBe(
      'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    );
    script.onerror!(new Event('error'));
    expect(await first).toBeNull();
    expect(document.head.querySelector('script')).toBeNull();

    void m.backgroundTurnstileToken('site-key', 10);
    expect(document.head.querySelectorAll('script')).toHaveLength(1);
  });
});
