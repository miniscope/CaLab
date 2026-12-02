/**
 * A folder held in memory with the slice of the File System Access API the project readers and
 * writers use: an animal folder that is opened, read and written like one on disk, and lost with
 * the page. Files are kept as bytes, exactly as written.
 */
import type { ReadDirLike, WritableDirLike, WritableFileLike } from './dir.ts';

type MemoryFileEntry = { kind: 'file'; name: string; getFile(): Promise<File> };

/** A folder in memory: readable as a {@link ReadDirLike}, writable as a {@link WritableDirLike}. */
export class MemoryDir implements ReadDirLike, WritableDirLike {
  readonly kind = 'directory' as const;
  private readonly dirs = new Map<string, MemoryDir>();
  private readonly files = new Map<string, Uint8Array<ArrayBuffer>>();

  constructor(readonly name: string) {}

  /** A folder named `name` holding `files` (paths relative to it, `/`-separated). */
  static fromFiles(name: string, files: Iterable<[string, Uint8Array<ArrayBuffer>]>): MemoryDir {
    const root = new MemoryDir(name);
    for (const [path, bytes] of files) {
      const parts = path.split('/').filter(Boolean);
      const file = parts.pop();
      if (!file) throw new Error(`"${path}" names no file.`);
      let d: MemoryDir = root;
      for (const p of parts) d = d.dirAt(p, true);
      d.files.set(file, bytes);
    }
    return root;
  }

  private dirAt(name: string, create: boolean): MemoryDir {
    let d = this.dirs.get(name);
    if (!d) {
      if (!create || this.files.has(name)) throw new DOMException(name, 'NotFoundError');
      d = new MemoryDir(name);
      this.dirs.set(name, d);
    }
    return d;
  }

  async *keys(): AsyncIterable<string> {
    yield* [...this.dirs.keys(), ...this.files.keys()];
  }

  async *values(): AsyncIterable<MemoryDir | MemoryFileEntry> {
    yield* [...this.dirs.values()];
    for (const [name, bytes] of [...this.files])
      yield { kind: 'file', name, getFile: async () => new File([bytes], name) };
  }

  /** The folder `name`; throws `NotFoundError` when it is missing and `create` is not set. */
  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<MemoryDir> {
    return this.dirAt(name, !!options?.create);
  }

  /** The file `name`; a write replaces its bytes on `close()`, never before. */
  async getFileHandle(name: string, options?: { create?: boolean }): Promise<WritableFileLike> {
    if (!this.files.has(name) && (!options?.create || this.dirs.has(name)))
      throw new DOMException(name, 'NotFoundError');
    return {
      createWritable: async () => {
        const chunks: Uint8Array[] = [];
        return {
          write: async (data: Uint8Array | string | Blob) => {
            chunks.push(
              typeof data === 'string'
                ? new TextEncoder().encode(data)
                : data instanceof Blob
                  ? new Uint8Array(await data.arrayBuffer())
                  : data.slice(),
            );
          },
          close: async () => {
            const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
            let at = 0;
            for (const c of chunks) {
              all.set(c, at);
              at += c.length;
            }
            this.files.set(name, all);
          },
          abort: async () => {
            chunks.length = 0;
          },
        };
      },
    };
  }

  /** Remove a file, or a folder (with `recursive` when it is not empty). */
  async removeEntry(name: string, options?: { recursive?: boolean }): Promise<void> {
    const d = this.dirs.get(name);
    if (d && d.dirs.size + d.files.size > 0 && !options?.recursive)
      throw new DOMException(name, 'InvalidModificationError');
    if (!this.dirs.delete(name) && !this.files.delete(name))
      throw new DOMException(name, 'NotFoundError');
  }

  /** Every file below this folder by its path relative to it, in no fixed order. */
  allFiles(): Map<string, Uint8Array<ArrayBuffer>> {
    const out = new Map<string, Uint8Array<ArrayBuffer>>();
    const walk = (d: MemoryDir, prefix: string) => {
      for (const [n, b] of d.files) out.set(prefix + n, b);
      for (const [n, sub] of d.dirs) walk(sub, `${prefix}${n}/`);
    };
    walk(this, '');
    return out;
  }
}
