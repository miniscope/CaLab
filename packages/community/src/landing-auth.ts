// Sign-in menu of the landing page (scripts/lib/landing.mjs).
//
// This module is the entry of the landing page's own bundle
// (scripts/lib/landing-auth-bundle.mjs): it is not in the package barrel, and
// of the rest of the package it imports only signin-link.ts and turnstile.ts,
// so the bundle holds these three files and, in a chunk fetched on first use,
// the Supabase SDK from the lockfile. The landing page is served from the
// origin of every app, so no part of it may be loaded from another origin
// (scripts/check-landing-scripts.mjs). The one exception is Cloudflare's
// Turnstile script, which a project with CAPTCHA protection cannot sign in
// without: turnstile.ts loads it when a visitor opens the sign-in form of a
// page that was given a site key, and at no other time.
//
// The page has no build-time env: it passes the community project's URL and
// anon key to `mountLandingAuth`. The client uses the SDK's own storage key,
// so it shares the stored session (`sb-<project ref>-auth-token`) with the
// apps' community client (supabase.ts). Like that client it never takes a
// session from the URL: a sign-in link goes through signin-link.ts, with the
// nonce the apps use.

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  COMMUNITY_NONCE_KEY,
  SIGNIN_PARAM,
  createSignInLink,
  fetchTokenAccount,
  isAuthCallback,
  landingSignInReturn,
  signInReturnUrl,
} from './signin-link.ts';
import type { PendingSignIn } from './signin-link.ts';
import { TURNSTILE_BLOCKED_MESSAGE, showTurnstile } from './turnstile.ts';
import type { TurnstileCheck } from './turnstile.ts';

/** The community Supabase project the landing page signs in to. */
export interface LandingAuthConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  /** Turnstile site key of the project's sign-in (absent: no CAPTCHA). */
  captchaSiteKey?: string;
}

/** localStorage key of the SDK's session for the project at `supabaseUrl`. */
function sessionStorageKey(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
}

/** Email of the stored session, or null when there is none or it cannot be read. */
function storedEmail(storageKey: string): string | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const data = JSON.parse(raw) as { user?: { email?: string } } | null;
    return data?.user?.email ? data.user.email : null;
  } catch {
    return null;
  }
}

/** A `tag` element with `className` and `text`, which is set as text, never parsed. */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

/** A button of the sign-in link's card that reloads the page, which by then has no link in its address. */
function openCaLabButton(): HTMLElement {
  const actions = el('div', 'auth-cb__actions');
  const open = el('button', 'auth-cb__button auth-cb__button--primary', 'Open CaLab');
  open.type = 'button';
  open.onclick = () => window.location.reload();
  actions.appendChild(open);
  return actions;
}

/** Replace the page's `<main>` with a card holding `children`: what a sign-in link lands on. */
function showCard(...children: HTMLElement[]): void {
  const page = document.querySelector('main');
  if (!page) return;
  const wrap = el('div', 'auth-cb');
  const card = el('div', 'auth-cb__card');
  card.append(...children);
  wrap.appendChild(card);
  page.replaceChildren(wrap);
}

function showVerifying(): void {
  showCard(el('p', 'auth-cb__text', 'Verifying your sign-in...'));
}

/** `byAnswer` is true when the visitor chose Continue in this tab, false when the link signed in by itself. */
function showSignedIn(byAnswer: boolean): void {
  const icon = el('div', 'auth-cb__icon', '✓');
  const heading = el('h2', 'auth-cb__heading', "You're signed in");
  if (byAnswer) {
    showCard(
      icon,
      heading,
      el('p', 'auth-cb__text', 'This browser is signed in.'),
      openCaLabButton(),
    );
    return;
  }
  showCard(
    icon,
    heading,
    el(
      'p',
      'auth-cb__text',
      'You can close this tab and return to the CaLab tab where you requested sign-in.',
    ),
  );
}

function showFailed(reason: string | null): void {
  const children = [
    el('h2', 'auth-cb__heading auth-cb__heading--error', 'Sign-in failed'),
    el(
      'p',
      'auth-cb__text',
      'The link may have expired. Please return to CaLab and request a new sign-in link.',
    ),
  ];
  if (reason) children.push(el('p', 'auth-cb__text', `Reason: ${reason}`));
  showCard(...children);
}

function showCancelled(): void {
  const text = el('p', 'auth-cb__text', 'The link was not used. You can close this tab.');
  text.dataset.testid = 'signin-link-cancelled';
  showCard(el('h2', 'auth-cb__heading', 'Sign-in cancelled'), text, openCaLabButton());
}

/**
 * Ask before a sign-in link this browser did not request signs in. Exactly one
 * of `onContinue` and `onCancel` runs, once: the first press disables both buttons.
 */
function showPrompt(pending: PendingSignIn, onContinue: () => void, onCancel: () => void): void {
  const email = el('p', 'auth-cb__email', pending.email ?? 'an account without an email address');
  email.dataset.testid = 'signin-link-email';
  const children = [
    el('h2', 'auth-cb__heading', 'Sign in with this link?'),
    el('p', 'auth-cb__text', 'This link signs you in as'),
    email,
  ];
  if (pending.replaces) {
    children.push(
      el(
        'p',
        'auth-cb__text auth-cb__text--warning',
        `You are signed in here as ${pending.replaces.email ?? 'another account'}. Continuing replaces that sign-in.`,
      ),
    );
  }
  children.push(
    el(
      'p',
      'auth-cb__text',
      'The link was not requested from this browser. Continue only if you asked for it yourself: what you share while signed in goes to this account.',
    ),
  );
  const actions = el('div', 'auth-cb__actions');
  const cancel = el('button', 'auth-cb__button', 'Cancel');
  const proceed = el('button', 'auth-cb__button auth-cb__button--primary', 'Continue');
  const answer = (act: () => void) => () => {
    cancel.disabled = true;
    proceed.disabled = true;
    act();
  };
  cancel.type = 'button';
  cancel.onclick = answer(onCancel);
  proceed.type = 'button';
  proceed.onclick = answer(onContinue);
  actions.append(cancel, proceed);
  children.push(actions);
  showCard(...children);
  document.querySelector<HTMLElement>('main .auth-cb__card')!.dataset.testid = 'signin-link-prompt';
}

/**
 * Run the landing page's sign-in menu in `container` (the page's `#auth-menu`).
 *
 * On the return of a sign-in link the page's `<main>` becomes the link's card
 * and the menu stays empty. A link with the nonce this browser stored signs in
 * at once; any other link shows the account's email and signs in only on
 * Continue (signin-link.ts). Otherwise the menu shows Sign In, or the signed-in
 * address's initial with Sign Out. The Supabase SDK is fetched only on a
 * sign-in return or when the visitor sends a link or signs out. With
 * `config.captchaSiteKey` the sign-in form shows a Turnstile check while it is
 * open and sends its token with the email; the button waits for the check.
 * Throws if `container` is null.
 */
export function mountLandingAuth(container: HTMLElement | null, config: LandingAuthConfig): void {
  if (!container) throw new Error('Missing #auth-menu');
  const menu = container;
  const storageKey = sessionStorageKey(config.supabaseUrl);
  const link = createSignInLink(COMMUNITY_NONCE_KEY);
  let dropdownOpen = false;
  let cached: SupabaseClient | null = null;
  /** The check of the open sign-in form (null: no form open, or no CAPTCHA). */
  let captcha: TurnstileCheck | null = null;

  // Caches the client, not the import: a failed fetch of the SDK is retried on the next use.
  async function getClient(): Promise<SupabaseClient> {
    if (cached) return cached;
    const { createClient } = await import('@supabase/supabase-js');
    cached = createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { detectSessionInUrl: false },
    });
    return cached;
  }

  /** Show how the sign-in link stands: failed, waiting for an answer, or signed in. */
  function showLink(byAnswer: boolean): void {
    const error = link.error();
    const pending = link.pending();
    if (error) showFailed(error);
    else if (pending) showPrompt(pending, () => void confirmLink(), cancelLink);
    else showSignedIn(byAnswer);
  }

  async function confirmLink(): Promise<void> {
    await link.confirm();
    showLink(true);
  }

  function cancelLink(): void {
    link.cancel();
    showCancelled();
  }

  /** Handle the sign-in link the page was opened with. */
  async function openLink(): Promise<void> {
    showVerifying();
    try {
      const client = await getClient();
      await link.consume(client, landingSignInReturn(SIGNIN_PARAM), (token) =>
        fetchTokenAccount(config.supabaseUrl, config.supabaseAnonKey, token),
      );
    } catch (e) {
      showFailed(e instanceof Error ? e.message : String(e));
      return;
    }
    showLink(false);
  }

  function render(): void {
    const email = storedEmail(storageKey);
    dropdownOpen = false;
    menu.textContent = '';
    const btn = document.createElement('button');
    if (email) {
      btn.className = 'auth-landing__avatar';
      btn.setAttribute('aria-haspopup', 'true');
      btn.textContent = email.charAt(0).toUpperCase();
      btn.onclick = () => toggleAccount(email);
    } else {
      btn.className = 'auth-landing__trigger';
      btn.textContent = 'Sign In';
      btn.onclick = () => toggleSignIn();
    }
    menu.appendChild(btn);
  }

  function openDropdown(): HTMLDivElement {
    dropdownOpen = true;
    const dd = document.createElement('div');
    dd.className = 'auth-landing__dropdown';
    return dd;
  }

  function closeOnOutsideOrEscape(): void {
    requestAnimationFrame(() => {
      document.addEventListener('pointerdown', outsideClick);
      document.addEventListener('keydown', escClose);
    });
  }

  function toggleAccount(email: string): void {
    if (dropdownOpen) {
      closeDropdown();
      return;
    }
    const dd = openDropdown();
    const emailEl = document.createElement('div');
    emailEl.className = 'auth-landing__email';
    emailEl.textContent = email;
    const signOutBtn = document.createElement('button');
    signOutBtn.className = 'auth-landing__signout';
    signOutBtn.textContent = 'Sign Out';
    signOutBtn.onclick = async () => {
      const client = await getClient();
      await client.auth.signOut({ scope: 'local' });
      render();
    };
    dd.append(emailEl, signOutBtn);
    menu.appendChild(dd);
    closeOnOutsideOrEscape();
  }

  function toggleSignIn(): void {
    if (dropdownOpen) {
      closeDropdown();
      return;
    }
    const dd = openDropdown();
    const form = document.createElement('div');
    form.className = 'auth-landing__form';
    const input = document.createElement('input');
    input.type = 'email';
    input.placeholder = 'you@lab.edu';
    const btn = document.createElement('button');
    btn.textContent = 'Send Sign-In Link';
    const siteKey = config.captchaSiteKey;
    let captchaToken: string | null = null;
    let sending = false;
    const waitingForCaptcha = () => !!siteKey && captchaToken === null;
    const updateButton = () => {
      btn.disabled = sending || waitingForCaptcha();
    };
    /** Show `text` as the form's one error line, or clear the line with null. */
    const showError = (text: string | null, testid?: string) => {
      dd.querySelector('.auth-landing__error')?.remove();
      if (text === null) return;
      const p = el('p', 'auth-landing__error', text);
      if (testid) p.dataset.testid = testid;
      dd.appendChild(p);
    };
    btn.onclick = async () => {
      const addr = input.value.trim();
      if (!addr || waitingForCaptcha()) return;
      const token = captchaToken;
      btn.textContent = 'Sending...';
      sending = true;
      updateButton();
      const client = await getClient();
      const { error } = await client.auth.signInWithOtp({
        email: addr,
        options: {
          emailRedirectTo: signInReturnUrl(
            window.location.origin + window.location.pathname,
            SIGNIN_PARAM,
            link.issueNonce(),
          ),
          ...(token ? { captchaToken: token } : {}),
        },
      });
      sending = false;
      if (error) {
        showError(error.message);
        btn.textContent = 'Send Sign-In Link';
        // A token is spent by one attempt: the check runs again and the button waits for it.
        captcha?.reset();
        updateButton();
      } else {
        removeCaptcha();
        dd.textContent = '';
        const sent = document.createElement('p');
        sent.className = 'auth-landing__sent';
        sent.textContent = 'Check your email for a sign-in link.';
        dd.appendChild(sent);
      }
    };
    form.append(input, btn);
    if (siteKey) {
      const host = el('div', 'auth-landing__captcha');
      host.dataset.testid = 'captcha';
      form.appendChild(host);
      captcha = showTurnstile(
        host,
        siteKey,
        (token) => {
          captchaToken = token;
          if (token) showError(null);
          updateButton();
        },
        () => {
          captchaToken = null;
          showError(TURNSTILE_BLOCKED_MESSAGE, 'captcha-error');
          updateButton();
        },
      );
    }
    updateButton();
    dd.appendChild(form);
    menu.appendChild(dd);
    input.focus();
    closeOnOutsideOrEscape();
  }

  function outsideClick(e: Event): void {
    if (!(e.target instanceof Node) || !menu.contains(e.target)) closeDropdown();
  }

  function escClose(e: KeyboardEvent): void {
    if (e.key === 'Escape') closeDropdown();
  }

  function removeCaptcha(): void {
    captcha?.remove();
    captcha = null;
  }

  function closeDropdown(): void {
    dropdownOpen = false;
    removeCaptcha();
    menu.querySelector('.auth-landing__dropdown')?.remove();
    document.removeEventListener('pointerdown', outsideClick);
    document.removeEventListener('keydown', escClose);
  }

  if (isAuthCallback()) {
    void openLink();
  } else {
    render();
  }
}
