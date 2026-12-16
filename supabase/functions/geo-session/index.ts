// Supabase Edge Function: geo-session
// Receives session start data from the client, checks every field, verifies
// the caller with Supabase Auth, resolves the caller's country and region
// (from a platform country header when one exists, otherwise by a one-off
// HTTPS lookup of the client IP; the IP is never stored or logged), inserts
// the session with the service role and returns session_id.
//
// Order: body size, field shapes, caller, geography, insert. A request that
// is refused costs no geolocation lookup and no database write.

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
  // Echo the request origin only when it is on the allowlist, so a
  // third-party page cannot start sessions through a visitor's browser.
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

/**
 * Largest request body read, in bytes. The client's body stays under 1 KiB
 * with every field at its longest.
 */
const MAX_BODY_BYTES = 4096;

/**
 * Shapes of the client-supplied text fields. Keep in sync with the
 * analytics_sessions CHECKs (migrations/028_insert_limits.sql) and with what
 * packages/community/src/analytics.ts sends: a UUID, the release tag or
 * 'dev', a browser family name, a host name (brackets and colons for an IP
 * literal).
 */
const ANONYMOUS_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const APP_VERSION_PATTERN = /^[A-Za-z0-9._+/-]{1,64}$/;
const USER_AGENT_FAMILY_PATTERN = /^[A-Za-z][A-Za-z0-9 ._-]{0,31}$/;
const REFERRER_DOMAIN_PATTERN = /^[\][A-Za-z0-9._:-]{1,253}$/;
/** Largest screen_width / screen_height accepted, in CSS pixels (smallest: 0). */
const SCREEN_MAX = 65535;

/** The client-supplied columns of a session row, each within its CHECK. */
interface SessionFields {
  anonymous_id: string;
  app_name: string;
  app_version: string | null;
  screen_width: number | null;
  screen_height: number | null;
  user_agent_family: string | null;
  referrer_domain: string | null;
}

const INVALID = Symbol('invalid');

/** An optional text field: null when absent, INVALID when not text of that shape. */
function optionalText(v: unknown, pattern: RegExp): string | null | typeof INVALID {
  if (v === undefined || v === null) return null;
  return typeof v === 'string' && pattern.test(v) ? v : INVALID;
}

/** An optional screen dimension: null when absent, INVALID unless an integer in [0, SCREEN_MAX]. */
function optionalScreen(v: unknown): number | null | typeof INVALID {
  if (v === undefined || v === null) return null;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= SCREEN_MAX ? v : INVALID;
}

/**
 * The session fields of a parsed request body, or the reason it is refused
 * (the message of a 400). A field of the wrong type, length or shape refuses
 * the request: nothing is truncated or coerced, so a stored value is always
 * what the client sent. Keys other than the session fields are ignored.
 */
function parsePayload(body: unknown): SessionFields | string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return 'request body must be a JSON object';
  }
  const b = body as Record<string, unknown>;
  if (!b.anonymous_id || !b.app_name) return 'anonymous_id and app_name are required';
  if (typeof b.app_name !== 'string' || !APP_NAME_PATTERN.test(b.app_name)) {
    return 'app_name must be a lowercase app slug';
  }
  if (typeof b.anonymous_id !== 'string' || !ANONYMOUS_ID_PATTERN.test(b.anonymous_id)) {
    return 'anonymous_id is not valid';
  }
  const app_version = optionalText(b.app_version, APP_VERSION_PATTERN);
  if (app_version === INVALID) return 'app_version is not valid';
  const user_agent_family = optionalText(b.user_agent_family, USER_AGENT_FAMILY_PATTERN);
  if (user_agent_family === INVALID) return 'user_agent_family is not valid';
  const referrer_domain = optionalText(b.referrer_domain, REFERRER_DOMAIN_PATTERN);
  if (referrer_domain === INVALID) return 'referrer_domain is not valid';
  const screen_width = optionalScreen(b.screen_width);
  if (screen_width === INVALID) return 'screen_width is not valid';
  const screen_height = optionalScreen(b.screen_height);
  if (screen_height === INVALID) return 'screen_height is not valid';
  return {
    anonymous_id: b.anonymous_id,
    app_name: b.app_name,
    app_version,
    screen_width,
    screen_height,
    user_agent_family,
    referrer_domain,
  };
}

/**
 * Read a request body as text, or null when it is larger than `max` bytes
 * (declared by Content-Length, or found while reading: the read stops at the
 * cap). `share/index.ts` has a reader of the same name that throws its
 * HttpError(413) instead of returning null; edge functions deploy one by one
 * and share no module.
 */
async function readBodyCapped(req: Request, max: number): Promise<string | null> {
  const declared = req.headers.get('content-length');
  if (declared !== null && Number(declared) > max) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

type Geo = { countryCode: string | null; regionName: string | null };
const NO_GEO: Geo = { countryCode: null, regionName: null };

/**
 * Read the client's country/region from Cloudflare edge headers when the
 * platform provides them. Supabase's gateway strips `cf-ipcountry`, so this
 * usually yields nothing and `lookupGeo` below does the work; it is the cheap
 * first choice on a platform that forwards the header.
 *
 * A caller that reaches the function directly can send these headers itself,
 * so they are stored only in the shape the analytics_sessions CHECKs accept:
 * a country of two capital letters (not Cloudflare's XX for unknown; its T1
 * for Tor is not two letters) and a region `cleanRegion` passes. Without such
 * a country there is no geography from the headers, region included.
 */
function resolveGeo(req: Request): Geo {
  const country = req.headers.get('cf-ipcountry');
  if (!country || !COUNTRY_CODE.test(country) || country === 'XX') return NO_GEO;
  return { countryCode: country, regionName: cleanRegion(req.headers.get('cf-region')) };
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

/** A region name as stored: 1 to 64 characters, no control characters; else null. */
function cleanRegion(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= 64 && !/\p{Cc}/u.test(v) ? v : null;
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

/** A session row as the function inserts it. */
export interface SessionRow extends SessionFields {
  user_id: string;
  is_anonymous: boolean;
  country_code: string | null;
  region: string | null;
}

/** A refused insert: Postgres' SQLSTATE and message. For the function log only, never the response. */
export interface InsertFailure {
  code?: string;
  message: string;
}

/** What the handler reaches outside the function: Supabase Auth, the geolocation services, the database. */
export interface GeoSessionDeps {
  resolveUser(authHeader: string | null): Promise<ResolvedUser>;
  lookupGeo(ip: string): Promise<Geo>;
  insertSession(row: SessionRow): Promise<{ id: string } | { error: InsertFailure }>;
}

/**
 * SQLSTATE of the sessions-per-day trigger (program_limit_exceeded,
 * migrations/028_insert_limits.sql): the caller's user id is at its cap.
 */
const SESSION_CAP_SQLSTATE = '54000';

/** The request handler over `deps`. Responses carry fixed messages only. */
export function createHandler(deps: GeoSessionDeps): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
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

    try {
      const text = await readBodyCapped(req, MAX_BODY_BYTES);
      if (text === null) {
        return jsonResponse({ error: 'request body too large' }, 413, origin);
      }
      // A malformed body is a client error (400); the parser message stays here.
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return jsonResponse({ error: 'request body must be valid JSON' }, 400, origin);
      }
      const fields = parsePayload(body);
      if (typeof fields === 'string') {
        return jsonResponse({ error: fields }, 400, origin);
      }

      // Require a verified user (anonymous or real). Without one, RLS on
      // the sessions table would block every subsequent client write
      // (heartbeat, event inserts, pagehide), so creating a bare session
      // row would just produce silent orphans. Checked before the
      // geolocation lookup: only a verified caller's IP leaves the function.
      const user = await deps.resolveUser(req.headers.get('authorization'));
      if (!user.id) {
        return jsonResponse({ error: 'authentication required' }, 401, origin);
      }

      let geo = resolveGeo(req);
      if (!geo.countryCode) {
        const ip = clientIp(req);
        if (ip) geo = await deps.lookupGeo(ip);
      }

      const result = await deps.insertSession({
        ...fields,
        user_id: user.id,
        is_anonymous: user.isAnonymous,
        country_code: geo.countryCode,
        region: geo.regionName,
      });
      if ('error' in result) {
        console.error(
          'geo-session: insert refused:',
          result.error.code ?? '',
          result.error.message,
        );
        if (result.error.code === SESSION_CAP_SQLSTATE) {
          return jsonResponse({ error: 'too many sessions today' }, 429, origin);
        }
        return jsonResponse({ error: 'could not record the session' }, 500, origin);
      }

      return jsonResponse({ session_id: result.id }, 200, origin);
    } catch (err) {
      console.error('geo-session:', err instanceof Error ? err.message : err);
      return jsonResponse({ error: 'internal error' }, 500, origin);
    }
  };
}

/** Insert with the service role, which bypasses RLS: clients hold no INSERT on the table. */
async function insertSession(row: SessionRow): Promise<{ id: string } | { error: InsertFailure }> {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );
  const { data, error } = await supabase
    .from('analytics_sessions')
    .insert(row)
    .select('id')
    .single();
  if (error) return { error: { code: error.code, message: error.message } };
  return { id: data.id };
}

/** The handler the edge runtime serves. */
export const handleRequest = createHandler({
  resolveUser,
  lookupGeo: (ip) => lookupGeo(ip),
  insertSession,
});

// Exposed for tests; not exported by the edge runtime import.
export {
  APP_NAME_PATTERN,
  allowedOrigins,
  clientIp,
  corsHeaders,
  lookupGeo,
  MAX_BODY_BYTES,
  resolveGeo,
};

// Only attach to Deno.serve when the edge runtime loads this module.
// Tests import handleRequest directly and never touch the server.
if (import.meta.main) {
  Deno.serve(handleRequest);
}
