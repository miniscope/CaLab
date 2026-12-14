// Every backend call the Storage page makes, in one object. Normally these
// are the @calab/community functions; the dev-only fixture mode
// (fixture/flag.ts) swaps in an in-memory backend before the first render.

import {
  createShare,
  deleteShare,
  donationAuthLoading,
  donationEnabled,
  donationUser,
  finishShare,
  getShareLimits,
  listShares,
  sha256File,
  donationCaptchaSiteKey,
  signInForDonation,
  signOutDonation,
  uploadShareFile,
} from '@calab/community';

/** The signed-in user as the page needs it. */
export interface ApiUser {
  id: string;
  email?: string;
  is_anonymous?: boolean;
  app_metadata?: Record<string, unknown>;
}

export interface StorageApi {
  /** Sharing is configured in this build. */
  enabled: boolean;
  user: () => ApiUser | null;
  authLoading: () => boolean;
  /** Turnstile site key the sign-in asks for (absent: no CAPTCHA). */
  captchaSiteKey?: string;
  signIn: (email: string, captchaToken?: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  getShareLimits: typeof getShareLimits;
  listShares: typeof listShares;
  createShare: typeof createShare;
  sha256File: typeof sha256File;
  uploadShareFile: typeof uploadShareFile;
  finishShare: typeof finishShare;
  deleteShare: typeof deleteShare;
}

/** The live backend (the share edge function and the sharing Supabase project). */
export const api: StorageApi = {
  enabled: donationEnabled,
  user: donationUser,
  authLoading: donationAuthLoading,
  captchaSiteKey: donationCaptchaSiteKey,
  signIn: signInForDonation,
  signOut: signOutDonation,
  getShareLimits: (...a) => getShareLimits(...a),
  listShares: (...a) => listShares(...a),
  createShare: (...a) => createShare(...a),
  sha256File: (...a) => sha256File(...a),
  uploadShareFile: (...a) => uploadShareFile(...a),
  finishShare: (...a) => finishShare(...a),
  deleteShare: (...a) => deleteShare(...a),
};

/** Replace parts of the backend (fixture mode, before the first render). */
export function useBackend(overrides: Partial<StorageApi>): void {
  Object.assign(api, overrides);
}
