// Upload one file of a share straight to R2 with presigned URLs
// (docs/superpowers/specs/2026-12-08-calab-data-storage-design.md, "Upload and
// download").
//
// A file up to 100 MiB is one PUT. A larger one is a multipart upload: the
// edge function fixes the part size, signs part URLs in batches, and reports
// the parts already stored so an upload resumes after a reload. Parts go up a
// few at a time, each retried with backoff, and the file is read one part
// slice at a time, never whole.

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

export interface UploadShareFileOptions {
  /** Bytes stored so far (resumed parts count as stored) and the file size. */
  onProgress?: (sentBytes: number, totalBytes: number) => void;
  /** Aborting stops every request; a multipart upload can be resumed later. */
  signal?: AbortSignal;
  /** Parts in flight at once (default 4). */
  concurrency?: number;
  /** Retries per request after the first try (default 4). */
  retries?: number;
  /** First retry delay in ms, doubled each retry (default 1000). */
  backoffMs?: number;
  /** For tests; defaults to the global fetch. */
  fetchFn?: FetchFn;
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
  fetchFn: FetchFn;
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
    fetchFn: opts.fetchFn ?? ((input, init) => fetch(input, init)),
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

/**
 * Send `body` with a presigned request. `content-length` is signed into the
 * URL but is a forbidden header for `fetch`: the browser sends the body's real
 * length itself, which the signature checks, so it is left out after checking
 * it matches. Returns the response (ok).
 */
async function sendPresigned(
  ctx: Context,
  req: SharePresignedRequest,
  body: Blob,
  signal: AbortSignal | undefined,
): Promise<Response> {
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
  let res: Response;
  try {
    res = await ctx.fetchFn(req.url, { method: req.method || 'PUT', headers, body, signal });
  } catch (err) {
    if (signal?.aborted) throw abortReason(signal);
    throw new ShareApiError(
      `${ctx.file.name}: upload failed (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (!res.ok)
    throw new ShareApiError(`${ctx.file.name}: upload failed (${res.status})`, res.status);
  return res;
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
  ctx.onProgress(0, ctx.total);
  // The one URL from upload_start is valid for an hour, plenty for ≤ 100 MiB.
  await withRetry(ctx, ctx.signal, retryablePut, () =>
    sendPresigned(ctx, request, ctx.file, ctx.signal),
  );
  ctx.onProgress(ctx.total, ctx.total);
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
  let sent = 0;
  for (const part of etags.keys()) sent += partBytes(part);
  ctx.onProgress(sent, ctx.total);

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
    const res = await withRetry(ctx, inner.signal, retryablePut, async (tryIndex) => {
      // Signing has retries of its own; a signing error ends this part.
      const req = await urlFor(part, tryIndex > 0).catch((err: unknown) => {
        throw typeof err === 'object' && err !== null ? final(err) : err;
      });
      return sendPresigned(ctx, req, body, inner.signal);
    });
    const etag = res.headers.get('etag');
    if (!etag) {
      throw new ShareApiError(
        `${name}: part ${part} was stored but its ETag is not readable (CORS must expose ETag)`,
      );
    }
    etags.set(part, etag);
    urls.delete(part);
    sent += partBytes(part);
    ctx.onProgress(sent, ctx.total);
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
