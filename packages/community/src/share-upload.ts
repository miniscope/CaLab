// Upload one file of a share straight to R2 with presigned URLs
// (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md, "Upload and
// download").
//
// A file up to 100 MiB is one PUT. A larger one is a multipart upload: the
// edge function fixes the part size, signs part URLs in batches, and reports
// the parts already stored so an upload resumes after a reload. Parts go up a
// few at a time, each retried with backoff, and the file is read one part
// slice at a time, never whole.
//
// In the browser every PUT goes through XMLHttpRequest, whose upload progress
// events give byte-level progress (fetch has none for request bodies); fetch
// is the fallback where XMLHttpRequest is missing, and tests inject either.

import {
  SHARE_MAX_PARTS_PER_CALL,
  ShareApiError,
  shareUploadComplete,
  shareUploadParts,
  shareUploadStart,
  type SharePresignedRequest,
  type UploadedPart,
} from './share-service.ts';

export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

/** The parts of XMLHttpRequest a PUT uses (tests pass a fake). */
export interface XhrLike {
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  getResponseHeader(name: string): string | null;
  send(body: Blob): void;
  abort(): void;
  readonly status: number;
  readonly upload: { onprogress: ((e: { loaded: number }) => void) | null };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  ontimeout: (() => void) | null;
  onabort: (() => void) | null;
}

export interface UploadShareFileOptions {
  /**
   * Bytes sent so far and the file size, called often (no throttling here).
   * `sentBytes` counts stored parts (resumed ones too) plus the bytes of the
   * requests in flight, so with XMLHttpRequest it moves byte by byte. It can
   * go down: a failed attempt takes back the bytes it had sent. It reaches
   * `totalBytes` once every byte is stored.
   */
  onProgress?: (sentBytes: number, totalBytes: number) => void;
  /** Aborting stops every request; a multipart upload can be resumed later. */
  signal?: AbortSignal;
  /** Parts in flight at once (default 4). */
  concurrency?: number;
  /** Retries per request after the first try (default 4). */
  retries?: number;
  /** First retry delay in ms, doubled each retry (default 1000). */
  backoffMs?: number;
  /**
   * Send PUTs with this fetch (no byte-level progress: a request counts when
   * it is done). Default: XMLHttpRequest when available, else the global fetch.
   */
  fetchFn?: FetchFn;
  /** For tests: make the XMLHttpRequest of each PUT (ignored when `fetchFn` is given). */
  xhrFactory?: () => XhrLike;
}

/** Re-sign a part URL this long before it expires. */
const URL_EXPIRY_MARGIN_MS = 5 * 60 * 1000;

/** Statuses that will not get better by sending the same bytes again. */
const PERMANENT_STATUSES = new Set([400, 404, 405, 411, 413]);

/**
 * Upload one declared file of a share that is still `uploading`. Resolves once
 * the object is stored (multipart: completed). Call `finishShare` after every
 * file of the share is up.
 */
export async function uploadShareFile(
  shareId: string,
  file: Blob & { name: string },
  opts: UploadShareFileOptions = {},
): Promise<void> {
  const ctx = makeContext(file, opts);
  throwIfAborted(ctx.signal);
  const start = await shareUploadStart(shareId, file.name);
  throwIfAborted(ctx.signal);
  if (start.mode === 'single') {
    await uploadSingle(ctx, start.request);
    return;
  }
  const parts = await uploadMultipart(ctx, shareId, start);
  throwIfAborted(ctx.signal);
  await shareUploadComplete(shareId, file.name, start.upload_id, parts);
}

// ---------------------------------------------------------------------------
// Shared plumbing
// ---------------------------------------------------------------------------

interface Context {
  file: Blob & { name: string };
  total: number;
  signal: AbortSignal | undefined;
  concurrency: number;
  retries: number;
  backoffMs: number;
  put: PutFn;
  onProgress: (sent: number, total: number) => void;
}

function makeContext(file: Blob & { name: string }, opts: UploadShareFileOptions): Context {
  return {
    file,
    total: file.size,
    signal: opts.signal,
    concurrency: Math.max(1, Math.floor(opts.concurrency ?? 4)),
    retries: Math.max(0, Math.floor(opts.retries ?? 4)),
    backoffMs: opts.backoffMs ?? 1000,
    put: defaultPut(opts),
    onProgress: opts.onProgress ?? (() => {}),
  };
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The upload was aborted', 'AbortError');
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortReason(signal);
}

/** Wait `ms`, or reject at once when `signal` aborts. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortReason(signal));
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal!));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Errors that trying the same request again cannot fix (or that were retried already). */
const finalErrors = new WeakSet<object>();
function final<E extends object>(err: E): E {
  finalErrors.add(err);
  return err;
}

type RetryCheck = (err: unknown) => boolean;

/** A failed PUT worth another try: network trouble, a 5xx, throttling or an expired URL. */
const retryablePut: RetryCheck = (err) =>
  !(typeof err === 'object' && err !== null && finalErrors.has(err)) &&
  !(err instanceof ShareApiError && err.status !== null && PERMANENT_STATUSES.has(err.status));

/** A failed edge function call worth another try: network trouble, a 5xx or throttling. */
const retryableCall: RetryCheck = (err) =>
  err instanceof ShareApiError &&
  (err.status === null || err.status >= 500 || err.status === 429 || err.status === 408);

// ---------------------------------------------------------------------------
// One PUT: XMLHttpRequest (byte progress) or fetch
// ---------------------------------------------------------------------------

interface PutInit {
  method: string;
  headers: Record<string, string>;
  body: Blob;
  signal: AbortSignal | undefined;
  /** Bytes of `body` sent so far (XMLHttpRequest only). */
  onBytes: (loaded: number) => void;
}

/** A finished request: its HTTP status and ETag header. Rejects on network errors and aborts. */
type PutFn = (url: string, init: PutInit) => Promise<{ status: number; etag: string | null }>;

function defaultPut(opts: UploadShareFileOptions): PutFn {
  if (opts.fetchFn) return fetchPut(opts.fetchFn);
  if (opts.xhrFactory) return xhrPut(opts.xhrFactory);
  if (typeof XMLHttpRequest !== 'undefined') {
    // XhrLike's progress handler takes only {loaded}; a real ProgressEvent has it.
    return xhrPut(() => new XMLHttpRequest() as unknown as XhrLike);
  }
  return fetchPut((input, init) => fetch(input, init));
}

function fetchPut(fetchFn: FetchFn): PutFn {
  return async (url, init) => {
    const res = await fetchFn(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal: init.signal,
    });
    return { status: res.status, etag: res.headers.get('etag') };
  };
}

function xhrPut(makeXhr: () => XhrLike): PutFn {
  return (url, init) =>
    new Promise((resolve, reject) => {
      const { signal } = init;
      if (signal?.aborted) return reject(abortReason(signal));
      const xhr = makeXhr();
      const onAbort = () => xhr.abort();
      const settle = (fn: () => void) => {
        signal?.removeEventListener('abort', onAbort);
        xhr.upload.onprogress = null;
        fn();
      };
      xhr.open(init.method, url);
      for (const [k, v] of Object.entries(init.headers)) xhr.setRequestHeader(k, v);
      // Set before send: progress listeners must exist when the upload starts.
      xhr.upload.onprogress = (e) => init.onBytes(e.loaded);
      xhr.onload = () =>
        settle(() => resolve({ status: xhr.status, etag: xhr.getResponseHeader('ETag') }));
      xhr.onerror = () => settle(() => reject(new TypeError('network error')));
      xhr.ontimeout = () => settle(() => reject(new TypeError('timed out')));
      xhr.onabort = () =>
        settle(() =>
          reject(signal ? abortReason(signal) : new DOMException('aborted', 'AbortError')),
        );
      signal?.addEventListener('abort', onAbort, { once: true });
      xhr.send(init.body);
    });
}

/**
 * Bytes stored plus the bytes of the requests in flight, reported through
 * `onProgress`. A request's bytes only grow while it runs; a failed one drops
 * them again, a finished one moves them to `stored`.
 */
class Progress {
  private stored: number;
  private readonly inFlight = new Map<number, number>();
  private last = -1;

  constructor(
    private readonly ctx: Context,
    stored: number,
  ) {
    this.stored = stored;
  }

  report(): void {
    let sent = this.stored;
    for (const b of this.inFlight.values()) sent += b;
    sent = Math.min(sent, this.ctx.total);
    if (sent === this.last) return;
    this.last = sent;
    this.ctx.onProgress(sent, this.ctx.total);
  }

  /** Bytes of request `key` (of `size` bytes) sent so far. */
  bytes(key: number, loaded: number, size: number): void {
    const now = Math.min(Math.max(loaded, 0), size);
    if (now <= (this.inFlight.get(key) ?? 0)) return;
    this.inFlight.set(key, now);
    this.report();
  }

  /** Request `key` failed: take its bytes back. */
  failed(key: number): void {
    if (this.inFlight.delete(key)) this.report();
  }

  /** Request `key` stored its `size` bytes. */
  done(key: number, size: number): void {
    this.inFlight.delete(key);
    this.stored += size;
    this.report();
  }
}

/**
 * Send `body` with a presigned request. `content-length` is signed into the
 * URL but is a forbidden header for fetch and XMLHttpRequest: the browser
 * sends the body's real length itself, which the signature checks, so it is
 * left out after checking it matches. Returns the ETag (null if unreadable).
 * The bytes sent go to `progress` under `key`; a failure takes them back.
 */
async function sendPresigned(
  ctx: Context,
  req: SharePresignedRequest,
  body: Blob,
  signal: AbortSignal | undefined,
  progress: Progress,
  key: number,
): Promise<string | null> {
  throwIfAborted(signal);
  const signed = req.headers['content-length'];
  if (signed !== undefined && Number(signed) !== body.size) {
    throw final(
      new ShareApiError(
        `${ctx.file.name}: ${body.size} bytes to send, the upload URL was signed for ${signed}`,
      ),
    );
  }
  const headers = Object.fromEntries(
    Object.entries(req.headers).filter(([k]) => k.toLowerCase() !== 'content-length'),
  );
  let res: { status: number; etag: string | null };
  try {
    res = await ctx.put(req.url, {
      method: req.method || 'PUT',
      headers,
      body,
      signal,
      onBytes: (loaded) => progress.bytes(key, loaded, body.size),
    });
  } catch (err) {
    progress.failed(key);
    if (signal?.aborted) throw abortReason(signal);
    throw new ShareApiError(
      `${ctx.file.name}: upload failed (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (res.status < 200 || res.status > 299) {
    progress.failed(key);
    throw new ShareApiError(`${ctx.file.name}: upload failed (${res.status})`, res.status);
  }
  return res.etag;
}

/** Run `attempt` with up to `ctx.retries` retries, doubling the delay each time. */
async function withRetry<T>(
  ctx: Context,
  signal: AbortSignal | undefined,
  retryable: RetryCheck,
  attempt: (tryIndex: number) => Promise<T>,
): Promise<T> {
  for (let i = 0; ; i++) {
    throwIfAborted(signal);
    try {
      return await attempt(i);
    } catch (err) {
      if (i >= ctx.retries || signal?.aborted || !retryable(err)) throw err;
      await sleep(ctx.backoffMs * 2 ** i, signal);
    }
  }
}

// ---------------------------------------------------------------------------
// Single PUT
// ---------------------------------------------------------------------------

async function uploadSingle(ctx: Context, request: SharePresignedRequest): Promise<void> {
  const progress = new Progress(ctx, 0);
  progress.report();
  // The one URL from upload_start is valid for an hour, plenty for ≤ 100 MiB.
  await withRetry(ctx, ctx.signal, retryablePut, () =>
    sendPresigned(ctx, request, ctx.file, ctx.signal, progress, 1),
  );
  progress.done(1, ctx.total);
}

// ---------------------------------------------------------------------------
// Multipart
// ---------------------------------------------------------------------------

interface CachedUrl {
  request: SharePresignedRequest;
  expiresAt: number;
}

async function uploadMultipart(
  ctx: Context,
  shareId: string,
  start: { upload_id: string; part_size: number; n_parts: number; done: UploadedPart[] },
): Promise<UploadedPart[]> {
  const { upload_id: uploadId, part_size: partSize, n_parts: nParts } = start;
  const name = ctx.file.name;
  if (!(partSize > 0) || nParts !== Math.ceil(ctx.total / partSize)) {
    throw new ShareApiError(
      `${name}: the file is ${ctx.total} bytes, which does not match the declared upload ` +
        `(${nParts} parts of ${partSize} bytes)`,
    );
  }
  const partBytes = (part: number) => Math.min(partSize, ctx.total - (part - 1) * partSize);

  // Resume: keep what R2 already holds and count it as sent.
  const etags = new Map<number, string>();
  for (const d of start.done) if (d.part >= 1 && d.part <= nParts) etags.set(d.part, d.etag);
  let resumed = 0;
  for (const part of etags.keys()) resumed += partBytes(part);
  const progress = new Progress(ctx, resumed);
  progress.report();

  const pending: number[] = [];
  for (let p = 1; p <= nParts; p++) if (!etags.has(p)) pending.push(p);

  // One failed part stops the others: `inner` aborts with the user's signal or
  // on the first error.
  const inner = new AbortController();
  const onOuterAbort = () => inner.abort(abortReason(ctx.signal!));
  if (ctx.signal?.aborted) onOuterAbort();
  ctx.signal?.addEventListener('abort', onOuterAbort, { once: true });

  const urls = new Map<number, CachedUrl>();
  const fresh = (part: number) => {
    const c = urls.get(part);
    return c !== undefined && c.expiresAt - URL_EXPIRY_MARGIN_MS > Date.now();
  };
  // Signing calls run one at a time, so parallel workers share one batch.
  let signing: Promise<unknown> = Promise.resolve();
  const urlFor = (part: number, resign: boolean): Promise<SharePresignedRequest> => {
    const run = signing.then(async () => {
      if (!resign && fresh(part)) return urls.get(part)!.request;
      // A first request signs this part and the next pending ones without a
      // URL; a re-sign (after a failed try) signs only this part.
      const batch = resign
        ? [part]
        : [part, ...pending.filter((p) => p > part && !etags.has(p) && !fresh(p))].slice(
            0,
            SHARE_MAX_PARTS_PER_CALL,
          );
      throwIfAborted(inner.signal);
      let requests;
      try {
        requests = await withRetry(ctx, inner.signal, retryableCall, () =>
          shareUploadParts(shareId, name, uploadId, batch),
        );
      } catch (err) {
        // Stop the parts queued behind this call before they ask again.
        inner.abort(err);
        throw err;
      }
      const now = Date.now();
      for (const r of requests) {
        urls.set(r.part, { request: r.request, expiresAt: now + r.request.expires_in * 1000 });
      }
      const got = urls.get(part);
      if (!got) throw new ShareApiError(`${name}: no upload URL for part ${part}`);
      return got.request;
    });
    signing = run.catch(() => {});
    return run;
  };

  const uploadPart = async (part: number): Promise<void> => {
    const from = (part - 1) * partSize;
    const body = ctx.file.slice(from, from + partBytes(part));
    const etag = await withRetry(ctx, inner.signal, retryablePut, async (tryIndex) => {
      // Signing has retries of its own; a signing error ends this part.
      const req = await urlFor(part, tryIndex > 0).catch((err: unknown) => {
        throw typeof err === 'object' && err !== null ? final(err) : err;
      });
      return sendPresigned(ctx, req, body, inner.signal, progress, part);
    });
    if (!etag) {
      progress.failed(part);
      throw new ShareApiError(
        `${name}: part ${part} was stored but its ETag is not readable (CORS must expose ETag)`,
      );
    }
    etags.set(part, etag);
    urls.delete(part);
    progress.done(part, partBytes(part));
  };

  let next = 0;
  let firstError: unknown = null;
  const worker = async () => {
    while (next < pending.length && !inner.signal.aborted) {
      const part = pending[next++];
      try {
        await uploadPart(part);
      } catch (err) {
        if (firstError === null) firstError = err;
        inner.abort(err);
      }
    }
  };
  try {
    await Promise.all(
      Array.from({ length: Math.min(ctx.concurrency, pending.length) }, () => worker()),
    );
  } finally {
    ctx.signal?.removeEventListener('abort', onOuterAbort);
  }
  throwIfAborted(ctx.signal);
  if (firstError !== null) throw firstError;

  return [...etags].map(([part, etag]) => ({ part, etag })).sort((a, b) => a.part - b.part);
}
