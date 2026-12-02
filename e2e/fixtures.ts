/**
 * Shared `test` for every smoke spec. Import `test` and `expect` from here,
 * not from @playwright/test, so each page gets the runtime-health guards:
 *
 * - any `console.error` or uncaught exception (`pageerror`) fails the test,
 *   unless it matches CONSOLE_ERROR_ALLOW_LIST below;
 * - any same-origin response with status >= 400 fails the test (a missing
 *   chunk, worker, or .wasm after a refactor);
 * - the suite is hermetic: requests to other hosts are blocked and fail the
 *   test, except Google Fonts, which is stubbed with an empty stylesheet.
 *   With VITE_SUPABASE_URL empty (CI, forks, `npm run build:e2e`) the apps
 *   must not reach out to anything else on load.
 *
 * The failures are collected while the test runs and asserted after the
 * test body, so the report shows every problem at once, with the step that
 * triggered it in the trace.
 *
 * In WebKit on macOS the `context` fixture is a persistent context on a
 * temporary profile, on an origin of the worker's own, cleared before the
 * test (see PERSISTENT_CONTEXT_BROWSERS).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';
import { ORIGINS, WORKER_PORT } from './site.ts';

/**
 * console.error / pageerror messages that are benign and unavoidable. Each
 * entry needs a comment saying where it comes from and why it is not a bug.
 * Keep this empty unless there is no way to fix the source.
 */
const CONSOLE_ERROR_ALLOW_LIST: RegExp[] = [];

/** Hosts the apps legitimately load from; stubbed rather than fetched. */
const STUBBED_HOSTS: Record<string, { contentType: string; body: string }> = {
  // index.html of each app preloads JetBrains Mono with display=optional, so
  // an empty stylesheet just means the fallback monospace font is used.
  'fonts.googleapis.com': { contentType: 'text/css', body: '' },
  'fonts.gstatic.com': { contentType: 'font/woff2', body: '' },
};

/**
 * WebKit's report of a file read cut short because its page was navigated away (a reload or
 * `page.goto` while the app still reads a picked folder). The read belongs to the document being
 * unloaded, so it is not an error of either page; it is ignored only within
 * UNLOAD_GRACE_MS of a main-frame navigation starting.
 */
const UNLOAD_ABORT_MESSAGES: RegExp[] = [
  /^(Error: )?Cannot load blob:\S+ due to access control checks\.$/,
  /^Failed to load resource: .*\(WebKitBlobResource error 1\.\)/,
];
const UNLOAD_GRACE_MS = 2_000;

export interface PageHealth {
  /** Problems seen so far: console errors, page errors, bad responses, external requests. */
  problems: string[];
  /**
   * console.error / pageerror messages a test expects, such as the browser's own log line for a
   * WebSocket the test makes fail on purpose. A test adds to it before the message is logged.
   */
  expected: RegExp[];
}

async function guardPage(page: Page, health: PageHealth, baseURL: string): Promise<void> {
  const origin = new URL(baseURL).origin;
  let navigationStartedAt = -Infinity;
  page.on('request', (req) => {
    if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
      navigationStartedAt = Date.now();
    }
  });
  const isAllowed = (message: string): boolean =>
    CONSOLE_ERROR_ALLOW_LIST.some((re) => re.test(message)) ||
    health.expected.some((re) => re.test(message)) ||
    (Date.now() - navigationStartedAt < UNLOAD_GRACE_MS &&
      UNLOAD_ABORT_MESSAGES.some((re) => re.test(message)));

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (isAllowed(text)) return;
    // Messages logged inside a dedicated worker arrive here too.
    const from = msg.worker() ? ` [worker ${msg.worker()!.url()}]` : '';
    const loc = msg.location();
    const at = loc.url ? ` (${loc.url}:${loc.lineNumber})` : '';
    health.problems.push(`console.error${from}: ${text}${at}`);
  });

  page.on('pageerror', (err) => {
    // WebKit's message can be cut at a colon inside it (`blob:http…`); the stack's first line
    // has it whole.
    if (isAllowed(err.message) || isAllowed(err.stack?.split('\n')[0] ?? '')) return;
    health.problems.push(`pageerror: ${err.stack || err.message || String(err)}`);
  });

  page.on('response', (res) => {
    if (res.status() >= 400 && res.url().startsWith(origin)) {
      health.problems.push(`HTTP ${res.status()}: ${res.url()}`);
    }
  });

  // Context-level, so it also sees requests made from the solver workers.
  await page.context().route(
    (url) => url.origin !== origin,
    async (route) => {
      const url = new URL(route.request().url());
      const stub = STUBBED_HOSTS[url.hostname];
      if (stub) {
        await route.fulfill({ status: 200, contentType: stub.contentType, body: stub.body });
        return;
      }
      health.problems.push(`unexpected external request: ${route.request().url()}`);
      await route.abort('blockedbyclient');
    },
  );
}

/**
 * Browsers whose tests run in a persistent context, on this platform. Playwright's default
 * context in WebKit on macOS is ephemeral, like a private window, and there OPFS
 * `createSyncAccessHandle` fails ("unknown transient reason"): cala's compressor then gives up its
 * factor files. Playwright's WebKit on macOS keeps a persistent context's website data (OPFS,
 * IndexedDB, localStorage) in one store shared by every profile, not in the profile folder, so
 * each worker gets an origin of its own (`baseURL` below) and the context clears that origin's
 * storage before the test: each test starts as clean as in a fresh context, and tests running at
 * the same time cannot see each other's files. On Linux, Playwright's WebKit aborts when a
 * persistent context opens a page, so it keeps the default context there.
 */
const PERSISTENT_CONTEXT_BROWSERS = new Set(process.platform === 'darwin' ? ['webkit'] : []);

/** Removes everything the page's origin keeps: OPFS, IndexedDB, localStorage, Cache Storage. */
async function clearOriginStorage(): Promise<void> {
  const root = (await navigator.storage.getDirectory()) as FileSystemDirectoryHandle & {
    keys(): AsyncIterable<string>;
  };
  const names: string[] = [];
  for await (const name of root.keys()) names.push(name);
  for (const name of names) await root.removeEntry(name, { recursive: true });
  for (const db of await indexedDB.databases()) {
    if (!db.name) continue;
    await new Promise((resolve, reject) => {
      const req = indexedDB.deleteDatabase(db.name!);
      req.onsuccess = resolve;
      req.onblocked = resolve;
      req.onerror = () => reject(req.error);
    });
  }
  localStorage.clear();
  if (globalThis.caches) for (const key of await caches.keys()) await caches.delete(key);
}

export const test = base.extend<{ health: PageHealth }>({
  baseURL: async ({ baseURL, browserName }, use, testInfo) => {
    if (!PERSISTENT_CONTEXT_BROWSERS.has(browserName)) {
      await use(baseURL);
      return;
    }
    if (testInfo.parallelIndex >= ORIGINS) {
      throw new Error(`${browserName} runs at most ${ORIGINS} workers (ORIGINS in e2e/site.ts)`);
    }
    const url = new URL(baseURL!);
    url.port = String(WORKER_PORT + testInfo.parallelIndex);
    await use(url.href);
  },
  // The base context is still created (a fixture cannot depend on it conditionally); in a
  // persistent-context browser it stays unused.
  context: async (
    {
      context,
      browserName,
      playwright,
      headless,
      launchOptions,
      contextOptions,
      baseURL,
      viewport,
      userAgent,
      deviceScaleFactor,
      isMobile,
      hasTouch,
      acceptDownloads,
    },
    use,
  ) => {
    if (!PERSISTENT_CONTEXT_BROWSERS.has(browserName)) {
      await use(context);
      return;
    }
    const profile = mkdtempSync(join(tmpdir(), `calab-e2e-${browserName}-`));
    const persistent = await playwright[browserName].launchPersistentContext(profile, {
      ...launchOptions,
      ...contextOptions,
      headless,
      baseURL,
      viewport,
      userAgent,
      deviceScaleFactor,
      isMobile,
      hasTouch,
      acceptDownloads,
    });
    try {
      // A missing path of the origin: a plain 404 page that loads nothing else.
      const blank = persistent.pages()[0] ?? (await persistent.newPage());
      await blank.goto(new URL('/__e2e-storage-reset', baseURL).href);
      await blank.evaluate(clearOriginStorage);
      await blank.close();
      await use(persistent);
    } finally {
      await persistent.close();
      rmSync(profile, { recursive: true, force: true });
    }
  },
  health: [
    async ({ page, baseURL }, use) => {
      const health: PageHealth = { problems: [], expected: [] };
      await guardPage(page, health, baseURL!);
      await use(health);
      expect(health.problems, 'runtime errors while the page was open').toEqual([]);
    },
    { auto: true },
  ],
});

/**
 * Skips the test where OPFS does not work in the browser's test context: WebKit outside a
 * persistent context (Linux, see PERSISTENT_CONTEXT_BROWSERS), where `createSyncAccessHandle`
 * and even `navigator.storage.getDirectory()` fail ("unknown transient reason"). cala keeps its
 * factor files, run copies and scratch files there. Call it first in a test that needs OPFS.
 */
export function skipWithoutOpfs(browserName: string): void {
  test.skip(
    browserName === 'webkit' && !PERSISTENT_CONTEXT_BROWSERS.has(browserName),
    'WebKit outside a persistent context: OPFS fails',
  );
}

export { expect };
