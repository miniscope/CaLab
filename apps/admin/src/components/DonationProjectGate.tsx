// Shares live in the donation Supabase project ("Cala"). With a
// separate donation project (VITE_DONATION_SUPABASE_*) they need their own
// sign-in: an admin account of that project, as for Legacy donations.

import { type JSX, Show } from 'solid-js';
import {
  donationAuthLoading,
  donationUser,
  separateDonationProject,
  donationCaptchaSiteKey,
  signInForDonation,
  signOutDonation,
} from '@calab/community';
import { AuthGate } from '@calab/community-ui';

export function DonationProjectGate(props: {
  /** What the sign-in is for, e.g. "review shares". */
  purpose: string;
  children: JSX.Element;
}): JSX.Element {
  const signedIn = () => !separateDonationProject || donationUser() !== null;
  return (
    <Show
      when={signedIn()}
      fallback={
        <div class="view">
          <p class="note">
            Shares live in their own Supabase project. Sign in with your admin account of that
            project.
          </p>
          <AuthGate
            user={donationUser}
            authLoading={donationAuthLoading}
            signInWithEmail={signInForDonation}
            captchaSiteKey={donationCaptchaSiteKey}
            signOut={signOutDonation}
            prompt={`Sign in to ${props.purpose}`}
          />
        </div>
      }
    >
      {props.children}
    </Show>
  );
}
