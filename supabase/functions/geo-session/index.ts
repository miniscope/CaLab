// Supabase Edge Function: geo-session
// Receives session start data from client, resolves the client's country and
// region (from a platform country header when one exists, otherwise by a
// one-off HTTPS lookup of the client IP; the IP is never stored or logged),
// inserts session, returns session_id.

import { createClient } from 'npm:@supabase/supabase-js@2.103.3';
import { isIP } from 'node:net';

/**
 * Origins allowed to call this function: the deployed sites only. Other
 * origins (a preview deploy, or localhost for a function served locally)
 * come from the `GEO_SESSION_EXTRA_ORIGINS` env var, a comma-separated list.
 */
const DEFAULT_ALLOWED_ORIGINS = ['https://miniscope.github.io', 'https://calab.miniscope.org'];

function allowedOrigins(): Set<string> {
  const extra = Deno.env.get('GEO_SESSION_EXTRA_ORIGINS') ?? '';
  const extras = extra
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return new Set([...DEFAULT_ALLOWED_ORIGINS, ...extras]);
}

function corsHeaders(origin: string | null): Record<string, string> {
  // Echo the request origin only when it's on the allowlist — prevents the
  // previous `*` from letting arbitrary third-party pages trigger sessions
  // via a victim's browser.
  const allow = origin && allowedOrigins().has(origin) ? origin : '';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  origin: string | null,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' },
  });
}

/**
 * Valid `app_name` values: an app's `calab.id` slug. Validated by shape, not
 * against a list, so a new app needs no edge-function deploy. Keep in sync
 * with the analytics_sessions CHECK (migrations/015_app_name_slug_check.sql)
 * and APP_ID_PATTERN in packages/vite-config.
 */
const APP_NAME_PATTERN = /^[a-z][a-z0-9_-]{1,31}$/;

interface SessionPayload {
  anonymous_id: string;
  app_name: string;
  app_version?: string;
  screen_width?: number;
  screen_height?: number;
  user_agent_family?: string;
  referrer_domain?: string;
}

type Geo = { countryCode: string | null; regionName: string | null };
const NO_GEO: Geo = { countryCode: null, regionName: null };

/**
 * Read the client's country/region from Cloudflare edge headers when the
 * platform provides them. Supabase's gateway currently strips `cf-ipcountry`
 * (checked from the function logs, Nov 2026), so this usually yields nothing
 * and `lookupGeo` below does the work; it stays as the cheap first choice for
 * platforms or deployments that do forward the header.
 */
function resolveGeo(req: Request): Geo {
  const country = req.headers.get('cf-ipcountry');
  const region = req.headers.get('cf-region');
  return {
    countryCode: country && country !== 'XX' && country !== 'T1' ? country : null,
    regionName: region ?? null,
  };
}

/**
 * The client's IP as the platform reports it. Used ONLY for the transient
 * geolocation lookup below: it is never stored, logged or returned.
 */
function clientIp(req: Request): string | null {
  const candidates = [
    req.headers.get('cf-connecting-ip'),
    req.headers.get('x-forwarded-for')?.split(',')[0],
  ];
  for (const c of candidates) {
    const ip = c?.trim();
    if (ip && isIP(ip) !== 0) return ip;
  }
  return null;
}

const GEO_TIMEOUT_MS = 1500;
const COUNTRY_CODE = /^[A-Z]{2}$/;

async function getJson(url: string, fetchFn: typeof fetch, timeoutMs: number): Promise<unknown> {
  const res = await fetchFn(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`geo lookup status ${res.status}`);
  return await res.json();
}

function cleanRegion(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= 64 ? v : null;
}

/**
 * Country and region for an IP, by HTTPS lookup: ipwho.is first (country and
 * region), geojs.io as a backup (country, region when it has one). Anything
 * wrong (bad IP, timeout, non-JSON, unexpected shape, both services down)
 * yields no geography: analytics never fail a session over it. Only the IP is
 * sent; nothing else about the visitor leaves the function.
 */
async function lookupGeo(
  ip: string,
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = GEO_TIMEOUT_MS,
): Promise<Geo> {
  if (isIP(ip) === 0) return NO_GEO;
  const enc = encodeURIComponent(ip);
  try {
    const j = (await getJson(
      `https://ipwho.is/${enc}?fields=success,country_code,region`,
      fetchFn,
      timeoutMs,
    )) as { success?: unknown; country_code?: unknown; region?: unknown };
    if (
      j.success === true &&
      typeof j.country_code === 'string' &&
      COUNTRY_CODE.test(j.country_code)
    ) {
      return { countryCode: j.country_code, regionName: cleanRegion(j.region) };
    }
  } catch {
    // fall through to the backup service
  }
  try {
    const j = (await getJson(`https://get.geojs.io/v1/ip/geo/${enc}.json`, fetchFn, timeoutMs)) as {
      country_code?: unknown;
      region?: unknown;
    };
    if (typeof j.country_code === 'string' && COUNTRY_CODE.test(j.country_code)) {
      return { countryCode: j.country_code, regionName: cleanRegion(j.region) };
    }
  } catch {
    // no geography for this session
  }
  return NO_GEO;
}

interface ResolvedUser {
  id: string | null;
  isAnonymous: boolean;
}

/**
 * Resolve the caller through Supabase Auth (the function is deployed without
 * gateway JWT verification, so the token body alone proves nothing).
 *
 * Returns the user id and whether the caller is anonymous. Fails closed: a
 * caller counts as signed in only when Auth returns the user with
 * `is_anonymous: false`; no token, a rejected token or a missing flag is
 * anonymous. The flag is stored on the session row, where the admin UI tells
 * anonymous visitors from signed-in users (both can carry a `user_id`).
 */
async function resolveUser(authHeader: string | null): Promise<ResolvedUser> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { id: null, isAnonymous: true };
  }
  const token = authHeader.slice('Bearer '.length);
  try {
    const userClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: `Bearer ${token}` } } },
    );
    const { data } = await userClient.auth.getUser();
    return {
      id: data.user?.id ?? null,
      isAnonymous: data.user?.is_anonymous !== false,
    };
  } catch {
    return { id: null, isAnonymous: true };
  }
}

export async function handleRequest(req: Request): Promise<Response> {
  const origin = req.headers.get('origin');

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders(origin) });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'method not allowed' }, 405, origin);
  }

  // Reject disallowed origins early so we don't do any work for an origin
  // the browser will refuse to read the response from anyway.
  if (origin && !allowedOrigins().has(origin)) {
    return jsonResponse({ error: 'origin not allowed' }, 403, origin);
  }

  // A malformed body is a client error (400), kept distinct from the 500
  // catch-all below so a JSON parse failure never surfaces as a server error or
  // leaks the parser message.
  let body: SessionPayload;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'request body must be valid JSON' }, 400, origin);
  }

  try {
    if (!body.anonymous_id || !body.app_name) {
      return jsonResponse({ error: 'anonymous_id and app_name are required' }, 400, origin);
    }
    if (typeof body.app_name !== 'string' || !APP_NAME_PATTERN.test(body.app_name)) {
      return jsonResponse({ error: 'app_name must be a lowercase app slug' }, 400, origin);
    }

    let geo = resolveGeo(req);
    if (!geo.countryCode) {
      const ip = clientIp(req);
      if (ip) geo = await lookupGeo(ip);
    }
    const user = await resolveUser(req.headers.get('authorization'));

    // Require a verified user (anonymous or real). Without one, RLS on
    // the sessions table would block every subsequent client write
    // (heartbeat, event inserts, pagehide), so creating a bare session
    // row would just produce silent orphans.
    if (!user.id) {
      return jsonResponse({ error: 'authentication required' }, 401, origin);
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    const { data, error } = await supabase
      .from('analytics_sessions')
      .insert({
        anonymous_id: body.anonymous_id,
        user_id: user.id,
        is_anonymous: user.isAnonymous,
        app_name: body.app_name,
        app_version: body.app_version ?? null,
        country_code: geo.countryCode,
        region: geo.regionName,
        screen_width: body.screen_width ?? null,
        screen_height: body.screen_height ?? null,
        user_agent_family: body.user_agent_family ?? null,
        referrer_domain: body.referrer_domain ?? null,
      })
      .select('id')
      .single();

    if (error) {
      return jsonResponse({ error: error.message }, 500, origin);
    }

    return jsonResponse({ session_id: data.id }, 200, origin);
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : 'Internal error' },
      500,
      origin,
    );
  }
}

// Exposed for tests; not exported by the edge runtime import.
export { APP_NAME_PATTERN, allowedOrigins, clientIp, corsHeaders, lookupGeo, resolveGeo };

// Only attach to Deno.serve when the edge runtime loads this module.
// Tests import handleRequest directly and never touch the server.
if (import.meta.main) {
  Deno.serve(handleRequest);
}
