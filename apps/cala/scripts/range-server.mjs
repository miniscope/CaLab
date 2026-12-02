#!/usr/bin/env node
/**
 * A local static server that answers HTTP `Range` requests with CORS, as the
 * example recording's host must: for trying the example from a dev build and
 * for the e2e test.
 *
 *   node apps/cala/scripts/range-server.mjs <folder>... [--port 8790]
 *
 * Each folder's files are served from the root; a name in a later folder
 * shadows an earlier one (so a folder of `manifest.json` and `metaData.json`
 * can sit over the raw AVIs). Read-only: GET, HEAD and OPTIONS only.
 */
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The file for a URL path, from the last of `roots` that has it; null when none does. */
function locate(roots, urlPath) {
  const rel = decodeURIComponent(urlPath.replace(/^\/+/, ''));
  if (rel === '' || rel.split('/').some((s) => s === '..' || s === '')) return null;
  for (const root of [...roots].reverse()) {
    const p = join(root, rel);
    if (!p.startsWith(root + sep)) continue;
    try {
      const st = statSync(p);
      if (st.isFile()) return { path: p, size: st.size };
    } catch {
      // not in this folder
    }
  }
  return null;
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
  'Access-Control-Max-Age': '600',
};

/**
 * Serve `folders` (later ones shadow earlier ones) on `port` of 127.0.0.1.
 * Resolves with the server once it listens; `onRequest` sees each request's
 * method, path and Range header.
 */
export function startRangeServer(folders, port, onRequest) {
  const roots = folders.map((f) => resolve(f));
  const server = createServer((req, res) => {
    onRequest?.({ method: req.method, path: req.url, range: req.headers.range ?? null });
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors).end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, cors).end();
      return;
    }
    const file = locate(roots, new URL(req.url ?? '/', 'http://x').pathname);
    if (!file) {
      res.writeHead(404, cors).end();
      return;
    }
    const head = { ...cors, 'Accept-Ranges': 'bytes' };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (!m) {
      res.writeHead(200, { ...head, 'Content-Length': file.size });
      if (req.method === 'HEAD') res.end();
      else createReadStream(file.path).pipe(res);
      return;
    }
    let start = m[1] === '' ? file.size - Number(m[2]) : Number(m[1]);
    const end = m[1] === '' || m[2] === '' ? file.size - 1 : Math.min(Number(m[2]), file.size - 1);
    start = Math.max(0, start);
    if (start >= file.size || end < start) {
      res.writeHead(416, { ...head, 'Content-Range': `bytes */${file.size}` }).end();
      return;
    }
    res.writeHead(206, {
      ...head,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${file.size}`,
    });
    if (req.method === 'HEAD') res.end();
    else createReadStream(file.path, { start, end }).pipe(res);
  });
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => ok(server));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const pi = args.indexOf('--port');
  const port = pi < 0 ? 8790 : Number(args.splice(pi, 2)[1]);
  if (args.length === 0) {
    console.error('usage: range-server.mjs <folder>... [--port N]');
    process.exit(2);
  }
  await startRangeServer(args, port);
  console.log(`range-server: http://127.0.0.1:${port}/ serving ${args.join(', ')}`);
}
