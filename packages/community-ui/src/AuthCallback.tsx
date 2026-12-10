import type { Accessor } from 'solid-js';
import { Match, Show, Switch, createSignal } from 'solid-js';
import type { SignInLink } from '@calab/community';
import './styles/auth-menu.css';

/** Props of `AuthCallback`: the sign-in the page reports, and the link that opened it. */
export interface AuthCallbackProps {
  user: Accessor<{ email?: string } | null>;
  loading: Accessor<boolean>;
  /**
   * The sign-in link the page was opened with: its prompt when this browser
   * did not ask for it, the answers, and the reason when it did not sign in.
   */
  link?: SignInLink;
}

/**
 * The page a sign-in link (magic link) opens. A link this browser asked for
 * has signed in by the time `loading` ends; the original tab picks the session
 * up through cross-tab storage events. Any other link is shown with the
 * account it signs in to and signs in only on Continue. Every value is
 * rendered as text.
 */
export function AuthCallback(props: AuthCallbackProps) {
  const [answered, setAnswered] = createSignal(false);

  function answer(act: () => void | Promise<void>): void {
    if (answered()) return;
    setAnswered(true);
    void act();
  }

  return (
    <div class="auth-callback">
      <div class="auth-callback__card">
        <Switch
          fallback={
            <>
              <h2 class="auth-callback__heading auth-callback__heading--error">Sign-in failed</h2>
              <p class="auth-callback__text">
                The link may have expired. Please return to CaLab and request a new sign-in link.
              </p>
              <Show when={props.link?.error()}>
                {(e) => <p class="auth-callback__text">Reason: {e()}</p>}
              </Show>
            </>
          }
        >
          <Match when={props.loading()}>
            <p class="auth-callback__status">Verifying your sign-in...</p>
          </Match>
          <Match when={props.link?.pending()}>
            {(pending) => (
              <div data-testid="signin-link-prompt">
                <h2 class="auth-callback__heading">Sign in with this link?</h2>
                <p class="auth-callback__text">This link signs you in as</p>
                <p class="auth-callback__email" data-testid="signin-link-email">
                  {pending().email ?? 'an account without an email address'}
                </p>
                <Show when={pending().replaces}>
                  {(current) => (
                    <p class="auth-callback__text auth-callback__text--warning">
                      You are signed in here as {current().email ?? 'another account'}. Continuing
                      replaces that sign-in.
                    </p>
                  )}
                </Show>
                <p class="auth-callback__text">
                  The link was not requested from this browser. Continue only if you asked for it
                  yourself: what you share while signed in goes to this account.
                </p>
                <div class="auth-callback__actions">
                  <button
                    type="button"
                    class="btn-secondary"
                    disabled={answered()}
                    onClick={() => answer(() => props.link?.cancel())}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    class="btn-primary"
                    disabled={answered()}
                    onClick={() => answer(() => props.link?.confirm())}
                  >
                    Continue
                  </button>
                </div>
              </div>
            )}
          </Match>
          <Match when={props.link?.cancelled()}>
            <h2 class="auth-callback__heading">Sign-in cancelled</h2>
            <p class="auth-callback__text" data-testid="signin-link-cancelled">
              The link was not used. You can close this tab.
            </p>
            <Show when={props.user()}>
              {(u) => <p class="auth-callback__text">You are still signed in as {u().email}.</p>}
            </Show>
          </Match>
          <Match when={props.user()}>
            {(u) => (
              <>
                <div class="auth-callback__icon">&#10003;</div>
                <h2 class="auth-callback__heading">You're signed in</h2>
                <p class="auth-callback__email">{u().email}</p>
                <Show
                  when={props.link?.confirmed()}
                  fallback={
                    <p class="auth-callback__text">
                      You can close this tab and return to the CaLab tab where you requested
                      sign-in. Your session is already active there.
                    </p>
                  }
                >
                  <p class="auth-callback__text">This browser is signed in.</p>
                  <div class="auth-callback__actions">
                    <button
                      type="button"
                      class="btn-primary"
                      onClick={() => window.location.reload()}
                    >
                      Open the app
                    </button>
                  </div>
                </Show>
              </>
            )}
          </Match>
        </Switch>
      </div>
    </div>
  );
}
