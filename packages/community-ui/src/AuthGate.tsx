/**
 * Authentication gate for community features.
 * Shows email sign-in form when unauthenticated (or signed in only
 * anonymously), user info with sign-out when signed in with a real account.
 *
 * Anonymous-auth users (`signInAnonymously`, used for analytics) cannot
 * submit — the database rejects their inserts — so they get the sign-in form.
 *
 * With `captchaSiteKey` the form shows a Turnstile check and sends its token
 * with the email; the button stays off until the check has passed.
 *
 * Prop-driven: does not import any app-level store directly.
 */

import { Show, createSignal } from 'solid-js';
import type { Accessor } from 'solid-js';
import { TurnstileWidget } from './TurnstileWidget.tsx';
import './styles/community.css';

export interface AuthGateProps {
  user: Accessor<{ email?: string; is_anonymous?: boolean } | null>;
  authLoading: Accessor<boolean>;
  signInWithEmail: (email: string, captchaToken?: string) => Promise<{ error?: string | null }>;
  signOut: () => Promise<void> | void;
  /** Line under the form (default: the community sharing prompt). */
  prompt?: string;
  /** Turnstile site key: when set, signing in needs the check (absent: no CAPTCHA). */
  captchaSiteKey?: string;
}

export function AuthGate(props: AuthGateProps) {
  const [email, setEmail] = createSignal('');
  const [sending, setSending] = createSignal(false);
  const [sent, setSent] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [captchaToken, setCaptchaToken] = createSignal<string | null>(null);
  const [captchaFailed, setCaptchaFailed] = createSignal(false);
  let resetCaptcha: (() => void) | undefined;
  const waitingForCaptcha = () => !!props.captchaSiteKey && captchaToken() === null;
  const signedInUser = () => {
    const u = props.user();
    return u && !u.is_anonymous ? u : null;
  };

  async function handleSubmit(e: Event) {
    e.preventDefault();
    const addr = email().trim();
    if (!addr || waitingForCaptcha()) return;
    setSending(true);
    setError(null);
    const result = await props.signInWithEmail(addr, captchaToken() ?? undefined);
    setSending(false);
    // A token is spent by one attempt, whatever its outcome.
    resetCaptcha?.();
    if (result.error) {
      setError(result.error);
    } else {
      setSent(true);
    }
  }

  return (
    <div class="auth-gate">
      <Show
        when={!props.authLoading()}
        fallback={<span class="auth-gate__loading">Loading...</span>}
      >
        <Show
          when={signedInUser()}
          fallback={
            <div class="auth-gate__login">
              <Show
                when={!sent()}
                fallback={
                  <p class="auth-gate__sent">
                    Check your email for a login link. Click it to sign in.
                  </p>
                }
              >
                <form class="auth-gate__form" onSubmit={handleSubmit}>
                  <input
                    class="auth-gate__input"
                    type="email"
                    placeholder="you@lab.edu"
                    value={email()}
                    onInput={(e) => setEmail(e.currentTarget.value)}
                    required
                  />
                  <button
                    class="auth-gate__btn"
                    type="submit"
                    disabled={sending() || waitingForCaptcha()}
                  >
                    {sending() ? 'Sending...' : 'Sign in with Email'}
                  </button>
                </form>
                <Show when={props.captchaSiteKey}>
                  {(key) => (
                    <TurnstileWidget
                      siteKey={key()}
                      onToken={(token) => {
                        setCaptchaToken(token);
                        if (token) setCaptchaFailed(false);
                      }}
                      onError={() => {
                        setCaptchaToken(null);
                        setCaptchaFailed(true);
                      }}
                      ref={(reset) => (resetCaptcha = reset)}
                    />
                  )}
                </Show>
                <Show when={captchaFailed()}>
                  <p class="auth-gate__error" data-testid="captcha-error">
                    The check that you are not a robot could not run. Allow
                    challenges.cloudflare.com (an ad blocker may stop it) and reload the page.
                  </p>
                </Show>
                <Show when={error()}>
                  <p class="auth-gate__error">{error()}</p>
                </Show>
                <p class="auth-gate__prompt">
                  {props.prompt ?? 'Sign in to share parameters with the community'}
                </p>
              </Show>
            </div>
          }
        >
          <div class="auth-gate__user-row">
            <span class="auth-gate__email">{signedInUser()?.email ?? 'Signed in'}</span>
            <button class="auth-gate__btn auth-gate__btn--signout" onClick={() => props.signOut()}>
              Sign Out
            </button>
          </div>
        </Show>
      </Show>
    </div>
  );
}
