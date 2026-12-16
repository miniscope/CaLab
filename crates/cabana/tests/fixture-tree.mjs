/**
 * Reads a fixture folder back into one JSON document: each `<key>.json` holds that key's value,
 * and each subfolder is a key whose value is split further (see the folder's README). Keeps every
 * fixture file under 500 lines. The Rust twin is `common/fixture_tree.rs`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function loadTree(dir) {
  const out = {};
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  );
  for (const e of entries) {
    const path = join(dir, e.name);
    if (e.isDirectory()) out[e.name] = loadTree(path);
    else if (e.name.endsWith('.json'))
      out[e.name.slice(0, -5)] = JSON.parse(readFileSync(path, 'utf8'));
  }
  return out;
}
