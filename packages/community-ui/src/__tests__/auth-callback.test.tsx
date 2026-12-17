import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import type { PendingSignIn, SignInLink } from '@calab/community';
import { AuthCallback } from '../AuthCallback.tsx';

type Account = { email?: string } | null;

/** A sign-in link whose state the test sets, with spies for the two answers. */
function fakeLink(pendingAtStart: PendingSignIn | null = null) {
  const [pending, setPending] = createSignal(pendingAtStart);
  const [confirmed, setConfirmed] = createSignal(false);
  const [cancelled, setCancelled] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const link: SignInLink = {
    pending,
    confirmed,
    cancelled,
    error,
    confirm: vi.fn(async () => {}),
    cancel: vi.fn(),
  };
  return { link, setPending, setConfirmed, setCancelled, setError };
}

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function mount(link: SignInLink | undefined, account: Account = null, loading = false) {
  const [user, setUser] = createSignal<Account>(account);
  const root = document.createElement('div');
  document.body.appendChild(root);
  dispose = render(() => <AuthCallback user={user} loading={() => loading} link={link} />, root);
  return { root, setUser };
}

function button(root: HTMLElement, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no ${label} button`);
  return found;
}

const prompt = (root: HTMLElement) => root.querySelector('[data-testid="signin-link-prompt"]');

describe('AuthCallback', () => {
  it('names the account of a link this browser did not ask for, and waits', () => {
    const { link } = fakeLink({ email: 'mallory@evil.example', replaces: null });
    const { root } = mount(link);

    expect(root.querySelector('[data-testid="signin-link-email"]')?.textContent).toBe(
      'mallory@evil.example',
    );
    expect(prompt(root)?.textContent).toContain('This link signs you in as');
    expect(prompt(root)?.textContent).not.toContain('replaces');
    expect(root.textContent).not.toContain("You're signed in");
    expect(link.confirm).not.toHaveBeenCalled();
    expect(link.cancel).not.toHaveBeenCalled();
  });

  it('says which sign-in Continue replaces', () => {
    const { link } = fakeLink({
      email: 'mallory@evil.example',
      replaces: { email: 'alice@lab.edu' },
    });
    const { root } = mount(link, { email: 'alice@lab.edu' });
    expect(prompt(root)?.textContent).toContain(
      'You are signed in here as alice@lab.edu. Continuing replaces that sign-in.',
    );
  });

  it('signs in on Continue only, once', () => {
    const { link } = fakeLink({ email: 'alice@lab.edu', replaces: null });
    const { root } = mount(link);

    button(root, 'Continue').click();
    button(root, 'Continue').click();
    button(root, 'Cancel').click();
    expect(link.confirm).toHaveBeenCalledTimes(1);
    expect(link.cancel).not.toHaveBeenCalled();
    expect(button(root, 'Continue').disabled).toBe(true);
  });

  it('drops the link on Cancel', () => {
    const { link } = fakeLink({ email: 'mallory@evil.example', replaces: null });
    const { root } = mount(link);

    button(root, 'Cancel').click();
    button(root, 'Continue').click();
    expect(link.cancel).toHaveBeenCalledTimes(1);
    expect(link.confirm).not.toHaveBeenCalled();
  });

  it('renders the account as text, never as markup', () => {
    const { link } = fakeLink({
      email: '<img src=x onerror=alert(1)>@evil.example',
      replaces: { email: '<b>alice</b>@lab.edu' },
    });
    const { root } = mount(link);
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('b')).toBeNull();
    expect(root.querySelector('[data-testid="signin-link-email"]')?.textContent).toBe(
      '<img src=x onerror=alert(1)>@evil.example',
    );
  });

  it('reports a cancelled link, and the sign-in that stays', () => {
    const state = fakeLink({ email: 'mallory@evil.example', replaces: { email: 'alice@lab.edu' } });
    const { root } = mount(state.link, { email: 'alice@lab.edu' });
    state.setPending(null);
    state.setCancelled(true);

    expect(prompt(root)).toBeNull();
    expect(root.textContent).toContain('Sign-in cancelled');
    expect(root.textContent).toContain('You are still signed in as alice@lab.edu.');
    expect(root.textContent).not.toContain("You're signed in");
  });

  it('reports the sign-in after Continue, with a way into the app', () => {
    const state = fakeLink({ email: 'alice@lab.edu', replaces: null });
    const { root, setUser } = mount(state.link);
    setUser({ email: 'alice@lab.edu' });
    state.setConfirmed(true);
    state.setPending(null);

    expect(root.textContent).toContain("You're signed in");
    expect(root.textContent).toContain('alice@lab.edu');
    expect(button(root, 'Open the app')).toBeTruthy();
  });

  it('reports a link this browser asked for as signed in, without a prompt', () => {
    const { root } = mount(fakeLink().link, { email: 'alice@lab.edu' });
    expect(prompt(root)).toBeNull();
    expect(root.textContent).toContain("You're signed in");
    expect(root.textContent).toContain('return to the CaLab tab');
  });

  it('reports a failed link with its reason', () => {
    const state = fakeLink();
    state.setError('Email link is invalid or has expired');
    const { root } = mount(state.link);
    expect(root.textContent).toContain('Sign-in failed');
    expect(root.textContent).toContain('Reason: Email link is invalid or has expired');
  });

  it('shows nothing of the link while the sign-in state loads', () => {
    const { link } = fakeLink({ email: 'mallory@evil.example', replaces: null });
    const { root } = mount(link, null, true);
    expect(prompt(root)).toBeNull();
    expect(root.textContent).toContain('Verifying your sign-in...');
  });
});
