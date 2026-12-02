#!/usr/bin/env node
/**
 * Minimal static server for the smoke suite: serves the repo's dist/ so the
 * combined site is reachable at /CaLab/, the path GitHub Pages uses. Behaves
 * like Pages where it matters to the apps: `/dir` redirects to `/dir/`,
 * directories serve index.html, unknown paths 404, and .wasm is served as
 * application/wasm (WebAssembly.instantiateStreaming rejects anything else).
 *
 * Zero dependencies on purpose. Usage: node e2e/serve.mjs [port] [count]
 * serves the same site on `count` ports from `port` up (default 1), so each
 * test worker can have an origin, and so browser storage, of its own.
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '../dist');
const port = Number(process.argv[2] ?? process.env.PORT ?? 4173);
const count = Number(process.argv[3] ?? 1);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

if (!existsSync(join(root, 'CaLab', 'index.html'))) {
  console.error(`e2e/serve.mjs: ${root}/CaLab/index.html is missing. Run \`npm run build:e2e\`.`);
  process.exit(1);
}

/** Serves one request the way GitHub Pages would. */
function serve(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  const file = normalize(join(root, pathname));
  if (file !== root && !file.startsWith(root + sep)) {
    res.writeHead(403).end();
    return;
  }

  let target = file;
  if (existsSync(target) && statSync(target).isDirectory()) {
    if (!pathname.endsWith('/')) {
      res.writeHead(301, { Location: `${pathname}/${url.search}` }).end();
      return;
    }
    target = join(target, 'index.html');
  }
  if (!existsSync(target) || !statSync(target).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }

  res.writeHead(200, {
    'Content-Type': MIME[extname(target).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  createReadStream(target).pipe(res);
}

for (let p = port; p < port + count; p++) {
  createServer(serve).listen(p, '127.0.0.1', () => {
    console.log(`Serving ${root} at http://127.0.0.1:${p}/CaLab/`);
  });
}
