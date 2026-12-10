// Sign-in menu of the landing page (scripts/lib/landing.mjs).
//
// This module is the entry of the landing page's own bundle
// (scripts/lib/landing-auth-bundle.mjs): it is not in the package barrel, and
// it imports nothing from the rest of the package, so the bundle holds only
// this file and, in a chunk fetched on first use, the Supabase SDK from the
// lockfile. The landing page is served from the origin of every app, so no
// part of it may be loaded from another origin
// (scripts/check-landing-scripts.mjs).
//
// The page has no build-time env: it passes the community project's URL and
// anon key to `mountLandingAuth`. The client is created with the SDK's
// defaults, so it shares the stored session (`sb-<project ref>-auth-token`)
// with the apps' community client (supabase.ts).

import type { SupabaseClient } from '@supabase/supabase-js';

/** The community Supabase project the landing page signs in to. */
export interface LandingAuthConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

/**
 * True when `hash` is the fragment of a sign-in link's return: it contains
 * `access_token=` or `token_hash=` anywhere. A contract of its own, not
 * `isAuthReturnFragment` of auth.ts (the apps'), which matches whole parameter
 * names, counts `refresh_token=` and `error=` too, and not `token_hash=`.
 */
function isSignInReturn(hash: string): boolean {
  return hash.includes('access_token=') || hash.includes('token_hash=');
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

/** Replace the page's `<main>` with the confirmation a sign-in link lands on. */
function showSignedIn(): void {
  const page = document.querySelector('main');
  if (!page) return;
  page.textContent = '';
  const wrap = document.createElement('div');
  wrap.className = 'auth-cb';
  const card = document.createElement('div');
  card.className = 'auth-cb__card';
  const icon = document.createElement('div');
  icon.className = 'auth-cb__icon';
  icon.textContent = '✓';
  const heading = document.createElement('h2');
  heading.className = 'auth-cb__heading';
  heading.textContent = "You're signed in";
  const text = document.createElement('p');
  text.className = 'auth-cb__text';
  text.textContent =
    'You can close this tab and return to the CaLab tab where you requested sign-in.';
  card.append(icon, heading, text);
  wrap.appendChild(card);
  page.appendChild(wrap);
}

/**
 * Run the landing page's sign-in menu in `container` (the page's `#auth-menu`).
 *
 * On the return of a sign-in link the page's `<main>` becomes a confirmation
 * and a client is created, which stores the link's session; the menu stays
 * empty. Otherwise the menu shows Sign In, or the signed-in address's initial
 * with Sign Out. The Supabase SDK is fetched only on a sign-in return or when
 * the visitor sends a link or signs out. Throws if `container` is null.
 */
export function mountLandingAuth(container: HTMLElement | null, config: LandingAuthConfig): void {
  if (!container) throw new Error('Missing #auth-menu');
  const menu = container;
  const storageKey = sessionStorageKey(config.supabaseUrl);
  let dropdownOpen = false;
  let cached: SupabaseClient | null = null;

  // Caches the client, not the import: a failed fetch of the SDK is retried on the next use.
  async function getClient(): Promise<SupabaseClient> {
    if (cached) return cached;
    const { createClient } = await import('@supabase/supabase-js');
    cached = createClient(config.supabaseUrl, config.supabaseAnonKey);
    return cached;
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
    btn.onclick = async () => {
      const addr = input.value.trim();
      if (!addr) return;
      btn.textContent = 'Sending...';
      btn.disabled = true;
      const client = await getClient();
      const { error } = await client.auth.signInWithOtp({
        email: addr,
        options: { emailRedirectTo: window.location.origin + window.location.pathname },
      });
      if (error) {
        dd.querySelector('.auth-landing__error')?.remove();
        const p = document.createElement('p');
        p.className = 'auth-landing__error';
        p.textContent = error.message;
        dd.appendChild(p);
        btn.textContent = 'Send Sign-In Link';
        btn.disabled = false;
      } else {
        dd.textContent = '';
        const sent = document.createElement('p');
        sent.className = 'auth-landing__sent';
        sent.textContent = 'Check your email for a sign-in link.';
        dd.appendChild(sent);
      }
    };
    form.append(input, btn);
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

  function closeDropdown(): void {
    dropdownOpen = false;
    menu.querySelector('.auth-landing__dropdown')?.remove();
    document.removeEventListener('pointerdown', outsideClick);
    document.removeEventListener('keydown', escClose);
  }

  if (isSignInReturn(window.location.hash)) {
    showSignedIn();
    void getClient();
  } else {
    render();
  }
}
