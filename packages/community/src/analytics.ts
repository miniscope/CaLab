// Lightweight usage analytics.
// All calls no-op if Supabase is not configured or session init failed.
// Analytics never throws — all errors are silently caught.
//
// Writes require a verified auth.uid() (migration 008). We sign in
// anonymously (Supabase's built-in anonymous auth) before the first session
// write so every insert / update carries a JWT whose `sub` matches the
// session's owner column.
//
// Sessions are created ONLY by the geo-session Edge Function (service_role);
// the database rejects direct client inserts (migration 013). If the function
// call fails or the function refuses the session (a field out of shape, or the
// user's sessions-per-day cap of migration 028 reached), analytics are skipped
// for this page load. Clients may afterwards update only `ended_at` /
// `duration_seconds` on their own row.

import {
  communityCaptchaSiteKey,
  getSupabase,
  supabaseEnabled,
  supabaseUrl,
  supabaseAnonKey,
} from './supabase.ts';
import { backgroundTurnstileToken } from './turnstile.ts';
import { analyticsEnabled } from './analytics-consent.ts';
import { getTesterTag, setTesterTag } from './tester-tag.ts';

export type AnalyticsEventName =
  | 'file_imported'
  | 'demo_loaded'
  | 'parameters_submitted'
  | 'snapshot_pinned'
  | 'community_browser_opened'
  | 'submission_created'
  | 'ranking_completed'
  | 'tutorial_started'
  | 'tutorial_completed'
  | 'auth_signed_in'
  | 'auth_signed_out'
  // Cala (usage analytics; fields are listed in docs/analytics.md). Names
  // must match the shape check of migration 017: ^[a-z][a-z0-9_]{1,47}$.
  | 'run_started'
  | 'run_finished'
  | 'run_failed'
  | 'boundary_summary'
  | 'results_exported'
  | 'webgpu_info'
  | 'device_info'
  | 'project_opened'
  // Opt-in beta tester tag (the only user-typed field; see tester-tag.ts).
  | 'tester_tag';

let sessionId: string | null = null;
// Events fired while the session is still being created (the app renders and
// reports before the auth + geo-session round trips finish) wait here and are
// sent once it exists; they are dropped if it never does. Bounded.
let initInFlight = false;
const pending: Array<{ name: AnalyticsEventName; data?: Record<string, unknown> }> = [];
const PENDING_MAX = 25;
let sessionEndRegistered = false;
// Cached access token for the raw-fetch heartbeat / pagehide paths. Kept
// in module state so the pagehide handler (which can't await) has a
// current token to send. Refreshed via `onAuthStateChange` below.
let cachedAccessToken: string | null = null;
let authStateSubscribed = false;

function getAnonymousId(): string {
  let id = sessionStorage.getItem('calab_anon_id');
  if (!id) {
    id = crypto.randomUUID();
    sessionStorage.setItem('calab_anon_id', id);
  }
  return id;
}

function detectBrowserFamily(): string {
  const ua = navigator.userAgent;
  if (ua.includes('Edg/')) return 'Edge';
  if (ua.includes('Chrome/')) return 'Chrome';
  if (ua.includes('Firefox/')) return 'Firefox';
  if (ua.includes('Safari/') && !ua.includes('Chrome')) return 'Safari';
  return 'Other';
}

function extractDomain(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

// What the geo-session edge function accepts for the optional session fields
// (its *_PATTERN constants and SCREEN_MAX; the analytics_sessions CHECKs of
// migration 028 are the same). It refuses the whole session for one field
// that does not fit, so such a field is sent as null instead.
const APP_VERSION_PATTERN = /^[A-Za-z0-9._+/-]{1,64}$/;
const REFERRER_DOMAIN_PATTERN = /^[\][A-Za-z0-9._:-]{1,253}$/;
/** Largest screen width / height sent, in CSS pixels. */
const SCREEN_MAX = 65535;

/** `value` when it is text of that shape, else null. */
function fitting(value: string | null | undefined, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

/** A screen dimension when it is an integer in [0, SCREEN_MAX], else null. */
function screenDimension(value: number): number | null {
  return Number.isInteger(value) && value >= 0 && value <= SCREEN_MAX ? value : null;
}

/**
 * Ensure a Supabase auth session exists (real user or anonymous) and
 * cache the access token. Returns the access token, or null if auth is
 * unavailable / sign-in fails.
 *
 * If the user is already signed in (real account), reuse that session.
 * Otherwise call `signInAnonymously` to get a short-lived anon user. Where the
 * project asks for a CAPTCHA (`communityCaptchaSiteKey`), that sign-in carries
 * the token of a check the visitor does not see; a check that cannot finish on
 * its own means no sign-in, and so no analytics for this page load.
 */
async function ensureAuth(): Promise<string | null> {
  if (!supabaseEnabled) return null;
  const supabase = await getSupabase();
  if (!supabase) return null;

  if (!authStateSubscribed) {
    authStateSubscribed = true;
    supabase.auth.onAuthStateChange((_event, session) => {
      cachedAccessToken = session?.access_token ?? null;
    });
  }

  const { data: existing } = await supabase.auth.getSession();
  if (existing.session) {
    cachedAccessToken = existing.session.access_token;
    return cachedAccessToken;
  }

  let captchaToken: string | null = null;
  if (communityCaptchaSiteKey) {
    captchaToken = await backgroundTurnstileToken(communityCaptchaSiteKey);
    if (!captchaToken) return null;
  }
  const { data, error } = await supabase.auth.signInAnonymously(
    captchaToken ? { options: { captchaToken } } : undefined,
  );
  if (error || !data.session) return null;
  cachedAccessToken = data.session.access_token;
  return cachedAccessToken;
}

/**
 * Initialize an analytics session by calling the geo-session Edge Function.
 * Stores the returned session_id for subsequent trackEvent calls.
 *
 * `appName` is the app's `calab.id` slug (apps pass their build-time
 * `__APP_ID__`). The edge function and the analytics_sessions CHECK both
 * validate it against the slug pattern, not a list of known apps.
 */
export async function initSession(appName: string, appVersion?: string): Promise<void> {
  // Opted out (or Do Not Track): no network call, no anonymous sign-in.
  if (!supabaseEnabled || !analyticsEnabled()) return;
  initInFlight = true;

  try {
    const token = await ensureAuth();
    if (!token) return;

    const supabase = await getSupabase();
    if (!supabase) return;

    const { data, error } = await supabase.functions.invoke('geo-session', {
      body: {
        anonymous_id: getAnonymousId(),
        app_name: appName,
        app_version: fitting(appVersion, APP_VERSION_PATTERN),
        screen_width: screenDimension(window.screen.width),
        screen_height: screenDimension(window.screen.height),
        user_agent_family: detectBrowserFamily(),
        referrer_domain: document.referrer
          ? fitting(extractDomain(document.referrer), REFERRER_DOMAIN_PATTERN)
          : null,
      },
    });

    if (error || !data?.session_id) return;
    sessionId = data.session_id;

    // Register end listeners only after session is established
    registerSessionEndListeners();
    startHeartbeat();
    const tag = getTesterTag();
    if (tag) void trackEvent('tester_tag', { tag });
    initInFlight = false;
    for (const e of pending.splice(0)) void trackEvent(e.name, e.data);
  } catch {
    // Analytics init failed — silently continue
  } finally {
    initInFlight = false;
    pending.length = 0;
  }
}

/**
 * Track a high-level event within the current session. Events fired while the
 * session is still being created are queued and sent when it is ready.
 * No-ops if analytics are off or the session could not be created.
 */
export async function trackEvent(
  eventName: AnalyticsEventName,
  eventData?: Record<string, unknown>,
): Promise<void> {
  if (!supabaseEnabled || !analyticsEnabled()) return;
  if (!sessionId) {
    if (initInFlight && pending.length < PENDING_MAX)
      pending.push({ name: eventName, data: eventData });
    return;
  }

  try {
    const supabase = await getSupabase();
    if (!supabase) return;

    await supabase.from('analytics_events').insert({
      session_id: sessionId,
      event_name: eventName,
      event_data: eventData ?? {},
    });
  } catch {
    // Event tracking failed — silently continue
  }
}

const HEARTBEAT_INTERVAL_MS = 60_000;

/**
 * Periodically update ended_at while the page is visible.
 * This ensures we have a recent timestamp even if the page-unload PATCH fails
 * (which browsers frequently abort).
 */
function startHeartbeat(): void {
  if (!supabaseUrl || !supabaseAnonKey || !sessionId) return;

  const tick = () => {
    if (!sessionId || document.visibilityState === 'hidden' || !analyticsEnabled()) return;
    const token = cachedAccessToken;
    if (!token) return;
    try {
      fetch(`${supabaseUrl}/rest/v1/analytics_sessions?id=eq.${sessionId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          apikey: supabaseAnonKey!,
          Authorization: `Bearer ${token}`,
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({ ended_at: new Date().toISOString() }),
      });
    } catch {
      // Best-effort — ignore errors
    }
  };

  setInterval(tick, HEARTBEAT_INTERVAL_MS);
}

/**
 * Register event listeners for best-effort session end on tab close.
 * Uses visibilitychange + pagehide with keepalive fetch.
 *
 * NOTE: Uses raw fetch with keepalive instead of the Supabase SDK because
 * the SDK's async operations are not guaranteed to complete during page
 * unload (visibilitychange/pagehide). The keepalive flag on fetch ensures
 * the request outlives the page.
 */
function registerSessionEndListeners(): void {
  if (!supabaseEnabled || sessionEndRegistered) return;
  sessionEndRegistered = true;

  let ended = false;

  const handleEnd = () => {
    if (ended || !sessionId || !supabaseUrl || !supabaseAnonKey || !analyticsEnabled()) return;
    const token = cachedAccessToken;
    if (!token) return;
    ended = true;

    try {
      fetch(`${supabaseUrl}/rest/v1/analytics_sessions?id=eq.${sessionId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${token}`,
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({ ended_at: new Date().toISOString() }),
        keepalive: true,
      });
    } catch {
      // Best-effort — ignore errors
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') handleEnd();
  });
  document.addEventListener('pagehide', handleEnd);
}

/**
 * Set (or clear, with '') the optional tester tag and, when a tag is set,
 * report it for the current session. Returns the sanitised stored tag.
 */
export function updateTesterTag(raw: string): string {
  const before = getTesterTag();
  const tag = setTesterTag(raw);
  if (tag && tag !== before && analyticsEnabled()) void trackEvent('tester_tag', { tag });
  return tag;
}
