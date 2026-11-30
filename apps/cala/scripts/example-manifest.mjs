#!/usr/bin/env node
/**
 * Prepare the hosted example recording: write `manifest.json` (and a
 * `metaData.json` when `--fps` or `--device-type` is given) into an output
 * folder, and print the AVIs to upload beside them. The raw folder is only read.
 *
 *   node apps/cala/scripts/example-manifest.mjs <raw-folder> <out-folder>
 *     [--files N] [--fps HZ] [--device-type TYPE] [--name NAME]
 *
 * `--files N` lists the first N numbered AVIs (`0.avi` ..), the whole series
 * by default; `--fps HZ` and `--device-type TYPE` (e.g. `Miniscope_V4_BNO`)
 * write a `metaData.json` with that `frameRate` and `deviceType`, for a
 * recording without one; `--name` is the folder name the example opens under
 * (default: the raw folder's name). Upload the printed AVIs and the files in
 * `<out-folder>` to one directory of the host; that directory's URL is
 * `VITE_CALA_EXAMPLE_URL`.
 */
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (key) => {
  const i = args.indexOf(key);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const fileCount = opt('--files');
const fps = opt('--fps');
const deviceType = opt('--device-type');
const nameOpt = opt('--name');
if (args.length !== 2) {
  console.error(
    'usage: example-manifest.mjs <raw-folder> <out-folder> [--files N] [--fps HZ] [--device-type TYPE] [--name NAME]',
  );
  process.exit(2);
}
const [rawDir, outDir] = args.map((a) => resolve(a));

const avis = readdirSync(rawDir)
  .map((f) => ({ f, m: /^(\d+)\.avi$/i.exec(f) }))
  .filter((x) => x.m)
  .sort((a, b) => Number(a.m[1]) - Number(b.m[1]))
  .map((x) => x.f);
if (avis.length === 0) {
  console.error(`no numbered .avi files in ${rawDir}`);
  process.exit(1);
}
const chosen = fileCount === undefined ? avis : avis.slice(0, Number(fileCount));

mkdirSync(outDir, { recursive: true });
const files = [];
if (fps !== undefined || deviceType !== undefined) {
  const hz = fps === undefined ? undefined : Number(fps);
  if (hz !== undefined && !(hz > 0)) {
    console.error(`bad --fps ${fps}`);
    process.exit(2);
  }
  const meta = `${JSON.stringify({ frameRate: hz, deviceType }, null, 2)}\n`;
  writeFileSync(join(outDir, 'metaData.json'), meta);
  files.push({ path: 'metaData.json', size: Buffer.byteLength(meta) });
}
for (const f of chosen) files.push({ path: f, size: statSync(join(rawDir, f)).size });

const name = nameOpt ?? basename(rawDir);
writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify({ name, files }, null, 2)}\n`);
const total = files.reduce((a, f) => a + f.size, 0);
console.log(
  `wrote ${join(outDir, 'manifest.json')}: ${files.length} files, ${(total / 1e9).toFixed(2)} GB`,
);
console.log('upload these from the raw folder beside it:');
for (const f of chosen) console.log(`  ${join(rawDir, f)}`);
