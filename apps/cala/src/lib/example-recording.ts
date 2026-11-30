/**
 * The hosted example recording: a Miniscope folder served over HTTP, listed by
 * a `manifest.json` at its base URL, and opened as `UrlFile` entries
 * (`url-file.ts`) so it runs like a picked folder.
 *
 * `manifest.json`: `{ "name": "<folder name>", "files": [{ "path": "0.avi",
 * "size": <bytes> }, ...] }`. Paths are relative to the base URL, `/`-separated;
 * `scripts/example-manifest.mjs` writes it. The host serves byte ranges and
 * allows the `Range` header over CORS (`apps/cala/README.md`).
 */
import type { FolderEntry } from './frame-source.ts';
import { UrlFile } from './url-file.ts';
import { errMsg } from './errors.ts';

/** The manifest's name, under the base URL. */
export const EXAMPLE_MANIFEST = 'manifest.json';

/** One listed file: its path under the base URL and its length, bytes. */
export interface ExampleFile {
  path: string;
  size: number;
}

/** What `manifest.json` lists. */
export interface ExampleManifest {
  /** The folder name the recording opens under (the project's name). */
  name: string;
  files: ExampleFile[];
}

/** The base URL as configured at build time (`VITE_CALA_EXAMPLE_URL`); null when unset. */
export function configuredExampleUrl(): string | null {
  const v = (import.meta.env.VITE_CALA_EXAMPLE_URL as string | undefined)?.trim();
  return v ? v : null;
}

const SAFE_SEGMENT = /^[\w.-]+$/;

/** `path` when it is a relative path of plain segments (no `..`, no empty segment). */
function checkPath(path: unknown): string {
  if (typeof path !== 'string' || path.length === 0) throw new Error('a file has no path');
  for (const seg of path.split('/')) {
    if (!SAFE_SEGMENT.test(seg) || seg === '.' || seg === '..') {
      throw new Error(`bad path ${JSON.stringify(path)}`);
    }
  }
  return path;
}

/** The manifest, checked. Throws an `Error` saying what is wrong. */
export function parseExampleManifest(json: unknown): ExampleManifest {
  const m = json as { name?: unknown; files?: unknown } | null;
  if (typeof m !== 'object' || m === null)
    throw new Error('The example manifest is not an object.');
  try {
    const name = checkPath(m.name);
    if (name.includes('/')) throw new Error(`bad name ${JSON.stringify(name)}`);
    if (!Array.isArray(m.files) || m.files.length === 0) throw new Error('it lists no files');
    const files = m.files.map((f: { path?: unknown; size?: unknown } | null) => {
      const path = checkPath(f?.path);
      const size = f?.size;
      if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
        throw new Error(`${path} has no valid size`);
      }
      return { path, size };
    });
    return { name, files };
  } catch (err) {
    throw new Error(`The example manifest is invalid: ${errMsg(err)}.`, { cause: err });
  }
}

/** The base URL with exactly one trailing slash, so relative paths resolve beneath it. */
function asDirectory(base: string): string {
  return base.endsWith('/') ? base : `${base}/`;
}

/** Entries for the listed files, as a picked folder named `manifest.name` gives them. */
export function exampleEntries(base: string, manifest: ExampleManifest): FolderEntry[] {
  const dir = asDirectory(base);
  return manifest.files.map(({ path, size }) => {
    const url = new URL(path, dir).href;
    const name = path.slice(path.lastIndexOf('/') + 1);
    return { file: new UrlFile(url, name, size), relPath: `${manifest.name}/${path}` };
  });
}

/** Fetch the manifest under `base` and return the example's name and entries. */
export async function loadExample(
  base: string,
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): Promise<{ name: string; entries: FolderEntry[] }> {
  const url = new URL(EXAMPLE_MANIFEST, asDirectory(base)).href;
  let res: Response;
  try {
    res = await fetchFn(url);
  } catch (err) {
    throw new Error(`Could not reach the example recording: ${errMsg(err)}`, { cause: err });
  }
  if (!res.ok) throw new Error(`Could not load the example recording (HTTP ${res.status}).`);
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new Error('The example manifest is not valid JSON.');
  }
  const manifest = parseExampleManifest(json);
  return { name: manifest.name, entries: exampleEntries(base, manifest) };
}
