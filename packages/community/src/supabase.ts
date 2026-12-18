// Supabase client singleton with graceful degradation.
// When VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are set,
// lazily loads the Supabase SDK and creates a client. Otherwise
// returns null -- community features are hidden and the app works offline.
//
// The SDK (~45KB gzipped) is only fetched when getSupabase() is first
// called, keeping the initial bundle smaller for offline-only users.

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  COMMUNITY_NONCE_KEY,
  SIGNIN_PARAM,
  createSignInLink,
  fetchTokenAccount,
  landingHasAuthReturn,
  landingSignInReturn,
} from './signin-link.ts';
import type { SignInLinkHandler } from './signin-link.ts';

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

/**
 * Site key of the Cloudflare Turnstile widget the community project's sign-ins
 * ask for (VITE_TURNSTILE_SITE_KEY), or undefined: no CAPTCHA. Set it exactly
 * when CAPTCHA protection is on in that project's Auth settings: the email
 * sign-in and the anonymous sign-in of analytics then both send a token.
 */
export const communityCaptchaSiteKey: string | undefined = supabaseEnabled
  ? env.VITE_TURNSTILE_SITE_KEY || undefined
  : undefined;

/** The community client's sign-in link: the nonce of its requests, its prompt and outcome. */
export const communitySignInLink: SignInLinkHandler = createSignInLink(COMMUNITY_NONCE_KEY);

/**
 * Load the Supabase SDK and create a client of the community project at `url`.
 * The SDK never takes a session from the URL: the sign-in link the page was
 * opened with goes through `communitySignInLink` before the client is handed
 * out, so no caller sees the session from before the link. Apps use
 * `getSupabase`, which reads the project from the build's environment.
 */
export async function createCommunityClient(url: string, anonKey: string): Promise<SupabaseClient> {
  const { createClient } = await import('@supabase/supabase-js');
  const client = createClient(url, anonKey, { auth: { detectSessionInUrl: false } });
  if (landingHasAuthReturn()) {
    await communitySignInLink.consume(client, landingSignInReturn(SIGNIN_PARAM), (token) =>
      fetchTokenAccount(url, anonKey, token),
    );
  }
  return client;
}

let clientPromise: Promise<SupabaseClient | null> | null = null;

/** Lazily load the Supabase SDK and return the community client singleton. */
export function getSupabase(): Promise<SupabaseClient | null> {
  if (!supabaseUrl || !supabaseAnonKey) return Promise.resolve(null);
  clientPromise ??= createCommunityClient(supabaseUrl, supabaseAnonKey);
  return clientPromise;
}
