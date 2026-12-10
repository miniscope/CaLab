/**
 * The landing page's sign-in bundle: packages/community/src/landing-auth.ts
 * and the Supabase SDK it loads on first use, built with Vite from the
 * workspace's installed (lockfile) packages.
 *
 * The landing page is served from the origin of every app, so its scripts are
 * files of the site, never another origin's
 * (scripts/check-landing-scripts.mjs). Two ES modules come out: a small entry
 * that exports `mountLandingAuth`, and a chunk with the SDK that the entry
 * imports by a path relative to itself. Their names carry a content hash, so
 * a release never changes a file an already-loaded page still points at.
 */
import { join } from 'node:path';
import { build } from 'vite';
import { repoRoot } from './apps.mjs';

const ENTRY = join(repoRoot, 'packages/community/src/landing-auth.ts');

/**
 * Build the bundle in memory.
 *
 * @returns {Promise<{ entry: string, files: Array<{ fileName: string, code: string }> }>}
 *   `files` are the modules to write in the landing page's folder (plain file
 *   names: a folder at the site root would be read as an app by
 *   scripts/hosting/setup-case-redirects.sh); `entry` is the `fileName` of the
 *   one the page imports.
 */
export async function buildLandingAuth() {
  const result = await build({
    configFile: false,
    envFile: false,
    root: repoRoot,
    // Relative, so the entry finds its chunk under any path the site is served at.
    base: './',
    publicDir: false,
    logLevel: 'warn',
    build: {
      write: false,
      target: 'esnext',
      modulePreload: false,
      rollupOptions: {
        input: ENTRY,
        // Vite drops an entry's exports by default; the page imports `mountLandingAuth`.
        preserveEntrySignatures: 'strict',
        output: {
          entryFileNames: 'landing-auth-[hash].js',
          chunkFileNames: 'landing-supabase-[hash].js',
        },
      },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output);
  const assets = outputs.filter((o) => o.type !== 'chunk');
  if (assets.length > 0) {
    throw new Error(
      `landing-auth bundle emitted non-script files: ${assets.map((o) => o.fileName).join(', ')}`,
    );
  }
  const entries = outputs.filter((o) => o.isEntry);
  if (entries.length !== 1) {
    throw new Error(`landing-auth bundle has ${entries.length} entry modules, expected 1`);
  }
  return {
    entry: entries[0].fileName,
    files: outputs.map((o) => ({ fileName: o.fileName, code: o.code })),
  };
}
