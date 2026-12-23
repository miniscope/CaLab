import { Switch, Match, Show, type JSX, createSignal } from 'solid-js';
import { communityCaptchaSiteKey, signInWithEmail, supabaseEnabled } from '@calab/community';
import { CaptchaCheck } from '@calab/community-ui';
import { user, authLoading, isAdmin } from '../lib/admin-store.ts';
import { FIXTURE_MODE } from '../lib/fixture/flag.ts';

interface AdminGuardProps {
  children: JSX.Element;
}

function GuardCard(props: { children: JSX.Element }): JSX.Element {
  return (
    <div class="admin-guard">
      <div class="admin-guard__card">{props.children}</div>
    </div>
  );
}

function SignInForm(): JSX.Element {
  const [email, setEmail] = createSignal('');
  const [sending, setSending] = createSignal(false);
  const [sent, setSent] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [captchaToken, setCaptchaToken] = createSignal<string | null>(null);
  let resetCaptcha: (() => void) | undefined;
  const waitingForCaptcha = () => !!communityCaptchaSiteKey && captchaToken() === null;

  const handleSignIn = async () => {
    const addr = email().trim();
    if (!addr || waitingForCaptcha()) return;
    setSending(true);
    setError(null);
    // Return to the app root (the default), not the current `#/view` address:
    // Supabase puts the session in the fragment, and a fragment already
    // holding a route would garble it.
    const result = await signInWithEmail(addr, captchaToken() ?? undefined);
    // A token is spent by one attempt, whatever its outcome.
    resetCaptcha?.();
    if (result.error) {
      setError(result.error);
    } else {
      setSent(true);
    }
    setSending(false);
  };

  return (
    <>
      <h2>CaLab Admin</h2>
      <p>Sign in with your admin account.</p>
      <Show
        when={!sent()}
        fallback={<p class="admin-guard__sent">Check your email for a sign-in link.</p>}
      >
        <div class="admin-guard__form">
          <input
            type="email"
            placeholder="admin@lab.edu"
            value={email()}
            onInput={(e) => setEmail(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSignIn();
            }}
          />
          <button onClick={handleSignIn} disabled={sending() || waitingForCaptcha()}>
            {sending() ? 'Sending...' : 'Send Sign-In Link'}
          </button>
        </div>
        <CaptchaCheck
          siteKey={communityCaptchaSiteKey}
          onToken={setCaptchaToken}
          ref={(reset) => (resetCaptcha = reset)}
          errorClass="admin-guard__error"
        />
        <Show when={error()}>
          <p class="admin-guard__error">{error()}</p>
        </Show>
      </Show>
    </>
  );
}

export function AdminGuard(props: AdminGuardProps): JSX.Element {
  // Dev-only synthetic data (`npm run dev` + ?fixture=1); constant false in builds.
  // eslint-disable-next-line solid/components-return-once
  if (FIXTURE_MODE) return <>{props.children}</>;
  return (
    <Switch>
      <Match when={authLoading()}>
        <GuardCard>Loading...</GuardCard>
      </Match>
      <Match when={isAdmin()}>{props.children}</Match>
      <Match when={!supabaseEnabled}>
        <GuardCard>
          <h2>Configuration Required</h2>
          <p>Supabase environment variables are not configured.</p>
        </GuardCard>
      </Match>
      <Match when={!user()}>
        <GuardCard>
          <SignInForm />
        </GuardCard>
      </Match>
      <Match when={true}>
        <GuardCard>
          <h2>Access Denied</h2>
          <p>Your account ({user()?.email}) does not have admin privileges.</p>
        </GuardCard>
      </Match>
    </Switch>
  );
}
