// Runs kernel_loop.mjs over cells x seeds x arms, one run at a time; finished runs are skipped.
//
// Usage:
//   node run_arms.mjs --pkg SOLVER_PKG [--alt-pkg OTHER_PKG] --sims DIR --out-dir DIR --size S|M|L
//     --cells "slow_dense_6 fast_dense_25" --seeds 1-10 --arms main,twin
//     [--workers 4] [--run-to 120] [--settle 0.0005,10] [--final]
//
// Sims come from gen_sims.mjs (DIR/<size>/<cell>_s<seed>.*; the twin arms need --twin there).
// Each run writes OUT/<size>/<cell>_s<seed>_<arm>.json (and .twin.json for the test arms); a run
// that fails leaves its stderr in .log. Arms:
//   main      the loop on --pkg
//   realign   the loop on --alt-pkg with --realign on (a build whose bi-exponential fit takes it)
//   alt       the loop on --alt-pkg, no extra flags
//   twin      main, kernel fit on the twin's working trace (--kf-twin on)
//   twinrl    realign and twin together
//   refit     main, alpha and baseline refit on the data's own working trace (control for twin)
//   truek     no loop: the final pass at the true kernel (reference for the downstream scores)
//   test-true one loop iteration from the true kernel, with the noise-reuse test at iteration 1
//   test-seed the loop from the seed for 8 iterations, with the noise-reuse test at each
// The loop arms run to --run-to iterations (default 120) and exit at --settle; `--run-to app`
// stops where the app stops (its stop rule, at most 30 iterations). --final adds the final pass
// (downstream scores) to them.

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SIZES, parseCell, parseSeeds } from './presets.mjs';
import { parseArgs } from './solver-pkg.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = parseArgs(process.argv.slice(2));
for (const k of ['pkg', 'sims', 'out-dir', 'size', 'cells', 'seeds', 'arms']) {
  if (!args[k]) throw new Error(`--${k} is required`);
}
const size = SIZES[args.size];
if (!size) throw new Error(`bad size '${args.size}'`);
const runTo = args['run-to'] ?? '120';
const settle = args.settle ?? '0.0005,10';
const workers = args.workers ?? '4';
const outDir = join(args['out-dir'], args.size);
mkdirSync(outDir, { recursive: true });

function armArgs(arm, sim, tk) {
  const alt = () => {
    if (!args['alt-pkg']) throw new Error(`arm ${arm} needs --alt-pkg`);
    return args['alt-pkg'];
  };
  const loop = [
    ...(runTo === 'app' ? [] : ['--run-to', runTo, '--settle', settle]),
    ...(args.final ? [] : ['--no-final']),
  ];
  const twin = ['--twin', `${sim}_tw.f32`, '--kf-twin', 'on'];
  switch (arm) {
    case 'main':
      return ['--pkg', args.pkg, ...loop];
    case 'realign':
      return ['--pkg', alt(), '--realign', 'on', ...loop];
    case 'alt':
      return ['--pkg', alt(), ...loop];
    case 'twin':
      return ['--pkg', args.pkg, ...twin, ...loop];
    case 'twinrl':
      return ['--pkg', alt(), '--realign', 'on', ...twin, ...loop];
    case 'refit':
      return ['--pkg', args.pkg, '--kf-refit', 'on', ...loop];
    case 'truek':
      return ['--pkg', args.pkg, '--kernel', tk];
    case 'test-true':
      return ['--pkg', args.pkg, '--twin', `${sim}_tw.f32`, '--start', tk, '--run-to', '1'].concat([
        '--twin-test-iters',
        '1',
        '--no-final',
      ]);
    case 'test-seed':
      return ['--pkg', args.pkg, '--twin', `${sim}_tw.f32`, '--run-to', '8'].concat([
        '--twin-test-iters',
        '1,2,3,4,5,6,7,8',
        '--no-final',
      ]);
    default:
      throw new Error(`unknown arm '${arm}'`);
  }
}

let failed = 0;
for (const cell of args.cells.split(/[\s,]+/).filter(Boolean)) {
  const c = parseCell(cell);
  const tk = `${c.tauRise},${c.tauDecay}`;
  for (const seed of parseSeeds(args.seeds)) {
    const sim = join(args.sims, args.size, `${cell}_s${seed}`);
    for (const arm of args.arms.split(',')) {
      const out = join(outDir, `${cell}_s${seed}_${arm}`);
      if (existsSync(`${out}.json`)) continue;
      const argv = [
        join(here, 'kernel_loop.mjs'),
        ...['--data', `${sim}.f32`, '--truth', `${sim}.spk.f32`, '--meta', `${sim}.meta.json`],
        ...['--rows', String(size.rows), '--cols', String(size.frames), '--fs', String(size.fs)],
        ...['--workers', workers, '--true-kernel', tk, '--out', out],
        ...armArgs(arm, sim, tk),
      ];
      const t0 = Date.now();
      const r = spawnSync(process.execPath, argv, { encoding: 'utf8', maxBuffer: 1 << 28 });
      if (r.status === 0) {
        rmSync(`${out}.log`, { force: true });
        console.log(`done ${cell} s${seed} ${arm} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      } else {
        writeFileSync(`${out}.log`, r.stderr ?? String(r.error));
        console.log(`FAIL ${cell} s${seed} ${arm} (see ${out}.log)`);
        failed++;
      }
    }
  }
}
console.log(failed ? `${failed} runs failed` : 'all done');
process.exitCode = failed ? 1 : 0;
