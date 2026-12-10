/**
 * Deno tests for the geo-session edge function.
 *
 * Cover the pure helper functions and the request handler: `handleRequest`
 * for the paths that end before Supabase is reached, `createHandler` over
 * fakes (`fakeDeps`) for the caller check, the geolocation lookup and the
 * insert. What the database accepts is covered by the RLS suite under
 * supabase/tests/rls/.
 *
 * Run with: deno test --allow-env --allow-net
 */

import { assertEquals, assertStringIncludes } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import {
  APP_NAME_PATTERN,
  allowedOrigins,
  clientIp,
  corsHeaders,
  createHandler,
  type GeoSessionDeps,
  handleRequest,
  type InsertFailure,
  lookupGeo,
  MAX_BODY_BYTES,
  resolveGeo,
  type SessionRow,
} from './index.ts';

// ── helpers ────────────────────────────────────────────────────────────────

function makeRequest(
  method: string,
  opts?: {
    origin?: string | null;
    headers?: Record<string, string>;
    body?: unknown;
  },
): Request {
  const headers = new Headers(opts?.headers ?? {});
  if (opts?.origin !== undefined && opts.origin !== null) {
    headers.set('origin', opts.origin);
  }
  return new Request('https://edge.local/geo-session', {
    method,
    headers,
    body: opts?.body === undefined ? null : JSON.stringify(opts.body),
  });
}

async function responseJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

const ALLOWED_ORIGIN = 'https://calab.miniscope.org';
const DISALLOWED_ORIGIN = 'http://evil.example.com';

// ── pure helpers ───────────────────────────────────────────────────────────

Deno.test('allowedOrigins includes the hardcoded defaults', () => {
  Deno.env.delete('GEO_SESSION_EXTRA_ORIGINS');
  const origins = allowedOrigins();
  assertEquals(origins.has('https://miniscope.github.io'), true);
  assertEquals(origins.has('https://calab.miniscope.org'), true);
  assertEquals(origins.has('http://localhost:5173'), false);
  assertEquals(origins.has('http://127.0.0.1:5173'), false);
});

Deno.test('allowedOrigins merges GEO_SESSION_EXTRA_ORIGINS entries', () => {
  Deno.env.set(
    'GEO_SESSION_EXTRA_ORIGINS',
    'https://preview1.example.com, https://preview2.example.com',
  );
  try {
    const origins = allowedOrigins();
    assertEquals(origins.has('https://preview1.example.com'), true);
    assertEquals(origins.has('https://preview2.example.com'), true);
  } finally {
    Deno.env.delete('GEO_SESSION_EXTRA_ORIGINS');
  }
});

Deno.test('allowedOrigins ignores blank GEO_SESSION_EXTRA_ORIGINS entries', () => {
  Deno.env.set('GEO_SESSION_EXTRA_ORIGINS', ' , ,');
  try {
    // A blank entry must not become an empty-string origin, which a request
    // without an Origin header would match.
    const origins = allowedOrigins();
    assertEquals(origins.has(''), false);
  } finally {
    Deno.env.delete('GEO_SESSION_EXTRA_ORIGINS');
  }
});

Deno.test('corsHeaders echoes an allowed origin', () => {
  Deno.env.delete('GEO_SESSION_EXTRA_ORIGINS');
  const headers = corsHeaders(ALLOWED_ORIGIN);
  assertEquals(headers['Access-Control-Allow-Origin'], ALLOWED_ORIGIN);
  assertEquals(headers.Vary, 'Origin');
  assertStringIncludes(headers['Access-Control-Allow-Methods'], 'POST');
  assertStringIncludes(headers['Access-Control-Allow-Methods'], 'OPTIONS');
});

Deno.test('corsHeaders leaves allow-origin empty for disallowed origin', () => {
  const headers = corsHeaders(DISALLOWED_ORIGIN);
  assertEquals(headers['Access-Control-Allow-Origin'], '');
});

Deno.test('corsHeaders leaves allow-origin empty for null origin', () => {
  const headers = corsHeaders(null);
  assertEquals(headers['Access-Control-Allow-Origin'], '');
});

Deno.test('resolveGeo reads country and region from Cloudflare headers', () => {
  const req = makeRequest('POST', {
    headers: { 'cf-ipcountry': 'US', 'cf-region': 'California' },
  });
  assertEquals(resolveGeo(req), { countryCode: 'US', regionName: 'California' });
});

Deno.test("resolveGeo treats CF's XX and T1 sentinel country codes as null", () => {
  for (const sentinel of ['XX', 'T1']) {
    const req = makeRequest('POST', { headers: { 'cf-ipcountry': sentinel } });
    assertEquals(resolveGeo(req).countryCode, null);
  }
});

Deno.test('resolveGeo returns null country/region when CF headers are missing', () => {
  const req = makeRequest('POST');
  assertEquals(resolveGeo(req), { countryCode: null, regionName: null });
});

Deno.test('resolveGeo takes nothing from a country header that is not two capital letters', () => {
  for (const country of ['usa', 'us', 'U1', '<b>', 'A'.repeat(4000)]) {
    const req = makeRequest('POST', {
      headers: { 'cf-ipcountry': country, 'cf-region': 'California' },
    });
    assertEquals(resolveGeo(req), { countryCode: null, regionName: null }, country.slice(0, 8));
  }
});

Deno.test('resolveGeo drops a region header that is too long or has control characters', () => {
  for (const region of ['r'.repeat(65), 'Cali\tfornia', '']) {
    const req = makeRequest('POST', { headers: { 'cf-ipcountry': 'US', 'cf-region': region } });
    assertEquals(resolveGeo(req), { countryCode: 'US', regionName: null }, region.slice(0, 8));
  }
  const longest = makeRequest('POST', {
    headers: { 'cf-ipcountry': 'FR', 'cf-region': 'r'.repeat(64) },
  });
  assertEquals(resolveGeo(longest).regionName, 'r'.repeat(64));
});

// ── handleRequest: error paths ─────────────────────────────────────────────

// ── IP geolocation (the platform strips cf-ipcountry) ──────────────────────

type FakeReply = { status?: number; body?: unknown; throws?: boolean };

function fakeFetch(replies: Record<string, FakeReply>, calls: string[] = []): typeof fetch {
  return ((input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const key = Object.keys(replies).find((k) => url.startsWith(k));
    const r = key ? replies[key] : { throws: true };
    if (r.throws) return Promise.reject(new Error('network'));
    return Promise.resolve(new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 }));
  }) as typeof fetch;
}

const IPWHO = 'https://ipwho.is/';
const GEOJS = 'https://get.geojs.io/';

Deno.test('clientIp prefers cf-connecting-ip, then the first x-forwarded-for entry', () => {
  assertEquals(
    clientIp(
      makeRequest('POST', {
        headers: { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.2' },
      }),
    ),
    '203.0.113.7',
  );
  assertEquals(
    clientIp(makeRequest('POST', { headers: { 'x-forwarded-for': ' 198.51.100.2 , 10.0.0.1' } })),
    '198.51.100.2',
  );
  assertEquals(
    clientIp(makeRequest('POST', { headers: { 'cf-connecting-ip': '2001:db8::1' } })),
    '2001:db8::1',
  );
});

Deno.test('clientIp rejects missing or malformed values', () => {
  assertEquals(clientIp(makeRequest('POST')), null);
  assertEquals(
    clientIp(makeRequest('POST', { headers: { 'x-forwarded-for': 'not-an-ip, 1.2.3.4' } })),
    null,
  );
  assertEquals(
    clientIp(makeRequest('POST', { headers: { 'cf-connecting-ip': '1.2.3.4/../admin' } })),
    null,
  );
});

Deno.test('lookupGeo reads country and region from ipwho.is', async () => {
  const calls: string[] = [];
  const f = fakeFetch(
    { [IPWHO]: { body: { success: true, country_code: 'US', region: 'California' } } },
    calls,
  );
  assertEquals(await lookupGeo('203.0.113.7', f), { countryCode: 'US', regionName: 'California' });
  assertEquals(calls.length, 1);
});

Deno.test('lookupGeo falls back to geojs.io when ipwho.is fails or answers badly', async () => {
  for (const first of [
    { throws: true },
    { status: 429, body: {} },
    { body: { success: false, message: 'rate limited' } },
    { body: { success: true, country_code: 'usa' } },
  ] as FakeReply[]) {
    const f = fakeFetch({
      [IPWHO]: first,
      [GEOJS]: { body: { country_code: 'DE', region: 'Berlin' } },
    });
    assertEquals(await lookupGeo('203.0.113.7', f), { countryCode: 'DE', regionName: 'Berlin' });
  }
});

Deno.test('lookupGeo accepts a country without a region from the backup', async () => {
  const f = fakeFetch({ [GEOJS]: { body: { country_code: 'JP' } } });
  assertEquals(await lookupGeo('203.0.113.7', f), { countryCode: 'JP', regionName: null });
});

Deno.test('lookupGeo returns no geography when both services fail, and never throws', async () => {
  assertEquals(await lookupGeo('203.0.113.7', fakeFetch({})), {
    countryCode: null,
    regionName: null,
  });
  assertEquals(
    await lookupGeo('203.0.113.7', fakeFetch({ [IPWHO]: { body: 'x' }, [GEOJS]: { status: 500 } })),
    { countryCode: null, regionName: null },
  );
});

Deno.test('lookupGeo ignores oversized or non-string regions', async () => {
  const f = fakeFetch({
    [IPWHO]: { body: { success: true, country_code: 'US', region: 'x'.repeat(200) } },
  });
  assertEquals(await lookupGeo('203.0.113.7', f), { countryCode: 'US', regionName: null });
});

Deno.test(
  'lookupGeo does not call out for an invalid IP, and sends nothing but the IP',
  async () => {
    const calls: string[] = [];
    const f = fakeFetch({ [IPWHO]: { body: { success: true, country_code: 'US' } } }, calls);
    assertEquals(await lookupGeo('1.2.3.4/../x', f), { countryCode: null, regionName: null });
    assertEquals(calls.length, 0);
    await lookupGeo('203.0.113.7', f);
    assertEquals(calls, ['https://ipwho.is/203.0.113.7?fields=success,country_code,region']);
  },
);

Deno.test('lookupGeo gives up after the timeout', async () => {
  const slow = ((_: string | URL | Request, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    })) as typeof fetch;
  assertEquals(await lookupGeo('203.0.113.7', slow, 20), { countryCode: null, regionName: null });
});

Deno.test('OPTIONS preflight returns 200 with CORS headers', async () => {
  const res = await handleRequest(makeRequest('OPTIONS', { origin: ALLOWED_ORIGIN }));
  assertEquals(res.status, 200);
  assertEquals(await res.text(), 'ok');
  assertEquals(res.headers.get('Access-Control-Allow-Origin'), ALLOWED_ORIGIN);
});

Deno.test('OPTIONS from disallowed origin returns 200 with empty allow-origin', async () => {
  const res = await handleRequest(makeRequest('OPTIONS', { origin: DISALLOWED_ORIGIN }));
  assertEquals(res.status, 200);
  assertEquals(res.headers.get('Access-Control-Allow-Origin'), '');
});

Deno.test('GET returns 405 method not allowed', async () => {
  const res = await handleRequest(makeRequest('GET', { origin: ALLOWED_ORIGIN }));
  assertEquals(res.status, 405);
  assertEquals((await responseJson(res)).error, 'method not allowed');
});

Deno.test('POST from disallowed origin returns 403', async () => {
  const res = await handleRequest(
    makeRequest('POST', {
      origin: DISALLOWED_ORIGIN,
      body: { anonymous_id: 'x', app_name: 'catune' },
    }),
  );
  assertEquals(res.status, 403);
  assertEquals((await responseJson(res)).error, 'origin not allowed');
});

Deno.test('POST without origin header is accepted (server-to-server path)', async () => {
  const res = await handleRequest(
    makeRequest('POST', { body: { anonymous_id: 'x', app_name: 'catune' } }),
  );
  // Origin guard is skipped → validation runs, auth fails → 401
  assertEquals(res.status, 401);
});

Deno.test('POST missing anonymous_id returns 400', async () => {
  const res = await handleRequest(
    makeRequest('POST', { origin: ALLOWED_ORIGIN, body: { app_name: 'catune' } }),
  );
  assertEquals(res.status, 400);
  assertStringIncludes((await responseJson(res)).error as string, 'required');
});

Deno.test('POST missing app_name returns 400', async () => {
  const res = await handleRequest(
    makeRequest('POST', { origin: ALLOWED_ORIGIN, body: { anonymous_id: 'x' } }),
  );
  assertEquals(res.status, 400);
});

Deno.test('POST with a malformed JSON body returns 400, not 500', async () => {
  const req = new Request('https://edge.local/geo-session', {
    method: 'POST',
    headers: new Headers({ origin: ALLOWED_ORIGIN, 'content-type': 'application/json' }),
    body: '{not json',
  });
  const res = await handleRequest(req);
  assertEquals(res.status, 400);
  // The generic message must not leak the parser error.
  assertStringIncludes((await responseJson(res)).error as string, 'valid JSON');
});

Deno.test('APP_NAME_PATTERN accepts app slugs and rejects everything else', () => {
  for (const ok of ['catune', 'cabana', 'cadecon', 'admin', 'caview', 'ca-view', 'ca_view2']) {
    assertEquals(APP_NAME_PATTERN.test(ok), true, ok);
  }
  for (const bad of ['', 'c', 'CaTune', '1app', '-app', 'ca view', 'a'.repeat(33), "x');--"]) {
    assertEquals(APP_NAME_PATTERN.test(bad), false, bad);
  }
});

Deno.test('POST with a malformed app_name returns 400', async () => {
  for (const app_name of ['CaTune', 'bad app', 42]) {
    const res = await handleRequest(
      makeRequest('POST', { origin: ALLOWED_ORIGIN, body: { anonymous_id: 'x', app_name } }),
    );
    assertEquals(res.status, 400);
    assertStringIncludes((await responseJson(res)).error as string, 'slug');
  }
});

Deno.test('POST with an app_name not seen before passes validation', async () => {
  // A new app needs no edge-function change: validation passes, auth fails.
  const res = await handleRequest(
    makeRequest('POST', {
      origin: ALLOWED_ORIGIN,
      body: { anonymous_id: 'x', app_name: 'caview' },
    }),
  );
  assertEquals(res.status, 401);
});

Deno.test('POST with valid body but no Authorization header returns 401', async () => {
  const res = await handleRequest(
    makeRequest('POST', {
      origin: ALLOWED_ORIGIN,
      body: { anonymous_id: 'abc', app_name: 'catune' },
    }),
  );
  assertEquals(res.status, 401);
  assertEquals((await responseJson(res)).error, 'authentication required');
});

Deno.test('POST with non-Bearer Authorization header returns 401', async () => {
  const res = await handleRequest(
    makeRequest('POST', {
      origin: ALLOWED_ORIGIN,
      headers: { authorization: 'Basic notbearer' },
      body: { anonymous_id: 'abc', app_name: 'catune' },
    }),
  );
  assertEquals(res.status, 401);
});

// ── handleRequest: body size and field shapes ──────────────────────────────

/** A body as the client sends it, every field set. */
const FULL_BODY = {
  anonymous_id: '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b',
  app_name: 'catune',
  app_version: 'v2.26.0',
  screen_width: 1920,
  screen_height: 1080,
  user_agent_family: 'Chrome',
  referrer_domain: 'www.google.com',
};

const USER_ID = '11111111-1111-1111-1111-111111111111';
const SESSION_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CLIENT_IP = '203.0.113.7';

/** Calls the handler made to its dependencies, in order of arrival per kind. */
interface DepCalls {
  resolveUser: (string | null)[];
  lookupGeo: string[];
  insertSession: SessionRow[];
}

/**
 * Dependencies for `createHandler` that record their calls: a signed-in
 * anonymous caller, Germany / Berlin for every IP and an insert that returns
 * SESSION_ID, each replaceable through `over`.
 */
function fakeDeps(over: Partial<GeoSessionDeps> = {}): { deps: GeoSessionDeps; calls: DepCalls } {
  const calls: DepCalls = { resolveUser: [], lookupGeo: [], insertSession: [] };
  const base: GeoSessionDeps = {
    resolveUser: () => Promise.resolve({ id: USER_ID, isAnonymous: true }),
    lookupGeo: () => Promise.resolve({ countryCode: 'DE', regionName: 'Berlin' }),
    insertSession: () => Promise.resolve({ id: SESSION_ID }),
    ...over,
  };
  const deps: GeoSessionDeps = {
    resolveUser: (h) => {
      calls.resolveUser.push(h);
      return base.resolveUser(h);
    },
    lookupGeo: (ip) => {
      calls.lookupGeo.push(ip);
      return base.lookupGeo(ip);
    },
    insertSession: (row) => {
      calls.insertSession.push(row);
      return base.insertSession(row);
    },
  };
  return { deps, calls };
}

/** Run `fn` with console.error replaced; returns what was logged, one line per call. */
async function captureErrors(fn: () => Promise<void>): Promise<string[]> {
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  };
  try {
    await fn();
  } finally {
    console.error = original;
  }
  return logged;
}

Deno.test('POST with a body that is not a JSON object returns 400', async () => {
  for (const body of [null, [], 'text', 5, [FULL_BODY]]) {
    const res = await handleRequest(makeRequest('POST', { origin: ALLOWED_ORIGIN, body }));
    assertEquals(res.status, 400, JSON.stringify(body));
    assertStringIncludes((await responseJson(res)).error as string, 'JSON object');
  }
});

Deno.test('POST with a field of the wrong type, length or shape returns 400', async () => {
  const bad: [field: keyof typeof FULL_BODY, value: unknown][] = [
    ['anonymous_id', 'a'.repeat(65)],
    ['anonymous_id', 'x'.repeat(2000)],
    ['anonymous_id', 42],
    ['anonymous_id', { $ne: null }],
    ['anonymous_id', 'has space'],
    ['app_version', '1'.repeat(65)],
    ['app_version', 2.26],
    ['app_version', 'v1 beta'],
    ['app_version', ''],
    ['screen_width', 65536],
    ['screen_width', -1],
    ['screen_width', 1920.5],
    ['screen_width', '1920'],
    ['screen_height', 1e12],
    ['screen_height', true],
    ['user_agent_family', 'C'.repeat(33)],
    ['user_agent_family', 'Mozilla/5.0 (X11; Linux x86_64)'],
    ['user_agent_family', ['Chrome']],
    ['referrer_domain', 'd'.repeat(254)],
    ['referrer_domain', 'example.com/path?q=1'],
    ['referrer_domain', 'bad host'],
    ['referrer_domain', 7],
  ];
  const { deps, calls } = fakeDeps();
  const handler = createHandler(deps);
  for (const [field, value] of bad) {
    const res = await handler(
      makeRequest('POST', {
        origin: ALLOWED_ORIGIN,
        headers: { authorization: 'Bearer t', 'x-forwarded-for': CLIENT_IP },
        body: { ...FULL_BODY, [field]: value },
      }),
    );
    const label = `${field} = ${JSON.stringify(value).slice(0, 24)}`;
    assertEquals(res.status, 400, label);
    assertEquals((await responseJson(res)).error, `${field} is not valid`, label);
  }
  // A refused body reaches neither Auth, nor a geolocation service, nor the database.
  assertEquals(calls, { resolveUser: [], lookupGeo: [], insertSession: [] });
});

Deno.test('POST with the longest allowed value in every field is accepted', async () => {
  const { deps, calls } = fakeDeps();
  const body = {
    anonymous_id: 'a'.repeat(64),
    app_name: 'a'.repeat(32),
    app_version: 'fix/' + '1'.repeat(60),
    screen_width: 0,
    screen_height: 65535,
    user_agent_family: 'S' + ' '.repeat(31),
    referrer_domain: '[' + 'd'.repeat(251) + ']',
  };
  const res = await createHandler(deps)(
    makeRequest('POST', {
      origin: ALLOWED_ORIGIN,
      headers: { authorization: 'Bearer t' },
      body,
    }),
  );
  assertEquals(res.status, 200);
  assertEquals(calls.insertSession.length, 1);
  // The largest valid body is well under the cap.
  assertEquals(JSON.stringify(body).length < MAX_BODY_BYTES / 2, true);
});

Deno.test('POST with a body over the cap returns 413 and is not processed', async () => {
  const { deps, calls } = fakeDeps();
  const handler = createHandler(deps);
  // A body that never ends, 1 KiB per read; `pulled` counts the reads.
  let pulled = 0;
  const endlessBody = () =>
    new ReadableStream<Uint8Array>(
      {
        pull(c) {
          pulled++;
          c.enqueue(new Uint8Array(1024));
        },
      },
      { highWaterMark: 0 },
    );
  // Declared by Content-Length: refused without reading any of it.
  const declared = await handler(
    new Request('https://edge.local/geo-session', {
      method: 'POST',
      headers: {
        origin: ALLOWED_ORIGIN,
        authorization: 'Bearer t',
        'content-length': String(MAX_BODY_BYTES + 1),
      },
      body: endlessBody(),
    }),
  );
  assertEquals(declared.status, 413);
  assertEquals((await responseJson(declared)).error, 'request body too large');
  assertEquals(pulled, 0);
  // Not declared (chunked): the read stops once the cap is passed.
  const endless = endlessBody();
  const streamed = await handler(
    new Request('https://edge.local/geo-session', {
      method: 'POST',
      headers: { origin: ALLOWED_ORIGIN, authorization: 'Bearer t' },
      body: endless,
    }),
  );
  assertEquals(streamed.status, 413);
  assertEquals(pulled <= MAX_BODY_BYTES / 1024 + 4, true, `pulled ${pulled} chunks`);
  assertEquals(calls, { resolveUser: [], lookupGeo: [], insertSession: [] });
});

Deno.test('POST with a body just under the cap is read and parsed', async () => {
  const { deps } = fakeDeps();
  const padding = 'x'.repeat(MAX_BODY_BYTES - JSON.stringify({ ...FULL_BODY, padding: '' }).length);
  const text = JSON.stringify({ ...FULL_BODY, padding });
  assertEquals(text.length, MAX_BODY_BYTES);
  const res = await createHandler(deps)(
    new Request('https://edge.local/geo-session', {
      method: 'POST',
      headers: { origin: ALLOWED_ORIGIN, authorization: 'Bearer t' },
      body: text,
    }),
  );
  assertEquals(res.status, 200);
});

// ── createHandler: caller, geography, insert ───────────────────────────────

Deno.test('a caller Auth does not know gets 401 and no geolocation lookup', async () => {
  const { deps, calls } = fakeDeps({
    resolveUser: () => Promise.resolve({ id: null, isAnonymous: true }),
  });
  const res = await createHandler(deps)(
    makeRequest('POST', {
      origin: ALLOWED_ORIGIN,
      headers: { authorization: 'Bearer forged', 'x-forwarded-for': CLIENT_IP },
      body: FULL_BODY,
    }),
  );
  assertEquals(res.status, 401);
  assertEquals(calls.resolveUser, ['Bearer forged']);
  assertEquals(calls.lookupGeo, []);
  assertEquals(calls.insertSession, []);
});

Deno.test('a request without a token makes no outbound request at all', async () => {
  const fetched: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    fetched.push(String(input instanceof Request ? input.url : input));
    return Promise.reject(new Error('no network in this test'));
  }) as typeof fetch;
  try {
    const cases: Record<string, string>[] = [
      { 'x-forwarded-for': CLIENT_IP },
      { 'cf-connecting-ip': CLIENT_IP, authorization: 'Basic abc' },
    ];
    for (const headers of cases) {
      const res = await handleRequest(
        makeRequest('POST', { origin: ALLOWED_ORIGIN, headers, body: FULL_BODY }),
      );
      assertEquals(res.status, 401);
    }
  } finally {
    globalThis.fetch = original;
  }
  assertEquals(fetched, []);
});

Deno.test('a verified caller gets a session with the looked-up geography', async () => {
  const { deps, calls } = fakeDeps();
  const res = await createHandler(deps)(
    makeRequest('POST', {
      origin: ALLOWED_ORIGIN,
      headers: { authorization: 'Bearer t', 'x-forwarded-for': CLIENT_IP },
      body: {
        ...FULL_BODY,
        created_at: '2001-01-01',
        user_id: 'someone-else',
        is_anonymous: false,
      },
    }),
  );
  assertEquals(res.status, 200);
  assertEquals(await responseJson(res), { session_id: SESSION_ID });
  assertEquals(calls.lookupGeo, [CLIENT_IP]);
  // The row holds the validated fields and the server's own values; keys the
  // function does not know (created_at) and the caller's claims about itself
  // are not passed on.
  assertEquals(calls.insertSession, [
    {
      ...FULL_BODY,
      user_id: USER_ID,
      is_anonymous: true,
      country_code: 'DE',
      region: 'Berlin',
    },
  ]);
});

Deno.test('absent optional fields are stored as null', async () => {
  const { deps, calls } = fakeDeps();
  const res = await createHandler(deps)(
    makeRequest('POST', {
      origin: ALLOWED_ORIGIN,
      headers: { authorization: 'Bearer t' },
      body: { anonymous_id: 'abc', app_name: 'catune', app_version: null },
    }),
  );
  assertEquals(res.status, 200);
  assertEquals(calls.lookupGeo, []);
  assertEquals(calls.insertSession, [
    {
      anonymous_id: 'abc',
      app_name: 'catune',
      app_version: null,
      screen_width: null,
      screen_height: null,
      user_agent_family: null,
      referrer_domain: null,
      user_id: USER_ID,
      is_anonymous: true,
      country_code: null,
      region: null,
    },
  ]);
});

Deno.test(
  'a valid country header is used without a lookup; a malformed one is not stored',
  async () => {
    const run = async (headers: Record<string, string>) => {
      const { deps, calls } = fakeDeps();
      const res = await createHandler(deps)(
        makeRequest('POST', {
          origin: ALLOWED_ORIGIN,
          headers: { authorization: 'Bearer t', ...headers },
          body: FULL_BODY,
        }),
      );
      assertEquals(res.status, 200);
      const row = calls.insertSession[0];
      return { lookups: calls.lookupGeo.length, country: row.country_code, region: row.region };
    };
    assertEquals(await run({ 'cf-ipcountry': 'US', 'cf-region': 'California' }), {
      lookups: 0,
      country: 'US',
      region: 'California',
    });
    // Malformed headers: nothing of them is stored; the IP lookup decides.
    assertEquals(
      await run({
        'cf-ipcountry': 'x'.repeat(3000),
        'cf-region': 'y'.repeat(3000),
        'x-forwarded-for': CLIENT_IP,
      }),
      { lookups: 1, country: 'DE', region: 'Berlin' },
    );
    assertEquals(await run({ 'cf-ipcountry': 'usa', 'cf-region': 'California' }), {
      lookups: 0,
      country: null,
      region: null,
    });
  },
);

Deno.test('a database error is logged, and its text is not sent to the caller', async () => {
  const failures: InsertFailure[] = [
    {
      code: '23514',
      message:
        'new row for relation "analytics_sessions" violates check constraint "analytics_sessions_app_version_shape_check"',
    },
    { code: '42501', message: 'permission denied for table analytics_sessions' },
    { message: 'connection to server at "db.internal" (10.0.0.5), port 5432 failed' },
  ];
  for (const failure of failures) {
    const { deps } = fakeDeps({ insertSession: () => Promise.resolve({ error: failure }) });
    let res: Response | undefined;
    const logged = await captureErrors(async () => {
      res = await createHandler(deps)(
        makeRequest('POST', {
          origin: ALLOWED_ORIGIN,
          headers: { authorization: 'Bearer t' },
          body: FULL_BODY,
        }),
      );
    });
    assertEquals(res!.status, 500);
    assertEquals(await responseJson(res!), { error: 'could not record the session' });
    assertEquals(logged.length, 1);
    assertStringIncludes(logged[0], failure.message);
  }
});

Deno.test('an exception is logged, and its text is not sent to the caller', async () => {
  const { deps } = fakeDeps({
    insertSession: () => Promise.reject(new Error('fetch failed: https://ref.supabase.co/rest/v1')),
  });
  let res: Response | undefined;
  const logged = await captureErrors(async () => {
    res = await createHandler(deps)(
      makeRequest('POST', {
        origin: ALLOWED_ORIGIN,
        headers: { authorization: 'Bearer t' },
        body: FULL_BODY,
      }),
    );
  });
  assertEquals(res!.status, 500);
  assertEquals(await responseJson(res!), { error: 'internal error' });
  assertStringIncludes(logged.join('\n'), 'fetch failed');
});

Deno.test('the sessions-per-day cap of the database returns 429', async () => {
  const { deps } = fakeDeps({
    insertSession: () =>
      Promise.resolve({
        error: {
          code: '54000',
          message: `user ${USER_ID} exceeded 200 analytics sessions in 24 hours`,
        },
      }),
  });
  let res: Response | undefined;
  await captureErrors(async () => {
    res = await createHandler(deps)(
      makeRequest('POST', {
        origin: ALLOWED_ORIGIN,
        headers: { authorization: 'Bearer t' },
        body: FULL_BODY,
      }),
    );
  });
  assertEquals(res!.status, 429);
  assertEquals(await responseJson(res!), { error: 'too many sessions today' });
  assertEquals(res!.headers.get('Access-Control-Allow-Origin'), ALLOWED_ORIGIN);
});
