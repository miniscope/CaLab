import type { JSX } from 'solid-js';
import { AuthGate, ShareTerms } from '@calab/community-ui';
import { api } from '../lib/api.ts';
import { KindList } from './KindList.tsx';

/** The page before sign-in: what sharing is, what it accepts, the limits and terms, and sign-in. */
export function SignedOut(): JSX.Element {
  return (
    <div class="storage-intro" data-testid="signed-out">
      <section class="storage-card storage-card--lead">
        <h2 class="storage-card__title">Share data with the CaLab team</h2>
        <p>
          Send your calcium imaging recordings, behavior data, traces and results to the CaLab team,
          privately. Only you and the CaLab team see your shares. Nothing is public.
        </p>
        <ol class="storage-steps">
          <li>
            <strong>Upload.</strong> Drag in the files of one session, say what they are, and upload
            them straight from this browser.
          </li>
          <li>
            <strong>Transfer.</strong> Your files move to the lab server; the upload storage only
            holds them on the way. Once uploaded, files cannot be downloaded again; the CaLab team
            deletes a share on request.
          </li>
          <li>
            <strong>Review.</strong> The CaLab team checks each share. A share that is not accepted
            is deleted.
          </li>
        </ol>
        <div class="storage-signin">
          <AuthGate
            user={() => api.user()}
            authLoading={() => api.authLoading()}
            signInWithEmail={(email, captchaToken) => api.signIn(email, captchaToken)}
            captchaSiteKey={api.captchaSiteKey}
            signOut={() => api.signOut()}
            prompt="Sign in with your email to share data or to see your shares. We email you a sign-in link; no password."
          />
        </div>
      </section>

      <section class="storage-card">
        <h2 class="storage-card__title">Limits</h2>
        <ul class="storage-list">
          <li data-testid="first-share-limit">
            <strong>Your first share: up to 25 GB, one share at a time.</strong> Start with
            something small, such as one session.
          </li>
          <li>
            Once the CaLab team has approved your first share: 500 GB of storage per account (one
            share may use all of it) and 3 shares uploading or awaiting review at a time.
          </li>
          <li>Uploads not finished within 48 hours are removed.</li>
        </ul>
      </section>

      <section class="storage-card">
        <h2 class="storage-card__title">What you can share</h2>
        <KindList />
      </section>

      <section class="storage-card">
        <h2 class="storage-card__title">Terms</h2>
        <ShareTerms class="storage-help" />
      </section>
    </div>
  );
}
