/**
 * A hosted file that reads like a `File`: `name`, `size`, `slice(a, b).arrayBuffer()`,
 * `text()`, `arrayBuffer()`, with the bytes fetched by HTTP `Range` requests
 * (`RangeReader`). A recording of `UrlFile`s opens and runs as one of local
 * files: random access, look-back and Extract all read through it.
 *
 * Structured clone (postMessage to a worker) keeps a `UrlFile`'s own fields
 * but not its class; `reviveFile` turns the clone back into a `UrlFile`. Each
 * realm keeps one `RangeReader` per URL, so the cache is per worker.
 */
import { RangeReader } from './range-reader.ts';
import { noteRangeBytes } from './range-traffic.ts';

/** What every reader of a recording's files uses; a `File` is one. */
export interface RecordingFile {
  readonly name: string;
  /** Bytes. */
  readonly size: number;
  slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> };
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** Marks a `UrlFile` and its structured clones. */
const URL_FILE_KIND = 'calab-url-file';

/** The fields of a `UrlFile` that survive structured clone. */
interface UrlFileData {
  kind: typeof URL_FILE_KIND;
  url: string;
  name: string;
  size: number;
}

const readers = new Map<string, RangeReader>();

function readerFor(f: UrlFile): RangeReader {
  let r = readers.get(f.url);
  if (!r || r.size !== f.size) {
    r = new RangeReader(f.url, f.size, f.name, { onBytes: noteRangeBytes });
    readers.set(f.url, r);
  }
  return r;
}

/** `Blob.slice` bounds: negative counts from the end, clamped to [0, size]. */
function bound(i: number | undefined, size: number, dflt: number): number {
  if (i === undefined) return dflt;
  const v = i < 0 ? size + i : i;
  return Math.max(0, Math.min(size, Math.trunc(v)));
}

/** The bytes as an `ArrayBuffer` of exactly their length. */
function ownBuffer(u: Uint8Array): ArrayBuffer {
  return u.byteOffset === 0 &&
    u.byteLength === u.buffer.byteLength &&
    u.buffer instanceof ArrayBuffer
    ? u.buffer
    : (u.slice().buffer as ArrayBuffer);
}

export class UrlFile implements RecordingFile, UrlFileData {
  readonly kind = URL_FILE_KIND;
  readonly url: string;
  readonly name: string;
  readonly size: number;

  /** `size` is the file's length in bytes as listed (the host is not asked). */
  constructor(url: string, name: string, size: number) {
    this.url = url;
    this.name = name;
    this.size = size;
  }

  slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> } {
    const a = bound(start, this.size, 0);
    const b = Math.max(a, bound(end, this.size, this.size));
    return { arrayBuffer: async () => ownBuffer(await readerFor(this).read(a, b)) };
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    return this.slice().arrayBuffer();
  }

  async text(): Promise<string> {
    return new TextDecoder().decode(await this.arrayBuffer());
  }
}

/** A structured clone of a `UrlFile`, by its marker. */
function isUrlFileData(f: unknown): f is UrlFileData {
  const d = f as Partial<UrlFileData> | null;
  return (
    typeof d === 'object' &&
    d !== null &&
    d.kind === URL_FILE_KIND &&
    typeof d.url === 'string' &&
    typeof d.name === 'string' &&
    typeof d.size === 'number'
  );
}

/** `f` itself, or the `UrlFile` its structured clone came from. */
export function reviveFile(f: RecordingFile): RecordingFile {
  if (f instanceof UrlFile || !isUrlFileData(f)) return f;
  return new UrlFile(f.url, f.name, f.size);
}
