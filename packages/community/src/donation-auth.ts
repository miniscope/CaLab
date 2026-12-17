// Sign-in and client for data donation (apps/cala/docs/data-sharing.md).
//
// Donations can live in a Supabase project of their own, apart from the
// community project (analytics, CaTune / CaDecon submissions): set
// VITE_DONATION_SUPABASE_URL and VITE_DONATION_SUPABASE_ANON_KEY. Then the
// donor signs in to that project separately, with its own stored session
// (`storageKey`), and its sign-in links return with DONATION_AUTH_PARAM, which
// hands them to that project's client. Without them, donation uses the
// community client and its sign-in.

import type { SupabaseClient, User } from '@supabase/supabase-js';
import { createSignal } from 'solid-js';
import { realUser, signInWithEmail, signOut } from './auth.ts';
import { authLoading, user } from './community-store.ts';
import { DONATION_AUTH_PARAM, createSignInLink, signInReturnUrl } from './signin-link.ts';
import type { SignInLink, SignInLinkHandler } from './signin-link.ts';
import {
  communitySignInLink,
  createLinkClient,
  donationSupabaseAnonKey,
  donationCaptchaSiteKey,
  donationSupabaseUrl,
  getSupabase,
  isDonationAuthReturn,
  separateDonationProject,
  supabaseEnabled,
} from './supabase.ts';

export { donationCaptchaSiteKey, isDonationAuthReturn, separateDonationProject };

/** Donation is offered when either project is configured. */
export const donationEnabled: boolean = separateDonationProject || supabaseEnabled;

const STORAGE_KEY = 'calab-donation-auth';

/** The separate donation project's sign-in link: the nonce of its requests, its prompt and outcome. */
const separateSignInLink: SignInLinkHandler = createSignInLink('calab-donation-signin-nonce');

/**
 * The sign-in link of the project donations use, for the page it opens: the
 * prompt of a link this browser did not ask for, and why a link failed.
 */
export const donationSignInLink: SignInLink = separateDonationProject
  ? separateSignInLink
  : communitySignInLink;

let clientPromise: Promise<SupabaseClient | null> | null = null;

/**
 * The Supabase client donations use (the community client unless a separate
 * project is set). A donation sign-in link the page was opened with is handled
 * before the client is handed out.
 */
export function getDonationSupabase(): Promise<SupabaseClient | null> {
  if (!separateDonationProject) return getSupabase();
  if (!clientPromise) {
    clientPromise = createLinkClient({
      url: donationSupabaseUrl!,
      anonKey: donationSupabaseAnonKey!,
      storageKey: STORAGE_KEY,
      link: separateSignInLink,
      param: DONATION_AUTH_PARAM,
      ownsLanding: isDonationAuthReturn(),
    });
  }
  return clientPromise;
}

// --- Reactive state (separate project only; otherwise the community store) ---

const [donationUserSignal, setDonationUser] = createSignal<User | null>(null);
const [donationLoadingSignal, setDonationLoading] = createSignal(true);
let started = false;

/** Start following the donation sign-in. Idempotent; call at app start so a sign-in link is consumed. */
export function initDonationAuth(): void {
  if (!separateDonationProject || started) return;
  started = true;
  void getDonationSupabase().then((client) => {
    if (!client) {
      setDonationLoading(false);
      return;
    }
    client.auth.onAuthStateChange((_event, session) => {
      setDonationUser(realUser(session?.user));
      setDonationLoading(false);
    });
    void client.auth.getSession().then(({ data: { session } }) => {
      setDonationUser(realUser(session?.user));
      setDonationLoading(false);
    });
  });
}

/** The donor signed in for donations (real, non-anonymous), or null. */
export function donationUser(): User | null {
  if (!separateDonationProject) return user();
  initDonationAuth();
  return donationUserSignal();
}

/** True until the donation sign-in state is known. */
export function donationAuthLoading(): boolean {
  if (!separateDonationProject) return authLoading();
  initDonationAuth();
  return donationLoadingSignal();
}

/**
 * Email a sign-in link for donating. `captchaToken`: the Turnstile token of
 * this attempt (single use), required when `donationCaptchaSiteKey` is set.
 */
export async function signInForDonation(
  email: string,
  captchaToken?: string,
): Promise<{ error: string | null }> {
  if (!separateDonationProject) return signInWithEmail(email, captchaToken);
  const client = await getDonationSupabase();
  if (!client) return { error: 'Sharing is not configured' };
  const { error } = await client.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: signInReturnUrl(
        window.location.href,
        DONATION_AUTH_PARAM,
        separateSignInLink.issueNonce(),
      ),
      ...(captchaToken ? { captchaToken } : {}),
    },
  });
  if (error) {
    console.error('Donation sign-in error:', error.message);
    return { error: error.message };
  }
  return { error: null };
}

/** Sign out of the donation session (local scope). */
export async function signOutDonation(): Promise<void> {
  if (!separateDonationProject) return signOut();
  const client = await getDonationSupabase();
  await client?.auth.signOut({ scope: 'local' });
}
