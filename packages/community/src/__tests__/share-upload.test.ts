import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SharePresignedRequest, UploadStart, UploadedPart } from '../share-service.ts';

const shareUploadStart = vi.fn<(shareId: string, name: string) => Promise<UploadStart>>();
const shareUploadParts =
  vi.fn<(shareId: string, name: string, uploadId: string, parts: number[]) => Promise<unknown>>();
const shareUploadComplete =
  vi.fn<
    (shareId: string, name: string, uploadId: string, parts: UploadedPart[]) => Promise<void>
  >();

vi.mock('../share-service.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../share-service.ts')>()),
  shareUploadStart: (...a: Parameters<typeof shareUploadStart>) => shareUploadStart(...a),
  shareUploadParts: (...a: Parameters<typeof shareUploadParts>) => shareUploadParts(...a),
  shareUploadComplete: (...a: Parameters<typeof shareUploadComplete>) => shareUploadComplete(...a),
}));

import { ShareApiError } from '../share-service.ts';
import { uploadShareFile, type FetchFn, type XhrLike } from '../share-upload.ts';

const NAME = 'rec.avi';

function makeFile(size: number): File {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = i % 251;
  return new File([bytes], NAME);
}

function req(url: string, bytes: number, expiresIn = 3600): SharePresignedRequest {
  return {
    url,
    method: 'PUT',
    headers: { 'content-length': String(bytes), 'x-amz-meta-test': '1' },
    expires_in: expiresIn,
  };
}

/** upload_parts signs `https://r2/part-<n>` for each part, sized from the start answer. */
function signParts(total: number, partSize: number, expiresIn = 3600) {
  shareUploadParts.mockImplementation(async (_s, _n, _u, parts) =>
    parts.map((part) => ({
      part,
      request: req(
        `https://r2/part-${part}`,
        Math.min(partSize, total - (part - 1) * partSize),
        expiresIn,
      ),
    })),
  );
}

interface Put {
  url: string;
  method: string;
  headers: Record<string, string>;
  bytes: Uint8Array;
}

/** A fake R2: stores every PUT, answers with an ETag; `fail` can veto an attempt. */
function fakeR2(fail?: (url: string, attempt: number) => Response | Error | null) {
  const puts: Put[] = [];
  const attempts = new Map<string, number>();
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchFn: FetchFn = async (url, init) => {
    const n = (attempts.get(url) ?? 0) + 1;
    attempts.set(url, n);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise((r) => setTimeout(r, 1));
      if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      const veto = fail?.(url, n);
      if (veto instanceof Error) throw veto;
      if (veto) return veto;
      const bytes = new Uint8Array(await (init.body as Blob).arrayBuffer());
      puts.push({
        url,
        method: init.method!,
        headers: init.headers as Record<string, string>,
        bytes,
      });
      return new Response(null, {
        status: 200,
        headers: { etag: `"etag-${url.split('/').pop()}"` },
      });
    } finally {
      inFlight--;
    }
  };
  return { fetchFn, puts, attempts, maxInFlight: () => maxInFlight };
}

beforeEach(() => {
  shareUploadStart.mockReset();
  shareUploadParts.mockReset();
  shareUploadComplete.mockReset().mockResolvedValue(undefined);
});

const PART = 64 * 1024 * 1024;

/** upload_start of a small file: one part, its URL (signed for `signed` bytes) inline. */
function onePart(size: number, expiresIn = 900, signed = size): UploadStart {
  return {
    mode: 'multipart',
    upload_id: 'U',
    part_size: PART,
    n_parts: Math.ceil(size / PART),
    done: [],
    requests: [{ part: 1, request: req('https://r2/part-1', signed, expiresIn) }],
  };
}

describe('small and empty files (one part, no part)', () => {
  it('sends a small file as one part with the URL from upload_start, then completes', async () => {
    const file = makeFile(10);
    shareUploadStart.mockResolvedValue(onePart(10));
    const r2 = fakeR2();
    const progress: [number, number][] = [];
    await uploadShareFile('S', file, {
      fetchFn: r2.fetchFn,
      onProgress: (s, t) => progress.push([s, t]),
    });
    expect(shareUploadStart).toHaveBeenCalledWith('S', NAME);
    expect(shareUploadParts).not.toHaveBeenCalled();
    expect(r2.puts).toHaveLength(1);
    expect(r2.puts[0].url).toBe('https://r2/part-1');
    expect(r2.puts[0].method).toBe('PUT');
    expect(r2.puts[0].headers).toEqual({ 'x-amz-meta-test': '1' });
    expect(r2.puts[0].bytes).toEqual(new Uint8Array(await file.arrayBuffer()));
    expect(progress).toEqual([
      [0, 10],
      [10, 10],
    ]);
    expect(shareUploadComplete).toHaveBeenCalledWith('S', NAME, 'U', [
      { part: 1, etag: '"etag-part-1"' },
    ]);
  });

  it('refuses a file whose size differs from the signed length', async () => {
    shareUploadStart.mockResolvedValue(onePart(10, 900, 11));
    const r2 = fakeR2();
    await expect(uploadShareFile('S', makeFile(10), { fetchFn: r2.fetchFn })).rejects.toThrow(
      /signed for 11/,
    );
    expect(r2.attempts.size).toBe(0);
    expect(shareUploadComplete).not.toHaveBeenCalled();
  });

  it('retries a failed PUT with a freshly signed URL', async () => {
    shareUploadStart.mockResolvedValue(onePart(10));
    signParts(10, PART, 900);
    const r2 = fakeR2((_u, n) => (n === 1 ? new TypeError('network down') : null));
    await uploadShareFile('S', makeFile(10), { fetchFn: r2.fetchFn, backoffMs: 0 });
    expect(shareUploadParts.mock.calls.map((c) => c[3])).toEqual([[1]]);
    expect(r2.attempts.get('https://r2/part-1')).toBe(2);
    expect(r2.puts).toHaveLength(1);
    expect(shareUploadComplete).toHaveBeenCalledTimes(1);
  });

  it('re-signs an inline URL that is close to expiry before using it', async () => {
    shareUploadStart.mockResolvedValue(onePart(10, 60));
    signParts(10, PART, 900);
    const r2 = fakeR2();
    await uploadShareFile('S', makeFile(10), { fetchFn: r2.fetchFn });
    expect(shareUploadParts.mock.calls.map((c) => c[3])).toEqual([[1]]);
    expect(r2.puts).toHaveLength(1);
  });

  it('uses a 15-minute URL as is', async () => {
    shareUploadStart.mockResolvedValue(onePart(10, 15 * 60));
    const r2 = fakeR2();
    await uploadShareFile('S', makeFile(10), { fetchFn: r2.fetchFn });
    expect(shareUploadParts).not.toHaveBeenCalled();
  });

  it('an empty file sends nothing and completes the stored upload', async () => {
    shareUploadStart.mockResolvedValue({
      mode: 'multipart',
      upload_id: 'stored',
      part_size: PART,
      n_parts: 0,
      done: [],
      requests: [],
    });
    const r2 = fakeR2();
    await uploadShareFile('S', makeFile(0), { fetchFn: r2.fetchFn });
    expect(r2.attempts.size).toBe(0);
    expect(shareUploadParts).not.toHaveBeenCalled();
    expect(shareUploadComplete).toHaveBeenCalledWith('S', NAME, 'stored', []);
  });
});

describe('multipart', () => {
  const multipart = (size: number, partSize: number, done: UploadedPart[] = []): UploadStart => ({
    mode: 'multipart',
    upload_id: 'U',
    part_size: partSize,
    n_parts: Math.ceil(size / partSize),
    done,
  });

  it('uploads every part as a slice and completes with the sorted ETags', async () => {
    const file = makeFile(10);
    shareUploadStart.mockResolvedValue(multipart(10, 4));
    signParts(10, 4);
    const r2 = fakeR2();
    const progress: number[] = [];
    await uploadShareFile('S', file, {
      fetchFn: r2.fetchFn,
      onProgress: (s, t) => {
        expect(t).toBe(10);
        progress.push(s);
      },
    });
    expect(shareUploadParts.mock.calls).toEqual([['S', NAME, 'U', [1, 2, 3]]]);
    const all = new Uint8Array(await file.arrayBuffer());
    const byUrl = Object.fromEntries(r2.puts.map((p) => [p.url, p.bytes]));
    expect(byUrl['https://r2/part-1']).toEqual(all.slice(0, 4));
    expect(byUrl['https://r2/part-2']).toEqual(all.slice(4, 8));
    expect(byUrl['https://r2/part-3']).toEqual(all.slice(8, 10));
    expect(r2.puts.every((p) => !('content-length' in p.headers))).toBe(true);
    expect(shareUploadComplete).toHaveBeenCalledWith('S', NAME, 'U', [
      { part: 1, etag: '"etag-part-1"' },
      { part: 2, etag: '"etag-part-2"' },
      { part: 3, etag: '"etag-part-3"' },
    ]);
    expect(progress[0]).toBe(0);
    expect(progress.at(-1)).toBe(10);
    expect([...progress].sort((a, b) => a - b)).toEqual(progress);
  });

  it('resumes: skips stored parts, counts them as sent, keeps their ETags', async () => {
    shareUploadStart.mockResolvedValue(multipart(10, 4, [{ part: 1, etag: '"old-1"' }]));
    signParts(10, 4);
    const r2 = fakeR2();
    const progress: number[] = [];
    await uploadShareFile('S', makeFile(10), {
      fetchFn: r2.fetchFn,
      onProgress: (s) => progress.push(s),
    });
    expect(shareUploadParts.mock.calls).toEqual([['S', NAME, 'U', [2, 3]]]);
    expect(r2.puts.map((p) => p.url).sort()).toEqual(['https://r2/part-2', 'https://r2/part-3']);
    expect(progress[0]).toBe(4);
    expect(progress.at(-1)).toBe(10);
    expect(shareUploadComplete.mock.calls[0][3]).toEqual([
      { part: 1, etag: '"old-1"' },
      { part: 2, etag: '"etag-part-2"' },
      { part: 3, etag: '"etag-part-3"' },
    ]);
  });

  it('completes without PUTs when every part is already stored', async () => {
    shareUploadStart.mockResolvedValue(
      multipart(8, 4, [
        { part: 2, etag: '"b"' },
        { part: 1, etag: '"a"' },
      ]),
    );
    const r2 = fakeR2();
    await uploadShareFile('S', makeFile(8), { fetchFn: r2.fetchFn });
    expect(shareUploadParts).not.toHaveBeenCalled();
    expect(shareUploadComplete.mock.calls[0][3]).toEqual([
      { part: 1, etag: '"a"' },
      { part: 2, etag: '"b"' },
    ]);
  });

  it('retries a failed part with a freshly signed URL, then succeeds', async () => {
    shareUploadStart.mockResolvedValue(multipart(10, 4));
    signParts(10, 4);
    const r2 = fakeR2((url, n) =>
      url.endsWith('part-2') && n <= 2 ? new Response(null, { status: 503 }) : null,
    );
    await uploadShareFile('S', makeFile(10), { fetchFn: r2.fetchFn, backoffMs: 0 });
    expect(r2.attempts.get('https://r2/part-2')).toBe(3);
    expect(shareUploadParts.mock.calls.map((c) => c[3])).toEqual([[1, 2, 3], [2], [2]]);
    expect(shareUploadComplete).toHaveBeenCalledOnce();
  });

  it('gives up after the retries and does not complete', async () => {
    shareUploadStart.mockResolvedValue(multipart(10, 4));
    signParts(10, 4);
    const r2 = fakeR2((url) =>
      url.endsWith('part-2') ? new Response(null, { status: 500 }) : null,
    );
    const err = await uploadShareFile('S', makeFile(10), {
      fetchFn: r2.fetchFn,
      backoffMs: 0,
      retries: 2,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ShareApiError);
    expect((err as ShareApiError).status).toBe(500);
    expect(r2.attempts.get('https://r2/part-2')).toBe(3);
    expect(shareUploadComplete).not.toHaveBeenCalled();
  });

  it('does not retry a permanent error', async () => {
    shareUploadStart.mockResolvedValue(multipart(10, 4));
    signParts(10, 4);
    const r2 = fakeR2((url) =>
      url.endsWith('part-1') ? new Response(null, { status: 400 }) : null,
    );
    await expect(
      uploadShareFile('S', makeFile(10), { fetchFn: r2.fetchFn, backoffMs: 0 }),
    ).rejects.toMatchObject({ status: 400 });
    expect(r2.attempts.get('https://r2/part-1')).toBe(1);
  });

  it('does not retry the PUT when signing fails', async () => {
    shareUploadStart.mockResolvedValue(multipart(10, 4));
    shareUploadParts.mockRejectedValue(new ShareApiError('not yours', 403));
    const r2 = fakeR2();
    await expect(
      uploadShareFile('S', makeFile(10), { fetchFn: r2.fetchFn, backoffMs: 0 }),
    ).rejects.toThrow('not yours');
    expect(shareUploadParts).toHaveBeenCalledOnce();
    expect(r2.attempts.size).toBe(0);
  });

  it('signs URLs in batches of at most 100 parts', async () => {
    const size = 250;
    shareUploadStart.mockResolvedValue(multipart(size, 1));
    signParts(size, 1);
    const r2 = fakeR2();
    await uploadShareFile('S', makeFile(size), { fetchFn: r2.fetchFn });
    const batches = shareUploadParts.mock.calls.map((c) => c[3]);
    expect(batches.map((b) => b.length)).toEqual([100, 100, 50]);
    expect(batches.flat()).toEqual(Array.from({ length: size }, (_, i) => i + 1));
    const parts = shareUploadComplete.mock.calls[0][3];
    expect(parts).toHaveLength(size);
    expect(parts.map((p) => p.part)).toEqual(Array.from({ length: size }, (_, i) => i + 1));
  });

  it('re-signs URLs that are close to expiry', async () => {
    shareUploadStart.mockResolvedValue(multipart(10, 4));
    signParts(10, 4, 60);
    const r2 = fakeR2();
    await uploadShareFile('S', makeFile(10), { fetchFn: r2.fetchFn, concurrency: 1 });
    expect(shareUploadParts.mock.calls.map((c) => c[3])).toEqual([[1, 2, 3], [2, 3], [3]]);
  });

  it('keeps at most `concurrency` parts in flight', async () => {
    shareUploadStart.mockResolvedValue(multipart(40, 1));
    signParts(40, 1);
    const r2 = fakeR2();
    await uploadShareFile('S', makeFile(40), { fetchFn: r2.fetchFn, concurrency: 3 });
    expect(r2.maxInFlight()).toBe(3);
    expect(r2.puts).toHaveLength(40);
  });

  it('fails clearly without a readable ETag', async () => {
    shareUploadStart.mockResolvedValue(multipart(10, 4));
    signParts(10, 4);
    const r2 = fakeR2(() => new Response(null, { status: 200 }));
    await expect(uploadShareFile('S', makeFile(10), { fetchFn: r2.fetchFn })).rejects.toThrow(
      /ETag/,
    );
    expect(shareUploadComplete).not.toHaveBeenCalled();
  });

  it('refuses a file that does not match the declared parts', async () => {
    shareUploadStart.mockResolvedValue(multipart(20, 4));
    await expect(uploadShareFile('S', makeFile(10), { fetchFn: fakeR2().fetchFn })).rejects.toThrow(
      /does not match/,
    );
    expect(shareUploadParts).not.toHaveBeenCalled();
  });
});

describe('abort', () => {
  it('does nothing when already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(
      uploadShareFile('S', makeFile(10), { signal: ac.signal, fetchFn: fakeR2().fetchFn }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(shareUploadStart).not.toHaveBeenCalled();
  });

  it('stops in-flight parts and does not complete', async () => {
    shareUploadStart.mockResolvedValue(multipart4(40));
    signParts(40, 4);
    const ac = new AbortController();
    let started = 0;
    const fetchFn: FetchFn = (_url, init) =>
      new Promise((_resolve, reject) => {
        if (++started === 2) queueMicrotask(() => ac.abort());
        init.signal!.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    await expect(
      uploadShareFile('S', makeFile(40), { signal: ac.signal, fetchFn, backoffMs: 0 }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(started).toBeLessThanOrEqual(4);
    expect(shareUploadComplete).not.toHaveBeenCalled();
  });

  it('interrupts a retry backoff', async () => {
    shareUploadStart.mockResolvedValue(multipart4(8));
    signParts(8, 4);
    const ac = new AbortController();
    const r2 = fakeR2(() => {
      setTimeout(() => ac.abort(), 5);
      return new Response(null, { status: 503 });
    });
    const t0 = Date.now();
    await expect(
      uploadShareFile('S', makeFile(8), {
        signal: ac.signal,
        fetchFn: r2.fetchFn,
        backoffMs: 60_000,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - t0).toBeLessThan(5_000);
  });
});

function multipart4(size: number): UploadStart {
  return {
    mode: 'multipart',
    upload_id: 'U',
    part_size: 4,
    n_parts: Math.ceil(size / 4),
    done: [],
  };
}

// ── XMLHttpRequest: byte-level progress ────────────────────────────────────

interface XhrSend {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Blob;
}

/**
 * A fake XMLHttpRequest. Each send reports progress in `steps` chunks, then
 * loads with status 200 and an ETag; `fail(url, attempt)` can make an attempt
 * error out halfway ('error'), answer another status, or load without ETag.
 */
function fakeXhr(
  opts: {
    steps?: number;
    fail?: (url: string, attempt: number) => 'error' | 'no-etag' | number | null;
  } = {},
) {
  const sends: XhrSend[] = [];
  const attempts = new Map<string, number>();
  const aborted: string[] = [];
  const steps = opts.steps ?? 4;

  class FakeXhr implements XhrLike {
    status = 0;
    upload: XhrLike['upload'] = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    onabort: (() => void) | null = null;
    private method = '';
    private url = '';
    private headers: Record<string, string> = {};
    private etag: string | null = null;
    private done = false;

    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }
    getResponseHeader(name: string) {
      return name.toLowerCase() === 'etag' ? this.etag : null;
    }
    abort() {
      if (this.done) return;
      this.done = true;
      aborted.push(this.url);
      queueMicrotask(() => this.onabort?.());
    }
    send(body: Blob) {
      const n = (attempts.get(this.url) ?? 0) + 1;
      attempts.set(this.url, n);
      sends.push({ method: this.method, url: this.url, headers: this.headers, body });
      const outcome = opts.fail?.(this.url, n) ?? null;
      void (async () => {
        for (let i = 1; i <= steps; i++) {
          await new Promise((r) => setTimeout(r, 0));
          if (this.done) return;
          // Halfway, an 'error' attempt drops the connection.
          if (outcome === 'error' && i > steps / 2) {
            this.done = true;
            this.onerror?.();
            return;
          }
          this.upload.onprogress?.({ loaded: Math.round((body.size * i) / steps) });
        }
        await new Promise((r) => setTimeout(r, 0));
        if (this.done) return;
        this.done = true;
        this.status = typeof outcome === 'number' ? outcome : 200;
        this.etag = outcome === 'no-etag' ? null : `"x-${this.url.split('/').pop()}"`;
        this.onload?.();
      })();
    }
  }
  return { FakeXhr, xhrFactory: () => new FakeXhr(), sends, attempts, aborted };
}

describe('XMLHttpRequest uploads', () => {
  it('one part: byte-level progress, signed headers minus content-length', async () => {
    const file = makeFile(100);
    shareUploadStart.mockResolvedValue(onePart(100));
    const x = fakeXhr({ steps: 4 });
    const progress: [number, number][] = [];
    await uploadShareFile('S', file, {
      xhrFactory: x.xhrFactory,
      onProgress: (s, t) => progress.push([s, t]),
    });
    expect(x.sends).toHaveLength(1);
    expect(x.sends[0].method).toBe('PUT');
    expect(x.sends[0].headers).toEqual({ 'x-amz-meta-test': '1' });
    expect(x.sends[0].body.size).toBe(100);
    expect(progress.map(([s]) => s)).toEqual([0, 25, 50, 75, 100]);
    expect(progress.every(([, t]) => t === 100)).toBe(true);
  });

  it('multipart: counts in-flight bytes, takes back a failed attempt, ends at the size', async () => {
    const size = 40;
    shareUploadStart.mockResolvedValue(multipart4(size));
    signParts(size, 4);
    // The first try of part 2 dies halfway; its retry succeeds.
    const x = fakeXhr({
      steps: 4,
      fail: (url, n) => (url.endsWith('/part-2') && n === 1 ? 'error' : null),
    });
    const sent: number[] = [];
    await uploadShareFile('S', makeFile(size), {
      xhrFactory: x.xhrFactory,
      concurrency: 2,
      backoffMs: 0,
      onProgress: (s, t) => {
        expect(t).toBe(size);
        sent.push(s);
      },
    });
    expect(x.attempts.get('https://r2/part-2')).toBe(2);
    expect(sent.at(-1)).toBe(size);
    expect(Math.max(...sent)).toBe(size);
    // Byte-level: values that are not whole parts show up.
    expect(sent.some((s) => s % 4 !== 0)).toBe(true);
    // The failed attempt is taken back once: progress goes down exactly there.
    const drops = sent.filter((s, i) => i > 0 && s < sent[i - 1]);
    expect(drops).toHaveLength(1);
    expect(shareUploadComplete).toHaveBeenCalledWith(
      'S',
      NAME,
      'U',
      Array.from({ length: 10 }, (_, i) => ({ part: i + 1, etag: `"x-part-${i + 1}"` })),
    );
  });

  it('abort calls xhr.abort and rejects with AbortError', async () => {
    shareUploadStart.mockResolvedValue(multipart4(40));
    signParts(40, 4);
    const x = fakeXhr({ steps: 50 });
    const ac = new AbortController();
    const p = uploadShareFile('S', makeFile(40), {
      xhrFactory: x.xhrFactory,
      signal: ac.signal,
      onProgress: (s) => {
        if (s > 0 && !ac.signal.aborted) ac.abort();
      },
    });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(x.aborted.length).toBeGreaterThan(0);
    expect(shareUploadComplete).not.toHaveBeenCalled();
  });

  it('fails clearly without a readable ETag', async () => {
    shareUploadStart.mockResolvedValue(multipart4(8));
    signParts(8, 4);
    const x = fakeXhr({ fail: () => 'no-etag' });
    await expect(uploadShareFile('S', makeFile(8), { xhrFactory: x.xhrFactory })).rejects.toThrow(
      /ETag/,
    );
    expect(shareUploadComplete).not.toHaveBeenCalled();
  });

  it('does not retry a permanent HTTP status', async () => {
    shareUploadStart.mockResolvedValue(onePart(10));
    const x = fakeXhr({ fail: () => 403 });
    const err = await uploadShareFile('S', makeFile(10), {
      xhrFactory: x.xhrFactory,
      retries: 0,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ShareApiError);
    expect((err as ShareApiError).status).toBe(403);
  });
});

describe('transport choice', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the global XMLHttpRequest when there is one', async () => {
    shareUploadStart.mockResolvedValue(onePart(10));
    const x = fakeXhr();
    const fetchSpy = vi.fn();
    vi.stubGlobal('XMLHttpRequest', x.FakeXhr);
    vi.stubGlobal('fetch', fetchSpy);
    await uploadShareFile('S', makeFile(10));
    expect(x.sends).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back to the global fetch without XMLHttpRequest', async () => {
    shareUploadStart.mockResolvedValue(onePart(10));
    const r2 = fakeR2();
    vi.stubGlobal('XMLHttpRequest', undefined);
    vi.stubGlobal('fetch', r2.fetchFn);
    const progress: number[] = [];
    await uploadShareFile('S', makeFile(10), { onProgress: (s) => progress.push(s) });
    expect(r2.puts).toHaveLength(1);
    expect(progress).toEqual([0, 10]);
  });
});
