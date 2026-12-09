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
            <strong>Review.</strong> The CaLab team checks each share.
          </li>
          <li>
            <strong>Backup.</strong> Approved shares are copied to the lab server. Once uploaded,
            files cannot be downloaded again; the CaLab team deletes a share on request.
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
          <li>500 GB of storage per account; one share may use all of it.</li>
          <li>3 shares uploading or awaiting review at a time.</li>
          <li>
            A new account starts with 25 GB and one share at a time. The full limits open once the
            CaLab team has approved its first share.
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
