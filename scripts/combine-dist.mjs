#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import {
  MANIFEST_FILE,
  appsDir,
  buildManifest,
  discoverApps,
  repoRoot as root,
  siteDir,
} from './lib/apps.mjs';
import { buildLandingAuth } from './lib/landing-auth-bundle.mjs';
import { LANDING_ASSETS, renderLandingPage } from './lib/landing.mjs';

// dist/<repo>: the Pages project name, derived like appBase in @calab/vite-config.
const out = siteDir();

// Load .env file (same vars Vite reads for the apps)
const envPath = resolve(root, '.env');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
    const match = line.match(/^\s*([\w]+)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) {
      let val = match[2];
      // Strip surrounding quotes
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      } else {
        // Remove inline comments for unquoted values
        val = val.replace(/\s+#.*$/, '');
      }
      process.env[match[1]] = val;
    }
  }
}

mkdirSync(out, { recursive: true });

const apps = discoverApps().map((app) => {
  let screenshotFile = '';
  if (app.screenshot) {
    const screenshotPath = join(appsDir, app.dir, app.screenshot);
    if (existsSync(screenshotPath)) {
      // Keep the source's extension: it decides the type the page is served as.
      screenshotFile = `${app.dir}-screenshot${extname(app.screenshot)}`;
      cpSync(screenshotPath, join(out, screenshotFile));
    }
  }
  return { ...app, screenshotFile };
});

for (const app of apps) {
  const src = resolve(appsDir, app.dir, 'dist');
  cpSync(src, resolve(out, app.path), { recursive: true });
}

// Machine-readable list of the published apps (python/src/calab/_bridge reads it).
writeFileSync(join(out, MANIFEST_FILE), JSON.stringify(buildManifest(apps), null, 2) + '\n');

for (const file of LANDING_ASSETS) {
  cpSync(join(root, 'scripts', 'landing-assets', file), join(out, file));
}

// Auth env vars, injected into the page at build time. The sign-in bundle is
// built and written only when they are set: without them the page has no menu.
const supabaseUrl = process.env.VITE_SUPABASE_URL ?? '';
const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY ?? '';
const captchaSiteKey = process.env.VITE_TURNSTILE_SITE_KEY ?? '';
const authBundle = supabaseUrl && supabaseAnonKey ? await buildLandingAuth() : null;
for (const file of authBundle?.files ?? []) writeFileSync(join(out, file.fileName), file.code);

writeFileSync(
  resolve(out, 'index.html'),
  renderLandingPage({
    apps,
    version: process.env.VITE_APP_VERSION ?? '',
    supabaseUrl,
    supabaseAnonKey,
    captchaSiteKey,
    authScript: authBundle?.entry,
  }),
);

console.log(
  `Combined dist created at ${relative(root, out)}/ (${apps.length} apps, ${MANIFEST_FILE})`,
);
