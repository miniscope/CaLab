// Loading a wasm-pack build of crates/solver (target web) in Node, and the tools' argument parser.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Loads `calab_solver.js` and its wasm from a wasm-pack output directory (e.g. crates/solver/pkg). */
export async function loadSolver(pkgDir) {
  const dir = resolve(pkgDir);
  const mod = await import(pathToFileURL(join(dir, 'calab_solver.js')).href);
  mod.initSync({ module: readFileSync(join(dir, 'calab_solver_bg.wasm')) });
  return mod;
}

/** `--key value` pairs into an object; a `--flag` with no value is the string 'true'. */
export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2);
    const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    o[k] = v;
  }
  return o;
}
