/**
 * Byte ranges of one hosted file, read with HTTP `Range` requests.
 *
 * The host must answer `Range: bytes=a-b` with 206 and allow the `Range`
 * request header over CORS. `Content-Range` is not read (CORS does not expose
 * it by default): the body's length is the authority, and a body shorter than
 * asked for is completed with further requests.
 *
 * Small reads (idx1, sidecars, single frames) fetch at least `minFetchBytes`
 * from their start and keep the block for the reads that follow. A small read
 * at byte 0 is a file's header and fetches just what it asks for: opening a
 * recording reads the header of every file, and the block would multiply what
 * that downloads by the number of files. Large reads
 * that continue where the last one ended keep the next ranges of the same
 * length in flight, up to `readAheadBytes` ahead, so a host with a long time to
 * first byte still streams. Both live in one cache bounded by `cacheBytes`.
 *
 * Requests bypass the browser's HTTP cache (`cache: 'no-store'`): this cache
 * holds what is reused, and Chrome makes concurrent requests for one URL wait
 * on its cache entry, which stalls the read-ahead.
 *
 * When the URL redirects (Hugging Face sends each request to a signed CDN
 * address), later requests go to the address it redirected to; when that fails
 * (signed addresses expire), the request is sent to the URL again.
 */
import { errMsg } from './errors.ts';

/** Reads below this size fetch this much from their start (except at byte 0), bytes. */
export const MIN_FETCH_BYTES = 1 << 20;
/** Bytes of fetched blocks and read-aheads kept per file. */
export const RANGE_CACHE_BYTES = 64 << 20;
/** How far sequential reading is read ahead, bytes (at most half the cache). */
export const READ_AHEAD_BYTES = 32 << 20;
/** Retries of a request that failed on the network or with a 5xx. */
export const RANGE_RETRIES = 2;
/** Delay before the first retry, ms; it doubles for each further one. */
export const RANGE_RETRY_DELAY_MS = 250;

export interface RangeReaderOptions {
  fetch?: typeof fetch;
  minFetchBytes?: number;
  cacheBytes?: number;
  readAheadBytes?: number;
  retries?: number;
  retryDelayMs?: number;
  /** Waits between retries (tests pass one that resolves at once). */
  sleep?: (ms: number) => Promise<void>;
  /** Called with the byte count of every response body received (the download rate). */
  onBytes?: (bytes: number) => void;
}

/** A cached byte range [start, end) of the file; `readAhead` blocks leave the cache once read. */
interface Block {
  start: number;
  end: number;
  data: Promise<Uint8Array>;
  readAhead: boolean;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class RangeReader {
  readonly url: string;
  readonly size: number;
  /** Named in error messages. */
  readonly name: string;
  private readonly fetchFn: typeof fetch;
  private readonly minFetch: number;
  private readonly cacheBytes: number;
  private readonly readAhead: number;
  private readonly retries: number;
  private readonly retryDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onBytes: (bytes: number) => void;
  /** Insertion order is eviction order (a hit moves a block to the end). */
  private readonly blocks = new Map<string, Block>();
  private cached = 0;
  /** End of the last read, to spot sequential reading. */
  private lastEnd = -1;
  /** Where requests go: `url`, or the address its last redirect led to. */
  private target: string;

  constructor(url: string, size: number, name: string, options: RangeReaderOptions = {}) {
    if (!Number.isInteger(size) || size < 0) throw new RangeError(`${name}: bad size ${size}.`);
    this.url = url;
    this.target = url;
    this.size = size;
    this.name = name;
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
    this.minFetch = options.minFetchBytes ?? MIN_FETCH_BYTES;
    this.cacheBytes = options.cacheBytes ?? RANGE_CACHE_BYTES;
    this.readAhead = Math.min(options.readAheadBytes ?? READ_AHEAD_BYTES, this.cacheBytes / 2);
    this.retries = options.retries ?? RANGE_RETRIES;
    this.retryDelayMs = options.retryDelayMs ?? RANGE_RETRY_DELAY_MS;
    this.sleep = options.sleep ?? defaultSleep;
    this.onBytes = options.onBytes ?? (() => {});
  }

  /**
   * Bytes [start, end) of the file. The result is the caller's: it shares no
   * memory with the cache. Throws a `RangeError` for a range outside
   * [0, size], an `Error` naming the file when the host fails.
   */
  async read(start: number, end: number): Promise<Uint8Array> {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) {
      throw new RangeError(`${this.name}: bad byte range ${start}..${end}.`);
    }
    if (end > this.size) {
      throw new RangeError(`${this.name}: bytes ${start}..${end} are past its end (${this.size}).`);
    }
    if (start === end) return new Uint8Array(0);
    const len = end - start;
    const sequential = start === this.lastEnd;
    this.lastEnd = end;
    if (sequential && len >= this.minFetch) {
      // At least the next range, then as many as fit in the read-ahead window.
      const window = Math.max(len, this.readAhead);
      for (let at = end; at < this.size && at + len - end <= window; at += len) {
        this.prefetch(at, Math.min(this.size, at + len));
      }
    }

    const hit = this.find(start, end);
    if (hit) {
      try {
        return await this.serve(hit, start, end);
      } catch {
        // The block failed (it is already dropped): read the range itself below.
      }
    }
    if (len < this.minFetch) {
      const blockEnd = start === 0 ? end : Math.min(this.size, start + this.minFetch);
      const block = this.add(start, blockEnd, false);
      return this.serve(block, start, end);
    }
    return this.fetchRange(start, end);
  }

  /** Bytes [start, end) out of `block`, copied unless the block leaves the cache whole. */
  private async serve(block: Block, start: number, end: number): Promise<Uint8Array> {
    const key = `${block.start}:${block.end}`;
    if (block.readAhead) this.drop(key);
    else if (this.blocks.has(key)) {
      // Most recently used goes last.
      this.blocks.delete(key);
      this.blocks.set(key, block);
    }
    const data = await block.data;
    if (block.readAhead && start === block.start && end === block.end) return data;
    return data.slice(start - block.start, end - block.start);
  }

  private find(start: number, end: number): Block | undefined {
    for (const b of this.blocks.values()) if (b.start <= start && end <= b.end) return b;
    return undefined;
  }

  private prefetch(start: number, end: number): void {
    if (start >= end || this.find(start, end)) return;
    if (end - start > this.cacheBytes / 2) return;
    this.add(start, end, true);
  }

  private add(start: number, end: number, readAhead: boolean): Block {
    const key = `${start}:${end}`;
    const data = this.fetchRange(start, end);
    const block: Block = { start, end, data, readAhead };
    // A failed block leaves the cache, so the next read asks the host again.
    data.catch(() => {
      if (this.blocks.get(key) === block) this.drop(key);
    });
    this.drop(key);
    this.blocks.set(key, block);
    this.cached += end - start;
    for (const [k] of this.blocks) {
      if (this.cached <= this.cacheBytes || k === key) break;
      this.drop(k);
    }
    return block;
  }

  private drop(key: string): void {
    const b = this.blocks.get(key);
    if (!b) return;
    this.blocks.delete(key);
    this.cached -= b.end - b.start;
  }

  /** Bytes [start, end), completing short bodies with further requests. */
  private async fetchRange(start: number, end: number): Promise<Uint8Array> {
    const first = await this.fetchOnce(start, end);
    if (first.length >= end - start) return first.subarray(0, end - start);
    const out = new Uint8Array(end - start);
    out.set(first);
    let at = start + first.length;
    while (at < end) {
      const more = await this.fetchOnce(at, end);
      if (more.length === 0) {
        throw new Error(
          `${this.name}: the host returned no bytes at ${at} of ${start}..${end}; the hosted copy may be shorter than listed.`,
        );
      }
      const n = Math.min(more.length, end - at);
      out.set(more.subarray(0, n), at - start);
      at += n;
    }
    return out;
  }

  /**
   * One `Range` request for [start, end), retried on network errors and 5xx.
   * A failure at a remembered redirect address is first retried at `url`.
   */
  private async fetchOnce(start: number, end: number): Promise<Uint8Array> {
    const range = `bytes ${start}..${end}`;
    let attempt = 0;
    let askedUrlAgain = false;
    for (;;) {
      const target = this.target;
      let res: Response | null = null;
      let failure: unknown = null;
      try {
        res = await this.fetchFn(target, {
          headers: { Range: `bytes=${start}-${end - 1}` },
          cache: 'no-store',
        });
      } catch (err) {
        failure = err;
      }
      if (res && (res.status === 206 || (res.status === 200 && start === 0 && end === this.size))) {
        try {
          const body = new Uint8Array(await res.arrayBuffer());
          this.onBytes(body.byteLength);
          if (res.redirected && res.url) this.target = res.url;
          return body;
        } catch (err) {
          failure = err;
        }
      } else if (res) {
        void res.body?.cancel().catch(() => {});
      }
      if (target !== this.url && !askedUrlAgain) {
        askedUrlAgain = true;
        if (this.target === target) this.target = this.url;
        continue;
      }
      if (res && failure === null) {
        if (res.status === 200) {
          throw new Error(
            `${this.name}: the host ignored the Range request (HTTP 200); it must serve byte ranges.`,
          );
        }
        if (res.status === 416) {
          throw new Error(
            `${this.name}: ${range} are past the end of the hosted file (HTTP 416); the hosted copy does not match its listed size.`,
          );
        }
        if (res.status < 500 || attempt >= this.retries) {
          throw new Error(`${this.name}: HTTP ${res.status} reading ${range}.`);
        }
      } else if (attempt >= this.retries) {
        throw new Error(`${this.name}: network error reading ${range}: ${errMsg(failure)}`, {
          cause: failure,
        });
      }
      await this.sleep(this.retryDelayMs * 2 ** attempt);
      attempt++;
    }
  }
}
