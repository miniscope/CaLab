// Supabase client singleton with graceful degradation.
// When VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are set,
// lazily loads the Supabase SDK and creates a client. Otherwise
// returns null -- community features are hidden and the app works offline.
//
// The SDK (~45KB gzipped) is only fetched when getSupabase() is first
// called, keeping the initial bundle smaller for offline-only users.

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DONATION_AUTH_PARAM,
  SIGNIN_PARAM,
  createSignInLink,
  landingHasAuthReturn,
  landingHasParam,
  landingSignInReturn,
} from './signin-link.ts';
import type { LinkAccount, SignInLinkHandler } from './signin-link.ts';

const env = (import.meta as unknown as { env: Record<string, string | undefined> }).env;
/** URL of the community Supabase project (VITE_SUPABASE_URL), or undefined. */
export const supabaseUrl = env.VITE_SUPABASE_URL;
/** Anon key of the community Supabase project (VITE_SUPABASE_ANON_KEY), or undefined. */
export const supabaseAnonKey = env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn('Supabase credentials not configured. Community features will be disabled.');
}

/** True when the community project is configured. */
export const supabaseEnabled: boolean = !!(supabaseUrl && supabaseAnonKey);

// Data donation may use a Supabase project of its own (VITE_DONATION_SUPABASE_URL /
// _ANON_KEY, see donation-auth.ts). Its sign-in links come back with
// DONATION_AUTH_PARAM; the community client then leaves the link to that project.
/** URL of the separate donation project, or undefined. */
export const donationSupabaseUrl = env.VITE_DONATION_SUPABASE_URL;
/** Anon key of the separate donation project, or undefined. */
export const donationSupabaseAnonKey = env.VITE_DONATION_SUPABASE_ANON_KEY;
/** True when donations have a Supabase project of their own. */
export const separateDonationProject: boolean = !!(donationSupabaseUrl && donationSupabaseAnonKey);
/**
 * Site key of the Cloudflare Turnstile widget the sharing project's sign-in
 * asks for (VITE_DONATION_TURNSTILE_SITE_KEY), or undefined: no CAPTCHA. Set it
 * exactly when CAPTCHA protection is on in that project's Auth settings.
 */
export const donationCaptchaSiteKey: string | undefined = separateDonationProject
  ? env.VITE_DONATION_TURNSTILE_SITE_KEY || undefined
  : undefined;

/** True on the page a donation sign-in link opened (separate donation project only). */
export function isDonationAuthReturn(): boolean {
  return separateDonationProject && landingHasParam(DONATION_AUTH_PARAM);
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

/** The community client's sign-in link: the nonce of its requests, its prompt and outcome. */
export const communitySignInLink: SignInLinkHandler = createSignInLink('calab-signin-nonce');

/** What `createLinkClient` needs to know about a project and its sign-in link. */
export interface LinkClientOptions {
  /** URL of the Supabase project. */
  url: string;
  anonKey: string;
  /** localStorage key of the session (default: the SDK's own, per project). */
  storageKey?: string;
  /** The project's sign-in link. */
  link: SignInLinkHandler;
  /** Query parameter with the nonce of the project's sign-in links. */
  param: string;
  /** True when the sign-in link the page was opened with belongs to this project. */
  ownsLanding: boolean;
}

/**
 * Load the Supabase SDK and create a client. The SDK never takes a session
 * from the URL: the sign-in link the page was opened with, if it is this
 * project's, goes through `link` before the client is handed out, so no caller
 * sees the session from before the link.
 */
export async function createLinkClient(options: LinkClientOptions): Promise<SupabaseClient> {
  const { createClient } = await import('@supabase/supabase-js');
  const client = createClient(options.url, options.anonKey, {
    auth: {
      detectSessionInUrl: false,
      ...(options.storageKey ? { storageKey: options.storageKey } : {}),
    },
  });
  if (options.ownsLanding) {
    await options.link.consume(client, landingSignInReturn(options.param), (token) =>
      fetchTokenAccount(options.url, options.anonKey, token),
    );
  }
  return client;
}

let clientPromise: Promise<SupabaseClient | null> | null = null;

/** Lazily load the Supabase SDK and return the community client singleton. */
export function getSupabase(): Promise<SupabaseClient | null> {
  if (!supabaseUrl || !supabaseAnonKey) return Promise.resolve(null);
  if (!clientPromise) {
    clientPromise = createLinkClient({
      url: supabaseUrl,
      anonKey: supabaseAnonKey,
      link: communitySignInLink,
      param: SIGNIN_PARAM,
      ownsLanding: landingHasAuthReturn() && !isDonationAuthReturn(),
    });
  }
  return clientPromise;
}
