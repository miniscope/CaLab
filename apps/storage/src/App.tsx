import type { Component } from 'solid-js';
import { createMemo, Show } from 'solid-js';
import { CompactHeader, ConfirmHost, DashboardShell, ToastHost } from '@calab/ui';
import { AuthCallback, FeedbackMenu, isAuthCallback } from '@calab/community-ui';
import {
  authLoading,
  communitySignInLink,
  donationAuthLoading,
  donationSignInLink,
  donationUser,
  isDonationAuthReturn,
  user,
} from '@calab/community';
import { api } from './lib/api.ts';
import { SignedOut } from './components/SignedOut.tsx';
import { StorageView } from './components/StorageView.tsx';

/** The signed-in sharer (a real account, not an anonymous analytics session), or null. */
function sharer() {
  const u = api.user();
  return u && !u.is_anonymous ? u : null;
}

const App: Component = () => {
  // A sign-in link opened this page: show its outcome, or its prompt, instead
  // of the app. A link for the sharing project (its own Supabase project) is
  // checked against that project. Both checks report on the address the page
  // was opened with, which never changes, so the early returns are safe.
  if (isDonationAuthReturn()) {
    // eslint-disable-next-line solid/components-return-once
    return (
      <AuthCallback user={donationUser} loading={donationAuthLoading} link={donationSignInLink} />
    );
  }
  if (isAuthCallback()) {
    // eslint-disable-next-line solid/components-return-once
    return <AuthCallback user={user} loading={authLoading} link={communitySignInLink} />;
  }

  // Keyed on the user id only: a token refresh hands out a new user object,
  // which must not remount the page (and stop an upload).
  const sharerId = createMemo(() => sharer()?.id ?? null);

  return (
    <>
      <DashboardShell
        header={
          <CompactHeader
            title="Storage"
            version={`CaLab ${import.meta.env.VITE_APP_VERSION || 'dev'}`}
            info={<span>Share data with the CaLab team</span>}
            actions={
              <>
                <Show when={sharer()}>
                  {(u) => (
                    <span class="storage-account" data-testid="account">
                      <span class="storage-account__email">{u().email}</span>
                      <button
                        type="button"
                        class="btn-secondary btn-small"
                        onClick={() => void api.signOut()}
                      >
                        Sign out
                      </button>
                    </span>
                  )}
                </Show>
                <FeedbackMenu appId={__APP_ID__} />
              </>
            }
          />
        }
      >
        <div class="storage-main">
          <div class="storage-page">
            <Show
              when={api.enabled}
              fallback={
                <p class="storage-note" data-testid="not-configured">
                  Sharing is not set up in this build of CaLab.
                </p>
              }
            >
              <Show
                when={!api.authLoading()}
                fallback={<p class="storage-muted">Checking your sign-in…</p>}
              >
                <Show when={sharerId()} keyed fallback={<SignedOut />}>
                  {(id) => <StorageView userId={id} />}
                </Show>
              </Show>
            </Show>
          </div>
        </div>
      </DashboardShell>
      <ConfirmHost />
      <ToastHost />
    </>
  );
};

export default App;
