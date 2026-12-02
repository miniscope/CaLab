/**
 * Writes CaBaNA's example animal as a real folder to open with "Open animal folder":
 * `npm run example-project -w apps/cabana -- <outdir> [minutes]`. Two sessions (default 15 min at
 * 30 fps): cala exports, CaDecon activity and an imported behaviour with a position, center and
 * periphery epochs and jittered tones. Session A has 24 cells: 8 place cells, 6 tone-excited,
 * 2 tone-suppressed, 4 that follow the center zone and 4 untuned.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runnerImport } from 'vite';

// Vite's module runner resolves the workspace packages (extensionless TS imports) that Node cannot.
const { module: example } = await runnerImport<
  typeof import('../src/lib/examples/example-project.ts')
>(resolve(import.meta.dirname, '../src/lib/examples/example-project.ts'), {
  configFile: false,
  logLevel: 'error',
});
const { FPS, exampleAnimalFiles } = example;

const [out, minutesArg] = process.argv.slice(2);
if (!out) {
  console.error('usage: example-project <outdir> [minutes]');
  process.exit(2);
}
const minutes = minutesArg ? Number(minutesArg) : 15;
if (!(minutes > 0)) {
  console.error('minutes must be positive');
  process.exit(2);
}
const animal = join(resolve(out), 'mouse1');
const files = await exampleAnimalFiles({ frames: Math.round(minutes * 60 * FPS), rich: true });
let bytes = 0;
for (const [path, data] of files) {
  mkdirSync(dirname(join(animal, path)), { recursive: true });
  writeFileSync(join(animal, path), data);
  bytes += data.length;
}
console.log(`${files.size} files, ${(bytes / 1e6).toFixed(1)} MB written to ${animal}`);
