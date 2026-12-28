// Simulated recordings from the solver's own simulator (the one CaDecon's demo uses).
//
// Usage:
//   node gen_sims.mjs --pkg SOLVER_PKG --out-dir DIR --size S|M|L --cells "slow_dense_6 fast_dense_25"
//                     --seeds 1-10 [--twin] [--twin-pkg PATCHED_PKG]
//
// Writes, per cell and seed, DIR/<size>/<cell>_s<seed>.f32 (raw traces, rows x frames, float32),
// .spk.f32 (true spike counts per frame) and .meta.json (config, rate, per-row alpha, noise sigma and
// single-spike SNR). --twin also writes <cell>_s<seed>_tw.f32 and _tw.meta.json: the same spikes,
// alpha and drift with a fresh noise draw at the same SNR. The twin needs a solver build with
// twin-noise.patch (--twin-pkg; see README.md). Existing files are kept.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSeeds, simConfig } from './presets.mjs';
import { loadSolver, parseArgs } from './solver-pkg.mjs';

/** Noise re-seed of the twin draw; any non-zero value gives a draw independent of the data's. */
const TWIN_RESEED = 1;

function writeSim(solver, cfg, prefix, withSpikes) {
  const r = solver.simulate_traces(cfg);
  const N = cfg.num_cells;
  const T = cfg.num_timepoints;
  const raw = Float32Array.from(r.traces);
  writeFileSync(`${prefix}.f32`, Buffer.from(raw.buffer));
  let spikes = 0;
  if (withSpikes) {
    const spk = new Float32Array(N * T);
    r.ground_truth.forEach((g, c) => spk.set(g.spikes, c * T));
    writeFileSync(`${prefix}.spk.f32`, Buffer.from(spk.buffer));
    for (const v of spk) spikes += v;
  }
  const meta = {
    cfg,
    rateHz: withSpikes ? spikes / N / (T / cfg.fs_hz) : null,
    snr1ap: r.ground_truth.map((g) => g.snr_1ap),
    noiseSigma: r.ground_truth.map((g) => g.noise_sigma),
    alpha: r.ground_truth.map((g) => g.alpha),
  };
  writeFileSync(`${prefix}.meta.json`, JSON.stringify(meta));
  return meta;
}

const args = parseArgs(process.argv.slice(2));
for (const k of ['pkg', 'out-dir', 'size', 'cells', 'seeds']) {
  if (!args[k]) throw new Error(`--${k} is required`);
}
const solver = await loadSolver(args.pkg);
const twinSolver = args.twin === 'true' ? await loadSolver(args['twin-pkg'] ?? args.pkg) : null;
const dir = join(args['out-dir'], args.size);
mkdirSync(dir, { recursive: true });
for (const cell of args.cells.split(/[\s,]+/).filter(Boolean)) {
  for (const seed of parseSeeds(args.seeds)) {
    const prefix = join(dir, `${cell}_s${seed}`);
    if (!existsSync(`${prefix}.f32`)) {
      const m = writeSim(solver, simConfig({ cell, size: args.size, seed }), prefix, true);
      console.log(prefix, 'rate Hz', m.rateHz.toFixed(2));
    }
    if (twinSolver && !existsSync(`${prefix}_tw.f32`)) {
      const cfg = simConfig({ cell, size: args.size, seed, noiseReseed: TWIN_RESEED });
      writeSim(twinSolver, cfg, `${prefix}_tw`, false);
      const tw = readFileSync(`${prefix}_tw.f32`);
      const da = readFileSync(`${prefix}.f32`);
      if (tw.equals(da)) {
        throw new Error(
          `${prefix}_tw.f32 equals the data: the twin build ignores noise_reseed (apply twin-noise.patch)`,
        );
      }
      console.log(`${prefix}_tw`);
    }
  }
}
