/**
 * A fake HTTP host for `fetch`: serves byte ranges of in-memory files as a
 * static server with `Range` support does, and can be told to misbehave.
 */

/** How the host answers one request (default: a correct 206). */
export type Fault =
  | { kind: 'network' }
  | { kind: 'status'; status: number }
  /** A 206 whose body is only the first `bytes` of the range. */
  | { kind: 'short'; bytes: number }
  /** Ignore the Range header: 200 with the whole file. */
  | { kind: 'ignore-range' };

export interface FakeHost {
  fetch: typeof fetch;
  /** Every request: its URL and the Range header sent. */
  requests: { url: string; range: string | null }[];
  /** Faults for the next requests, consumed in order. */
  faults: Fault[];
}

/** A host serving `files` (URL -> bytes). Unknown URLs answer 404. */
export function fakeHost(files: Record<string, Uint8Array | string>): FakeHost {
  const bytes = new Map<string, Uint8Array>(
    Object.entries(files).map(([u, d]) => [
      u,
      typeof d === 'string' ? new TextEncoder().encode(d) : d,
    ]),
  );
  const host: FakeHost = {
    requests: [],
    faults: [],
    fetch: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const range = new Headers(init?.headers).get('Range');
      host.requests.push({ url, range });
      const fault = host.faults.shift();
      if (fault?.kind === 'network') throw new TypeError('Failed to fetch');
      if (fault?.kind === 'status') return new Response(null, { status: fault.status });
      const data = bytes.get(url);
      if (!data) return new Response(null, { status: 404 });
      const m = range ? /^bytes=(\d+)-(\d+)$/.exec(range) : null;
      if (!m || fault?.kind === 'ignore-range') return new Response(data.slice(), { status: 200 });
      const start = Number(m[1]);
      const end = Math.min(Number(m[2]), data.length - 1);
      if (start >= data.length) return new Response(null, { status: 416 });
      let body = data.slice(start, end + 1);
      if (fault?.kind === 'short') body = body.slice(0, fault.bytes);
      return new Response(body, { status: 206 });
    },
  };
  return host;
}

/** `n` bytes where byte i is `i % 251` (a prime, so ranges are easy to tell apart). */
export function pattern(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = i % 251;
  return out;
}
