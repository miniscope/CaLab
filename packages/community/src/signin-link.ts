// The return of a sign-in link (magic link) to the page.
//
// A link opens `<page>?<param>=<nonce>#access_token=...&refresh_token=...`.
// Anyone can build such an address from the tokens of an account of their own,
// so tokens alone never sign this browser in. The nonce ties a link to the
// request that asked for it: it is stored in this browser when the link is
// requested and travels in the link's return address. A link whose nonce
// matches signs in directly. Any other link (opened in another browser than
// the one that asked for it, or sent by someone else) waits until the user has
// seen the account's email and chosen Continue.
//
// The link's fragment and nonce leave the address bar when this module loads;
// the page reads what they held from here.

import { createSignal } from 'solid-js';
import type { Accessor } from 'solid-js';

/** Query parameter with the nonce of a community sign-in link. */
export const SIGNIN_PARAM = 'signin';

/** Query parameter with the nonce of a sign-in link of the separate donation project. */
export const DONATION_AUTH_PARAM = 'donation_auth';

/**
 * localStorage key of the nonce of the community project's sign-in links. The
 * apps' client (supabase.ts) and the landing page (landing-auth.ts) are one
 * origin and one project, so they share it: the newest link requested from
 * either is the one that signs in without asking.
 */
export const COMMUNITY_NONCE_KEY = 'calab-signin-nonce';

/** Both tokens of a sign-in link. */
export interface SignInTokens {
  access_token: string;
  refresh_token: string;
}

/** An account as the auth server names it. */
export interface LinkAccount {
  id: string;
  /** Null for an account without an email. */
  email: string | null;
}

/** What a sign-in link left in the address a page was opened with. */
export interface SignInReturn {
  /** Null when the link carried no tokens (a failed link, or none at all). */
  tokens: SignInTokens | null;
  /** The nonce in the return address (null: none). */
  nonce: string | null;
  /** The auth server's reason for a failed link (null: none given). */
  error: string | null;
}

/** A sign-in link this browser did not ask for, waiting for the user's answer. */
export interface PendingSignIn {
  /** Email of the account the link signs in to, as the auth server reports it. */
  email: string | null;
  /** The different account signed in here, which Continue replaces (null: none). */
  replaces: { email: string | null } | null;
}

/** State of the sign-in link a page was opened with, and the answers to its prompt. */
export interface SignInLink {
  /** The link waiting for the user's answer (null: none). */
  pending: Accessor<PendingSignIn | null>;
  /** True once the user chose Continue and the link signed in. */
  confirmed: Accessor<boolean>;
  /** True once the user chose Cancel. */
  cancelled: Accessor<boolean>;
  /** Why the link did not sign in (null: it did, it still waits, or none was opened). */
  error: Accessor<string | null>;
  /** Sign in with the pending link. No-op without one. */
  confirm: () => Promise<void>;
  /** Drop the pending link without signing in. No-op without one. */
  cancel: () => void;
}

/** The part of a Supabase client a sign-in link's return uses. */
export interface SignInClient {
  auth: {
    getSession(): Promise<{
      data: { session: { user: { id: string; email?: string; is_anonymous?: boolean } } | null };
    }>;
    setSession(
      tokens: SignInTokens,
    ): Promise<{ data: { user: { id: string } | null }; error: { message: string } | null }>;
    signOut(options: { scope: 'local' }): Promise<unknown>;
  };
}

/** A client's sign-in link: the nonce of its requests and the handling of its return. */
export interface SignInLinkHandler extends SignInLink {
  /**
   * A fresh random nonce for a link request, kept in this browser until a
   * link returns it. A later request replaces it: only the newest link of a
   * browser signs in without asking.
   */
  issueNonce: () => string;
  /**
   * Handle the link a page was opened with. A nonce equal to the stored one
   * signs in at once and is spent. Otherwise the session is left as it is:
   * `accountOf` asks the auth server whose tokens these are, and the link
   * becomes `pending` unless that account is the one already signed in.
   * Resolves once the link has signed in, failed or become pending; never
   * rejects.
   */
  consume: (
    client: SignInClient,
    link: SignInReturn,
    accountOf: (accessToken: string) => Promise<LinkAccount | null>,
  ) => Promise<void>;
}

/**
 * True when a URL fragment carries a sign-in link's result
 * (`#access_token=...`, or `#error=...` for a failed link).
 */
export function isAuthReturnFragment(hash: string): boolean {
  return /(^#|&)(access_token|refresh_token|error)=/.test(hash);
}

/** Tokens from a sign-in link's URL fragment (`#access_token=...&refresh_token=...`). */
export function tokensFromHash(hash: string): SignInTokens | null {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const access = p.get('access_token');
  const refresh = p.get('refresh_token');
  return access && refresh ? { access_token: access, refresh_token: refresh } : null;
}

/** Why a sign-in link did not sign in: Supabase's own message from the link, if any. */
export function linkError(href: string): string | null {
  const u = new URL(href);
  const fromHash = new URLSearchParams(u.hash.replace(/^#/, ''));
  const msg =
    fromHash.get('error_description') ??
    u.searchParams.get('error_description') ??
    fromHash.get('error') ??
    u.searchParams.get('error');
  if (msg) return msg.replace(/\+/g, ' ');
  if (u.searchParams.has('code'))
    return 'the link uses the PKCE code flow, which this page does not handle';
  return null;
}

/** What the sign-in link of `href` carried; `param` names the query parameter of its nonce. */
export function readSignInReturn(href: string, param: string): SignInReturn {
  const u = new URL(href);
  return {
    tokens: tokensFromHash(u.hash),
    nonce: u.searchParams.get(param),
    error: linkError(href),
  };
}

/** `href` without the nonce of a sign-in link, and without the fragment if it holds sign-in data. */
export function urlWithoutSignInReturn(href: string): string {
  const u = new URL(href);
  u.searchParams.delete(SIGNIN_PARAM);
  u.searchParams.delete(DONATION_AUTH_PARAM);
  if (isAuthReturnFragment(u.hash)) u.hash = '';
  return u.toString();
}

/** `href` as the return address of a sign-in link: no fragment, `nonce` in `param`. */
export function signInReturnUrl(href: string, param: string, nonce: string): string {
  const u = new URL(href);
  u.hash = '';
  u.searchParams.set(param, nonce);
  return u.toString();
}

// --- The address the page was opened with ---

function carriesSignInReturn(href: string): boolean {
  const u = new URL(href);
  return (
    isAuthReturnFragment(u.hash) ||
    u.searchParams.has(SIGNIN_PARAM) ||
    u.searchParams.has(DONATION_AUTH_PARAM)
  );
}

/**
 * The address the page was opened with, read when this module loads. A sign-in
 * link's tokens stay here, in memory, and leave the address bar (and with it
 * the history entry, bookmarks and copied addresses) in the same step.
 */
const landingHref = typeof window === 'undefined' ? '' : window.location.href;
if (landingHref && carriesSignInReturn(landingHref)) {
  window.history.replaceState(window.history.state, '', urlWithoutSignInReturn(landingHref));
}

/** What the page's opening address carried for the link whose nonce is in `param`. */
export function landingSignInReturn(param: string): SignInReturn {
  if (!landingHref) return { tokens: null, nonce: null, error: null };
  return readSignInReturn(landingHref, param);
}

/** True when the page's opening address has the query parameter `param`. */
export function landingHasParam(param: string): boolean {
  return !!landingHref && new URL(landingHref).searchParams.has(param);
}

/** True when the fragment of the page's opening address carries a sign-in link's result. */
export function landingHasAuthReturn(): boolean {
  return !!landingHref && isAuthReturnFragment(new URL(landingHref).hash);
}

/** True when the page was opened by a sign-in link (its fragment held tokens). */
export function isAuthCallback(): boolean {
  if (!landingHref) return false;
  const hash = new URL(landingHref).hash;
  return hash.includes('access_token=') || hash.includes('token_hash=');
}

/**
 * The account an access token belongs to, asked from the auth server of the
 * project at `projectUrl` (null: the server refused the token). A plain
 * request, because the client's own `getUser(token)` signs the browser out
 * when the server reports the token's session as ended.
 */
export async function fetchTokenAccount(
  projectUrl: string,
  anonKey: string,
  accessToken: string,
): Promise<LinkAccount | null> {
  const res = await fetch(`${projectUrl.replace(/\/+$/, '')}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { id?: unknown; email?: unknown } | null;
  if (typeof body?.id !== 'string') return null;
  return { id: body.id, email: typeof body.email === 'string' && body.email ? body.email : null };
}

// --- Nonce and prompt of one client ---

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The real account signed in on `client`, or null. An anonymous analytics
 * session counts as signed out, as in `realUser` (auth.ts).
 */
async function signedInAccount(client: SignInClient): Promise<LinkAccount | null> {
  const u = (await client.auth.getSession()).data.session?.user;
  return u && !u.is_anonymous ? { id: u.id, email: u.email ?? null } : null;
}

/**
 * The sign-in link of one Supabase client. `nonceKey` is the localStorage key
 * of its nonce; where storage is blocked no nonce is kept and every link asks.
 */
export function createSignInLink(nonceKey: string): SignInLinkHandler {
  const [pending, setPending] = createSignal<PendingSignIn | null>(null);
  const [confirmed, setConfirmed] = createSignal(false);
  const [cancelled, setCancelled] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  /** The pending link's tokens: held in memory only, dropped by either answer. */
  let held: { client: SignInClient; tokens: SignInTokens; account: LinkAccount } | null = null;

  function fail(reason: string): void {
    setError(reason);
    console.error('Sign-in link failed:', reason);
  }

  function issueNonce(): string {
    const nonce = randomNonce();
    try {
      localStorage.setItem(nonceKey, nonce);
    } catch {
      // Without storage the link returns unmatched and asks before signing in.
    }
    return nonce;
  }

  /** True when `nonce` is the stored one, which is then spent. */
  function redeemNonce(nonce: string): boolean {
    try {
      if (localStorage.getItem(nonceKey) !== nonce) return false;
      localStorage.removeItem(nonceKey);
      return true;
    } catch {
      return false;
    }
  }

  /** Set the session from `tokens`: the id of the account signed in, or null after `fail`. */
  async function signIn(client: SignInClient, tokens: SignInTokens): Promise<string | null> {
    const { data, error: refused } = await client.auth.setSession(tokens);
    if (refused || !data.user) {
      fail(refused?.message ?? 'the link did not sign in');
      return null;
    }
    return data.user.id;
  }

  async function consume(
    client: SignInClient,
    link: SignInReturn,
    accountOf: (accessToken: string) => Promise<LinkAccount | null>,
  ): Promise<void> {
    try {
      if (!link.tokens) {
        fail(link.error ?? 'the link carried no sign-in tokens');
        return;
      }
      if (link.nonce && redeemNonce(link.nonce)) {
        await signIn(client, link.tokens);
        return;
      }
      const account = await accountOf(link.tokens.access_token);
      if (!account) {
        fail('the link is invalid or has expired');
        return;
      }
      const current = await signedInAccount(client);
      if (current?.id === account.id) return;
      held = { client, tokens: link.tokens, account };
      setPending({
        email: account.email,
        replaces: current ? { email: current.email } : null,
      });
    } catch (e) {
      fail(reasonOf(e));
    }
  }

  async function confirm(): Promise<void> {
    const link = held;
    if (!link) return;
    held = null;
    try {
      const signedIn = await signIn(link.client, link.tokens);
      if (signedIn === null) return;
      // The prompt named the access token's account; an expired access token
      // signs in through the refresh token, which may belong to another one.
      if (signedIn !== link.account.id) {
        await link.client.auth.signOut({ scope: 'local' });
        fail('the link signed in to another account than the one it named');
        return;
      }
      setConfirmed(true);
    } catch (e) {
      fail(reasonOf(e));
    } finally {
      setPending(null);
    }
  }

  function cancel(): void {
    if (!held) return;
    held = null;
    setPending(null);
    setCancelled(true);
  }

  return { pending, confirmed, cancelled, error, confirm, cancel, issueNonce, consume };
}
