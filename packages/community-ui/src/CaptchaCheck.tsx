/**
 * The CAPTCHA of a sign-in form: the Turnstile check and, when it cannot run,
 * the reason. Renders nothing without `siteKey`.
 *
 * The form keeps the token `onToken` reports, holds its submit back while a
 * site key is set and the token is null, sends the token with the attempt and
 * calls `reset` afterwards (a token is single use). Leaving the page reports
 * null, so a form that outlives the check never sends a spent token.
 */

import { Show, createSignal, onCleanup } from 'solid-js';
import type { JSX } from 'solid-js';
import { TURNSTILE_BLOCKED_MESSAGE } from '@calab/community';
import { TurnstileWidget } from './TurnstileWidget.tsx';

export interface CaptchaCheckProps {
  /** Turnstile site key (absent: no CAPTCHA). */
  siteKey?: string;
  /** The current token: a string once the check passed, null when there is none. */
  onToken: (token: string | null) => void;
  /** Receives `reset`, which discards the token and runs the check again. */
  ref?: (reset: () => void) => void;
  /** Class of the line that says the check cannot run. */
  errorClass: string;
}

export function CaptchaCheck(props: CaptchaCheckProps): JSX.Element {
  const [failed, setFailed] = createSignal(false);
  onCleanup(() => props.onToken(null));

  return (
    <Show when={props.siteKey}>
      {(key) => (
        <>
          <TurnstileWidget
            siteKey={key()}
            onToken={(token) => {
              if (token) setFailed(false);
              props.onToken(token);
            }}
            onError={() => {
              setFailed(true);
              props.onToken(null);
            }}
            ref={(reset) => props.ref?.(reset)}
          />
          <Show when={failed()}>
            <p class={props.errorClass} data-testid="captcha-error">
              {TURNSTILE_BLOCKED_MESSAGE}
            </p>
          </Show>
        </>
      )}
    </Show>
  );
}
