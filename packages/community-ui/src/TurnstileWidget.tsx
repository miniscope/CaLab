/**
 * Cloudflare Turnstile widget: proves a sign-in attempt comes from a browser,
 * not a script. The token it reports is single use, so the owner calls
 * `reset()` after every attempt that sent one.
 */

import { onCleanup, onMount } from 'solid-js';
import type { JSX } from 'solid-js';

/** The part of Cloudflare's `window.turnstile` this widget uses. */
export interface TurnstileApi {
  render(
    el: HTMLElement,
    opts: {
      sitekey: string;
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let loading: Promise<TurnstileApi> | null = null;

const present = (): TurnstileApi | undefined =>
  (window as unknown as { turnstile?: TurnstileApi }).turnstile;

/** Cloudflare's script, loaded once per page; rejects when it cannot load. */
function loadTurnstile(): Promise<TurnstileApi> {
  const api = present();
  if (api) return Promise.resolve(api);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      const loaded = present();
      if (loaded) resolve(loaded);
      else reject(new Error('Turnstile did not start'));
    };
    script.onerror = () => {
      // A later mount tries again.
      loading = null;
      script.remove();
      reject(new Error('Turnstile could not load'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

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
  let api: TurnstileApi | undefined;
  let widgetId: string | undefined;
  let gone = false;

  function reset(): void {
    props.onToken(null);
    if (api && widgetId !== undefined) api.reset(widgetId);
  }

  onMount(() => {
    props.ref?.(reset);
    loadTurnstile().then(
      (loaded) => {
        if (gone) return;
        api = loaded;
        widgetId = loaded.render(host, {
          sitekey: props.siteKey,
          callback: (token) => props.onToken(token),
          'expired-callback': () => props.onToken(null),
          'error-callback': () => props.onError(),
        });
      },
      () => {
        if (!gone) props.onError();
      },
    );
  });
  onCleanup(() => {
    gone = true;
    if (api && widgetId !== undefined) api.remove(widgetId);
  });

  return <div class="auth-gate__captcha" ref={host} data-testid="captcha" />;
}
