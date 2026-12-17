import type { Accessor } from 'solid-js';
import { createEffect, createSignal, Show } from 'solid-js';
import { AuthMenu } from './AuthMenu.tsx';
import { CaptchaCheck } from './CaptchaCheck.tsx';
import {
  user,
  authLoading,
  communityCaptchaSiteKey,
  signInWithEmail,
  signOut,
  supabaseEnabled,
} from '@calab/community';

export interface AuthMenuWrapperProps {
  user: Accessor<{ email?: string } | null>;
  loading: Accessor<boolean>;
  enabled: boolean;
  signInWithEmail: (email: string, captchaToken?: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  /** Turnstile site key: when set, signing in needs the check (absent: no CAPTCHA). */
  captchaSiteKey?: string;
}

export function AuthMenuWrapper(props: AuthMenuWrapperProps) {
  const [email, setEmail] = createSignal('');
  const [sending, setSending] = createSignal(false);
  const [sent, setSent] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [captchaToken, setCaptchaToken] = createSignal<string | null>(null);
  let resetCaptcha: (() => void) | undefined;
  const waitingForCaptcha = () => !!props.captchaSiteKey && captchaToken() === null;

  // Reset form state when user signs out
  createEffect(() => {
    if (!props.user()) {
      setSent(false);
      setError(null);
      setEmail('');
    }
  });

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

  // The form is written in the prop so that it is built when the menu opens
  // and disposed when it closes: the CAPTCHA runs only for a visitor who asks
  // to sign in.
  return (
    <AuthMenu
      userEmail={props.user()?.email ?? null}
      loading={props.loading()}
      enabled={props.enabled}
      onSignOut={() => props.signOut()}
      signInForm={
        <Show
          when={!sent()}
          fallback={<p class="auth-menu__sent">Check your email for a sign-in link.</p>}
        >
          <form onSubmit={handleSubmit} class="auth-menu__form-fields">
            <input
              type="email"
              placeholder="you@lab.edu"
              value={email()}
              onInput={(e) => setEmail(e.currentTarget.value)}
              required
              class="auth-menu__input"
            />
            <button
              type="submit"
              class="btn-secondary btn-small auth-menu__submit"
              disabled={sending() || waitingForCaptcha()}
            >
              {sending() ? 'Sending...' : 'Send Sign-In Link'}
            </button>
          </form>
          <CaptchaCheck
            siteKey={props.captchaSiteKey}
            onToken={setCaptchaToken}
            ref={(reset) => (resetCaptcha = reset)}
            errorClass="auth-menu__error"
          />
          <Show when={error()}>
            <p class="auth-menu__error">{error()}</p>
          </Show>
        </Show>
      }
    />
  );
}

/** AuthMenuWrapper wired to the shared community store: the header sign-in menu. */
export function CommunityAuthMenu() {
  return (
    <AuthMenuWrapper
      user={user}
      loading={authLoading}
      enabled={supabaseEnabled}
      signInWithEmail={signInWithEmail}
      captchaSiteKey={communityCaptchaSiteKey}
      signOut={signOut}
    />
  );
}
