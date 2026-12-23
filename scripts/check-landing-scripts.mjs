#!/usr/bin/env node
/**
 * Fail if the landing page can load code from another origin.
 *
 * The landing page is served from the origin of every app (Admin and Storage
 * included), so a script it loads can read every session stored there. Every
 * script it runs must therefore be a file of the site, built from the
 * lockfile: no CDN import, however pinned.
 *
 * Two pages are checked, each with every script file it reaches:
 *
 * - the built one, dist/<repo>/index.html (written by combine-dist.mjs), which
 *   has the sign-in menu only when the build had the Supabase env vars;
 * - the page with the sign-in menu, rendered and bundled here from source with
 *   placeholder credentials, so the check covers sign-in on builds without
 *   those vars (CI, forks).
 *
 * In a page: `<script src>`, `<link rel="modulepreload|preload|prefetch">` and
 * the imports of inline scripts must be relative paths; `<base>` and import
 * maps are refused, since either can redirect a relative path. In a script:
 * every `import` / `export ... from` specifier must be relative or bare, and
 * every `import()` must take one string literal, so a computed URL fails too.
 * Scripts are read as text, not parsed: an `import(` inside a string literal
 * is held to the same rule.
 *
 * One script of another origin is allowed: Cloudflare's Turnstile
 * (TURNSTILE_SCRIPT), the CAPTCHA a Supabase project with CAPTCHA protection
 * refuses sign-ins without. packages/community/src/turnstile.ts adds it with a
 * script element when a visitor opens the sign-in form of a page built with a
 * site key. A script element made at run time is not an import, so the rules
 * above do not see it; instead every string literal of a script that names a
 * script file of another origin must be exactly that URL.
 *
 * Usage: node scripts/combine-dist.mjs && node scripts/check-landing-scripts.mjs
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import { discoverApps, repoRoot, siteDir } from './lib/apps.mjs';
import { buildLandingAuth } from './lib/landing-auth-bundle.mjs';
import { renderLandingPage } from './lib/landing.mjs';

const LANDING_PAGE = 'index.html';

/** The one script of another origin the page may load (SCRIPT_URL in packages/community/src/turnstile.ts). */
const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

/** `<link rel>` values that fetch a script or fetch ahead of use. */
const LOADING_RELS = new Set(['modulepreload', 'preload', 'prefetch']);

/**
 * A URL with a scheme (`https:`, `data:`) or a host (`//cdn.example`). A
 * backslash counts as a slash, as it does to a browser.
 */
function hasOrigin(url) {
  return /^\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url.replace(/\\/g, '/'));
}

/** Why `url` may not be loaded by the landing page, or null when it is a relative path. */
function urlProblem(url) {
  if (hasOrigin(url)) return 'is not a file of the site (it names a scheme or a host)';
  if (/^\s*[/\\]/.test(url)) {
    return 'is an absolute path (the site is served under more than one base path)';
  }
  return null;
}

/** Value of attribute `name` in the attribute text of a tag, or null. */
function attr(attrs, name) {
  const m = attrs.match(
    new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'),
  );
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
}

/** About 60 characters of `text` around `index`, on one line, for a message. */
function excerpt(text, index) {
  return text
    .slice(Math.max(0, index - 20), index + 40)
    .replace(/\s+/g, ' ')
    .trim();
}

/** The specifiers of the static `import` / `export ... from` statements in script source `code`. */
function staticImports(code) {
  const fromRe =
    /(?<![\w$.])(?:import|export)\s*(?:[\w$*{},\s]+?\s*from\s*)?(["'])((?:(?!\1)[^\\\n])*)\1/g;
  return [...code.matchAll(fromRe)].map((m) => m[2]);
}

/**
 * The specifiers of the `import('...')` calls in `text` (script source, or a
 * page: its inline scripts and handler attributes alike). An `import()` whose
 * argument is not one string literal is reported in `problems`.
 */
function dynamicImports(text) {
  const specifiers = [];
  const problems = [];
  const literalRe = /\s*(["'`])((?:(?!\1)[^\\$\n])*)\1\s*[,)]/y;
  for (const m of text.matchAll(/(?<![\w$.])import\s*\(/g)) {
    literalRe.lastIndex = m.index + m[0].length;
    const literal = literalRe.exec(text);
    if (literal) specifiers.push(literal[2]);
    else problems.push(`import() of a computed specifier near "${excerpt(text, m.index)}"`);
  }
  return { specifiers, problems };
}

/**
 * The string literals of script source `code` that name a script file of
 * another origin (`https://host/x.js`, `//host/x.mjs?v=1`), TURNSTILE_SCRIPT
 * left out.
 */
function foreignScriptUrls(code) {
  const urlRe = /(["'`])((?:https?:)?\/\/[^"'`\s\\]+?\.m?js(?:[?#][^"'`\s\\]*)?)\1/gi;
  return [...code.matchAll(urlRe)].map((m) => m[2]).filter((url) => url !== TURNSTILE_SCRIPT);
}

/**
 * Every import specifier of script source `code`, with the `import()` calls
 * that cannot be checked and the scripts of another origin it names.
 */
function scanScript(code) {
  const dynamic = dynamicImports(code);
  return {
    specifiers: [...staticImports(code), ...dynamic.specifiers],
    problems: [
      ...dynamic.problems,
      ...foreignScriptUrls(code).map((url) => `names the script "${url}" of another origin`),
    ],
  };
}

/**
 * What page source `html` loads: `refs` are `{ url, what, script }` for each
 * script file, loading link and import (`script`: the target is a script file
 * to read in turn); `problems` are the constructs refused outright.
 */
function scanPage(html) {
  const refs = [];
  const problems = [];
  if (/<base\b/i.test(html)) problems.push('has a <base> element');
  // Over the whole page, so an `import()` in a handler attribute counts too.
  const dynamic = dynamicImports(html);
  problems.push(...dynamic.problems.map((p) => `has an ${p}`));
  for (const specifier of dynamic.specifiers) {
    refs.push({ url: specifier, what: 'import()', script: true });
  }
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const [, attrs, body] = m;
    const src = attr(attrs, 'src');
    const type = (attr(attrs, 'type') ?? '').toLowerCase();
    if (type === 'importmap') {
      problems.push('has an import map');
    } else if (src != null) {
      refs.push({ url: src, what: '<script src>', script: true });
    } else if (type === '' || type === 'module' || type.endsWith('javascript')) {
      for (const specifier of staticImports(body)) {
        refs.push({ url: specifier, what: 'inline script import', script: true });
      }
    }
  }
  for (const m of html.matchAll(/<link\b([^>]*)>/gi)) {
    const rels = (attr(m[1], 'rel') ?? '').toLowerCase().split(/\s+/);
    const href = attr(m[1], 'href');
    const rel = rels.find((r) => LOADING_RELS.has(r));
    if (rel && href != null) refs.push({ url: href, what: `<link rel="${rel}">`, script: false });
  }
  return { refs, problems };
}

/**
 * Check the page `pagePath` and every script it reaches. `read(path)` returns
 * the text of a file of the site (`path` relative to the site root, `/`
 * separators) or null if there is none. Returns the problems found and the
 * script files visited.
 */
function checkPage(pagePath, read) {
  const problems = [];
  const visited = new Set();
  const queue = [];
  const html = read(pagePath);
  if (html == null) return { problems: [`${pagePath} is missing`], visited };

  const page = scanPage(html);
  problems.push(...page.problems.map((p) => `${pagePath} ${p}`));
  for (const ref of page.refs) {
    const problem = urlProblem(ref.url);
    if (problem) problems.push(`${pagePath}: ${ref.what} "${ref.url}" ${problem}`);
    else if (ref.script) queue.push({ path: resolveRef(pagePath, ref.url), from: pagePath });
  }

  while (queue.length > 0) {
    const { path, from } = queue.shift();
    if (visited.has(path)) continue;
    visited.add(path);
    const code = read(path);
    if (code == null) {
      problems.push(`${from} loads ${path}, which is not in the site`);
      continue;
    }
    const scanned = scanScript(code);
    problems.push(...scanned.problems.map((p) => `${path}: ${p}`));
    for (const specifier of scanned.specifiers) {
      const problem = urlProblem(specifier);
      if (problem) problems.push(`${path}: import of "${specifier}" ${problem}`);
      // A bare specifier ('pkg') loads nothing in a browser without an import map.
      else if (/^\.\.?\//.test(specifier))
        queue.push({ path: resolveRef(path, specifier), from: path });
    }
  }
  return { problems, visited };
}

/** `url` (a relative path, query and fragment dropped) resolved against the file `from`. */
function resolveRef(from, url) {
  return posix.normalize(posix.join(posix.dirname(from), url.trim().replace(/[?#].*$/, '')));
}

const errors = [];

// The built site.
const site = siteDir();
if (!existsSync(join(site, LANDING_PAGE))) {
  console.error(
    `[check-landing-scripts] ${relative(repoRoot, join(site, LANDING_PAGE))} is missing; run combine-dist.`,
  );
  process.exit(1);
}
const built = checkPage(LANDING_PAGE, (path) => {
  // A path that climbs out of the site is not a file of the site.
  if (path.startsWith('..')) return null;
  const file = join(site, path);
  return existsSync(file) ? readFileSync(file, 'utf-8') : null;
});
errors.push(...built.problems.map((p) => `built site: ${p}`));

// The page with the sign-in menu, from source.
const bundle = await buildLandingAuth();
const files = new Map(bundle.files.map((f) => [f.fileName, f.code]));
files.set(
  LANDING_PAGE,
  renderLandingPage({
    apps: discoverApps().map((app) => ({ ...app, screenshotFile: '' })),
    version: '',
    supabaseUrl: 'https://placeholder.supabase.co',
    supabaseAnonKey: 'placeholder-anon-key',
    captchaSiteKey: 'placeholder-site-key',
    authScript: bundle.entry,
  }),
);
const signIn = checkPage(LANDING_PAGE, (path) => files.get(path) ?? null);
errors.push(...signIn.problems.map((p) => `sign-in page: ${p}`));
// Every bundle file must have been read, or the check above covered nothing.
for (const { fileName } of bundle.files) {
  if (!signIn.visited.has(fileName)) {
    errors.push(`sign-in page: does not load ${fileName} of its bundle`);
  }
}

if (errors.length > 0) {
  console.error(
    '[check-landing-scripts] the landing page must load code only from the site itself:\n' +
      errors.map((e) => `  - ${e}`).join('\n'),
  );
  process.exit(1);
}
console.log(
  `[check-landing-scripts] ok: built page loads ${built.visited.size} script file(s), ` +
    `sign-in page ${signIn.visited.size} (${[...signIn.visited].join(', ')}), none from another origin`,
);
