import type { WritableDirLike } from '../dir.ts';

/** A folder in memory: writable and walkable. */
export class MemDir implements WritableDirLike {
  readonly kind = 'directory' as const;
  dirs = new Map<string, MemDir>();
  files = new Map<string, string>();
  /** The bytes of each file written through a handle (`files` holds them decoded as text). */
  bytes = new Map<string, Uint8Array>();
  writes: string[] = [];
  /** Files whose write was aborted (never stored). */
  aborts: string[] = [];
  constructor(readonly name: string) {}
  async *keys() {
    yield* this.dirs.keys();
    yield* this.files.keys();
  }
  async *values() {
    for (const d of this.dirs.values()) yield d;
    for (const [name, text] of this.files)
      yield { kind: 'file' as const, name, getFile: async () => new File([text], name) };
  }
  async getDirectoryHandle(name: string, o?: { create?: boolean }) {
    let d = this.dirs.get(name);
    if (!d) {
      if (!o?.create) throw new DOMException('not found', 'NotFoundError');
      d = new MemDir(name);
      this.dirs.set(name, d);
    }
    return d;
  }
  async getFileHandle(name: string, o?: { create?: boolean }) {
    if (!this.files.has(name) && !o?.create) throw new DOMException('not found', 'NotFoundError');
    return {
      createWritable: async () => {
        const chunks: Uint8Array[] = [];
        return {
          write: async (d: Uint8Array | string | Blob) => {
            chunks.push(
              typeof d === 'string'
                ? new TextEncoder().encode(d)
                : d instanceof Blob
                  ? new Uint8Array(await d.arrayBuffer())
                  : d.slice(),
            );
          },
          close: async () => {
            const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
            let at = 0;
            for (const c of chunks) {
              all.set(c, at);
              at += c.length;
            }
            this.bytes.set(name, all);
            this.files.set(name, new TextDecoder().decode(all));
            this.writes.push(name);
          },
          abort: async () => {
            this.aborts.push(name);
          },
        };
      },
    };
  }
  /** Remove a file or (with `recursive`) a folder. */
  async removeEntry(name: string, o?: { recursive?: boolean }): Promise<void> {
    const d = this.dirs.get(name);
    if (d && d.dirs.size + d.files.size > 0 && !o?.recursive)
      throw new DOMException('not empty', 'InvalidModificationError');
    if (!this.dirs.delete(name) && !this.files.delete(name))
      throw new DOMException('not found', 'NotFoundError');
  }
  /** Make `a/b/c.json` with text. */
  async put(path: string, text: string): Promise<void> {
    const parts = path.split('/');
    const dir = await parts
      .slice(0, -1)
      .reduce<Promise<MemDir>>(
        async (d, p) => (await d).getDirectoryHandle(p, { create: true }),
        Promise.resolve(this),
      );
    dir.files.set(parts[parts.length - 1], text);
  }
}
