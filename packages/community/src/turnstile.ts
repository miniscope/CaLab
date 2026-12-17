// Cloudflare Turnstile, the CAPTCHA of Supabase Auth.
//
// CAPTCHA protection is a setting of a whole Supabase project: once it is on,
// every sign-in request of that project must carry a token of the project's
// Turnstile widget, the anonymous sign-in included. A token is single use.
//
// A sign-in form shows the check with `showTurnstile` (`TurnstileWidget` in
// @calab/community-ui for the apps, landing-auth.ts for the landing page). A
// sign-in no form asks for takes its token from `backgroundTurnstileToken`.
//
// This file imports nothing, so the landing page's bundle can hold it.

/** What CaLab passes to `turnstile.render`. */
export interface TurnstileOptions {
  sitekey: string;
  /** The check passed; `token` is good for one request. */
  callback: (token: string) => void;
  'expired-callback': () => void;
  'error-callback': () => void;
  /** `interaction-only`: the widget is shown only if the visitor has to act. */
  appearance?: 'always' | 'interaction-only';
  /** The check is about to ask the visitor to act. */
  'before-interactive-callback'?: () => void;
}

/** The part of Cloudflare's `window.turnstile` CaLab uses. */
export interface TurnstileApi {
  render(el: HTMLElement, opts: TurnstileOptions): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

/** Longest a background check may take, in ms. */
const BACKGROUND_TIMEOUT_MS = 20_000;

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
      // A later call tries again.
      loading = null;
      script.remove();
      reject(new Error('Turnstile could not load'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/** What a sign-in form says when the check cannot run. */
export const TURNSTILE_BLOCKED_MESSAGE =
  'The check that you are not a robot could not run. Allow challenges.cloudflare.com (an ad blocker may stop it) and reload the page.';

/** A check shown in a sign-in form. */
export interface TurnstileCheck {
  /** Discard the token and run the check again: call it after every attempt that sent one. */
  reset(): void;
  /** Take the check out of the page. No callback runs afterwards. */
  remove(): void;
}

/**
 * Show the check in `host`. `onToken` gets the token once the check passed and
 * null when there is none any more (expired, reset); `onError` runs when the
 * check cannot run (script blocked, challenge failed).
 */
export function showTurnstile(
  host: HTMLElement,
  siteKey: string,
  onToken: (token: string | null) => void,
  onError: () => void,
): TurnstileCheck {
  let api: TurnstileApi | undefined;
  let widgetId: string | undefined;
  let gone = false;

  loadTurnstile().then(
    (loaded) => {
      if (gone) return;
      api = loaded;
      widgetId = loaded.render(host, {
        sitekey: siteKey,
        callback: (token) => onToken(token),
        'expired-callback': () => onToken(null),
        'error-callback': () => onError(),
      });
    },
    () => {
      if (!gone) onError();
    },
  );

  return {
    reset() {
      if (gone) return;
      onToken(null);
      if (api && widgetId !== undefined) api.reset(widgetId);
    },
    remove() {
      if (gone) return;
      gone = true;
      if (api && widgetId !== undefined) api.remove(widgetId);
    },
  };
}

/**
 * A token from a check the visitor does not see, for a sign-in no form asks
 * for. Null when the check cannot finish on its own: the script is blocked,
 * the challenge fails or wants the visitor to act, or it takes longer than
 * `timeoutMs`. Never rejects, and leaves nothing in the page.
 */
export function backgroundTurnstileToken(
  siteKey: string,
  timeoutMs: number = BACKGROUND_TIMEOUT_MS,
): Promise<string | null> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;left:-10000px;top:0';
    let api: TurnstileApi | undefined;
    let widgetId: string | undefined;
    let done = false;

    const finish = (token: string | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (api && widgetId !== undefined) api.remove(widgetId);
      host.remove();
      resolve(token);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);

    loadTurnstile().then(
      (loaded) => {
        if (done) return;
        api = loaded;
        document.body.appendChild(host);
        const id = loaded.render(host, {
          sitekey: siteKey,
          appearance: 'interaction-only',
          callback: (token) => finish(token),
          'expired-callback': () => finish(null),
          'error-callback': () => finish(null),
          'before-interactive-callback': () => finish(null),
        });
        // A callback that ran inside `render` finished before the id was known.
        if (done) loaded.remove(id);
        else widgetId = id;
      },
      () => finish(null),
    );
  });
}
