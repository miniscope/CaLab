/**
 * Cloudflare Turnstile widget: proves a sign-in attempt comes from a browser,
 * not a script. The token it reports is single use, so the owner calls
 * `reset()` after every attempt that sent one.
 */

import { onCleanup, onMount } from 'solid-js';
import type { JSX } from 'solid-js';
import { showTurnstile } from '@calab/community';
import './styles/captcha.css';

export interface TurnstileWidgetProps {
  siteKey: string;
  /** The current token: a string once the check passed, null when there is none (expired, reset). */
  onToken: (token: string | null) => void;
  /** The widget cannot run (script blocked, challenge failed). */
  onError: () => void;
  /** Receives `reset`, which discards the token and runs the check again. */
  ref?: (reset: () => void) => void;
}

export function TurnstileWidget(props: TurnstileWidgetProps): JSX.Element {
  let host!: HTMLDivElement;

  onMount(() => {
    const check = showTurnstile(
      host,
      props.siteKey,
      (token) => props.onToken(token),
      () => props.onError(),
    );
    props.ref?.(check.reset);
    onCleanup(check.remove);
  });

  return <div class="auth-gate__captcha" ref={host} data-testid="captcha" />;
}
