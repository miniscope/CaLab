// Every backend call the Storage page makes, in one object. Normally these
// are the @calab/community functions; the dev-only fixture mode
// (fixture/flag.ts) swaps in an in-memory backend before the first render.

import {
  addLabMember,
  createLab,
  createShare,
  deleteShare,
  donationAuthLoading,
  donationEnabled,
  donationUser,
  finishShare,
  getShareLimits,
  listLabMembers,
  listLabs,
  listShares,
  removeLabMember,
  sha256File,
  shareDownloadUrl,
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
  signIn: (email: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  getShareLimits: typeof getShareLimits;
  listLabs: typeof listLabs;
  listShares: typeof listShares;
  listLabMembers: typeof listLabMembers;
  createLab: typeof createLab;
  addLabMember: typeof addLabMember;
  removeLabMember: typeof removeLabMember;
  createShare: typeof createShare;
  sha256File: typeof sha256File;
  uploadShareFile: typeof uploadShareFile;
  finishShare: typeof finishShare;
  shareDownloadUrl: typeof shareDownloadUrl;
  deleteShare: typeof deleteShare;
}

/** The live backend (the share edge function and the sharing Supabase project). */
export const api: StorageApi = {
  enabled: donationEnabled,
  user: donationUser,
  authLoading: donationAuthLoading,
  signIn: signInForDonation,
  signOut: signOutDonation,
  getShareLimits: (...a) => getShareLimits(...a),
  listLabs: (...a) => listLabs(...a),
  listShares: (...a) => listShares(...a),
  listLabMembers: (...a) => listLabMembers(...a),
  createLab: (...a) => createLab(...a),
  addLabMember: (...a) => addLabMember(...a),
  removeLabMember: (...a) => removeLabMember(...a),
  createShare: (...a) => createShare(...a),
  sha256File: (...a) => sha256File(...a),
  uploadShareFile: (...a) => uploadShareFile(...a),
  finishShare: (...a) => finishShare(...a),
  shareDownloadUrl: (...a) => shareDownloadUrl(...a),
  deleteShare: (...a) => deleteShare(...a),
};

/** Replace parts of the backend (fixture mode, before the first render). */
export function useBackend(overrides: Partial<StorageApi>): void {
  Object.assign(api, overrides);
}
