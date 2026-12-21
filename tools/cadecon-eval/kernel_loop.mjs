// CaDecon's kernel loop outside the app, on a wasm-pack build of the solver.
//
// Mirrors apps/cadecon/src/lib/iteration-manager.ts: seed phase, per-subset trace solves,
// per-subset free kernel (valid window) and bi-exponential fit warm-started from the previous
// iteration, median merge over trustworthy fits, kernel-shape RMSE stop with patience, final
// kernel = median shape of the last `selWindow` iterates; and the subset tiling of
// apps/cadecon/src/lib/subset-store.ts. Runs under Node 22.18 or later (type stripping for the
// two packages/compute modules it imports by path).
//
// Usage:
//   node kernel_loop.mjs --pkg SOLVER_PKG --data ROWS.f32 --rows N --cols T --fs HZ --out PREFIX
//     [--truth SPK.f32] [--meta META.json] [--true-kernel TAU_R,TAU_D]
//     [--subsets 8] [--coverage 0.25] [--aspect 1] [--seed 42] [--mfr 300] [--workers 4]
//     [--hp on|off] [--lp on|off] [--realign on|off]
//     [--start TAU_R,TAU_D]        skip the seed phase; the loop starts from this kernel
//     [--kernel TAU_R,TAU_D]       skip the loop; only the final pass at this kernel
//     [--run-to N]                 keep iterating past the stop, up to N iterations
//     [--settle TOL,N]             with --run-to: exit once the shape change stayed below TOL for N iterations
//     [--no-final]                 skip the final pass
//     [--twin TW.f32] [--kf-twin on] [--kf-refit on] [--twin-test-iters 1,2,...]
//
// --realign is the 13th argument of indeca_fit_biexponential in builds that have it; leave it out
// for builds that do not. --twin reads a trace with the same spikes and a fresh noise draw
// (gen_sims.mjs --twin). --kf-twin on: the kernel fit sees the twin's working trace (solved at the
// same kernel); the counts stay those of the solve on the data; alpha and baseline are refit by
// least squares on that trace. --kf-refit on: the same refit on the data's own working trace (the
// control for the refit alone). --twin-test-iters: the one-step noise-reuse test at these 1-based
// iterations (see twinTest), written to PREFIX.twin.json; it does not alter the loop.
//
// Writes PREFIX.json: args, subset rectangles, the seed, the trail (per iteration: solve kernel,
// merged kernel, shape RMSE, per-subset fits, truth metrics on the subset solves), stopAt, settleAt,
// the final kernel and, unless --no-final, the final pass's truth metrics (`final`; `finalStop` at
// the kernel the stop rule alone would ship, when --run-to ran past it).

import { readFileSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { loadSolver, parseArgs } from './solver-pkg.mjs';
import { countStats, freeStats, lagTolCorr, median, truthMetrics } from './metrics.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');

/** Convergence settings of the app's kernel loop (iteration-manager.ts defaults). */
const CONV = { tol: 0.005, patience: 3, minIters: 2, selWindow: 5, maxIter: 30 };
/** Free-kernel solve of the loop: iterations and tolerance (the app's). */
const KERNEL_ITERS = 200;
const KERNEL_TOL = 1e-4;
/** Free-kernel solve of the noise-reuse test: run to convergence, cold. */
const TEST_KERNEL_ITERS = 20000;
const TEST_KERNEL_TOL = 1e-10;

if (!isMainThread) {
  const solver = await loadSolver(workerData.pkg);
  const { hp, lp } = workerData;
  parentPort.on('message', (job) => {
    const r = solver.indeca_solve_trace(
      job.trace,
      job.tauR,
      job.tauD,
      job.fs,
      job.mfr,
      500,
      1e-4,
      hp,
      lp,
      new Float32Array(0),
      0.0,
    );
    const counts = new Float32Array(r.s_counts);
    const sfit = r.s_fit ? Float32Array.from(r.s_fit) : null;
    const filtered =
      job.wantFiltered && r.filtered_trace ? Float32Array.from(r.filtered_trace) : null;
    const transfer = [counts.buffer];
    if (sfit) transfer.push(sfit.buffer);
    if (filtered) transfer.push(filtered.buffer);
    parentPort.postMessage(
      {
        id: job.id,
        counts,
        sfit,
        filtered,
        alpha: r.alpha,
        baseline: r.baseline,
        threshold: r.threshold,
        pve: r.pve,
        iterations: r.iterations,
        converged: r.converged,
        capLimited: r.cap_limited,
        noSizeFit: r.no_size_fit,
        droppedSpikes: r.dropped_spikes,
      },
      transfer,
    );
  });
} else {
  await main();
}

function lcg(s) {
  let state = s;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return (state >>> 0) / 0x100000000;
  };
}

/** subset-store.ts sizing and tileSubsets, same behaviour. */
function subsetRectangles(K, T, N, coverage, aspect, seed) {
  const scale = Math.sqrt(coverage / K);
  const tSub = Math.min(T, Math.max(1, Math.min(T, Math.floor(T * scale * Math.sqrt(aspect)))));
  const nSub = Math.min(N, Math.max(1, Math.min(N, Math.floor((N * scale) / Math.sqrt(aspect)))));
  const rng = lcg(seed);
  const cols = Math.max(1, Math.floor(T / tSub));
  const rows = Math.max(1, Math.floor(N / nSub));
  const totalSlots = cols * rows;
  const slots = Array.from({ length: totalSlots }, (_, i) => i);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  const tileW = Math.floor(T / cols);
  const tileH = Math.floor(N / rows);
  const rects = [];
  for (let k = 0; k < Math.min(K, totalSlots); k++) {
    const col = slots[k] % cols;
    const row = Math.floor(slots[k] / cols);
    const effW = col === cols - 1 ? T - col * tileW : tileW;
    const effH = row === rows - 1 ? N - row * tileH : tileH;
    const tSlack = Math.max(0, effW - tSub);
    const nSlack = Math.max(0, effH - nSub);
    const tStart = col * tileW + Math.floor(rng() * (tSlack + 1));
    const cellStart = row * tileH + Math.floor(rng() * (nSlack + 1));
    rects.push({ tStart, tEnd: tStart + tSub, cellStart, cellEnd: cellStart + nSub, idx: k });
  }
  for (let k = totalSlots; k < K; k++) {
    const tStart = Math.floor(rng() * Math.max(1, T - tSub + 1));
    const cellStart = Math.floor(rng() * Math.max(1, N - nSub + 1));
    rects.push({ tStart, tEnd: tStart + tSub, cellStart, cellEnd: cellStart + nSub, idx: k });
  }
  return rects;
}

function isTrustworthy(r) {
  return r.fitMode !== 'Degenerate' && r.fitMode !== 'Empty';
}

/** The subset's solves in cell order (job completion order must not change any result). */
function byCell(map) {
  return [...map.entries()].sort((a, b) => a[0] - b[0]);
}

function readRows(path, N, T) {
  const b = readFileSync(path);
  if (b.byteLength < N * T * 4) throw new Error(`${path}: fewer than ${N} x ${T} float32 values`);
  return new Float32Array(b.buffer, b.byteOffset, N * T);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  for (const k of ['pkg', 'data', 'rows', 'cols', 'fs', 'out']) {
    if (!args[k]) throw new Error(`--${k} is required`);
  }
  const pkg = args.pkg;
  const N = Number(args.rows);
  const T = Number(args.cols);
  const fs = Number(args.fs);
  const K = Number(args.subsets ?? 8);
  const coverage = Number(args.coverage ?? 0.25);
  const aspect = Number(args.aspect ?? 1);
  const seed = Number(args.seed ?? 42);
  const mfr = Number(args.mfr ?? 300);
  const W = Number(args.workers ?? 4);
  const realign = args.realign === undefined ? null : args.realign === 'on';
  const hp = (args.hp ?? 'on') === 'on';
  const lp = (args.lp ?? 'on') === 'on';
  const start = args.start ? args.start.split(',').map(Number) : null;
  const meta = args.meta ? JSON.parse(readFileSync(args.meta, 'utf8')) : null;
  const alphaTrue = meta ? meta.alpha : null;
  const conv = { ...CONV };
  const runTo = args['run-to'] ? Number(args['run-to']) : null;
  if (runTo) conv.maxIter = runTo;
  const settle = args.settle ? args.settle.split(',').map(Number) : null;
  const [trR, trD] = (args['true-kernel'] ?? '0,0').split(',').map(Number);
  const testIters = args['twin-test-iters'] ? args['twin-test-iters'].split(',').map(Number) : [];
  const { tauToShape, shapeToTau } = await import(
    pathToFileURL(join(repo, 'packages/compute/src/kernel-shape.ts')).href
  );
  const { kernelShapeRmse, KERNEL_DURATION_MULTIPLE } = await import(
    pathToFileURL(join(repo, 'packages/compute/src/kernel-math.ts')).href
  );
  const solver = await loadSolver(pkg);

  const data = readRows(args.data, N, T);
  const row = (c, t0, t1) => data.slice(c * T + t0, c * T + t1);
  const twin = args.twin ? readRows(args.twin, N, T) : null;
  const trow = (c, t0, t1) => twin.slice(c * T + t0, c * T + t1);
  const truth = args.truth ? readRows(args.truth, N, T) : null;
  const kfTwin = args['kf-twin'] === 'on';
  const kfRefit = args['kf-refit'] === 'on';
  if (kfTwin && !twin) throw new Error('--kf-twin needs --twin');
  if (testIters.length && !(twin && truth && trD > 0)) {
    throw new Error('--twin-test-iters needs --twin, --truth and --true-kernel');
  }
  const cap = Math.max(1, Math.round(mfr / fs));

  /** Truth metrics on the subset solves of one iteration; cap binding from the counts alone. */
  const subsetMetrics = (perSubset, rects, tD = 0) => {
    const pairs = [];
    let bound = 0;
    let nSub = 0;
    let capLim = 0;
    let nSolve = 0;
    let noFit = 0;
    rects.forEach((rect, si) => {
      let busiest = 0;
      for (const [c, r] of byCell(perSubset[si])) {
        for (const v of r.counts) if (v > busiest) busiest = v;
        if (r.capLimited !== undefined) {
          nSolve++;
          if (r.capLimited) capLim++;
          if (r.noSizeFit) noFit++;
        }
        if (truth) {
          const g = truth.slice(c * T + rect.tStart, c * T + rect.tEnd);
          pairs.push({ c: r.counts, f: r.sfit, g, cell: c, alpha: r.alpha });
        }
      }
      nSub++;
      if (busiest >= cap) bound++;
    });
    const m = truth
      ? { ...truthMetrics(pairs, fs), ...countStats(pairs, Math.ceil(2 * tD * fs), alphaTrue) }
      : {};
    return {
      ...m,
      capBinding: nSub ? bound / nSub : null,
      capLimitedFrac: nSolve ? capLim / nSolve : null,
      noSizeFitFrac: nSolve ? noFit / nSolve : null,
    };
  };

  // Worker pool for trace solves.
  const workers = Array.from(
    { length: W },
    () => new Worker(fileURLToPath(import.meta.url), { workerData: { pkg, hp, lp } }),
  );
  const pending = new Map();
  let nextId = 0;
  const queue = [];
  const idle = [...workers];
  for (const w of workers) {
    w.on('message', (m) => {
      const cb = pending.get(m.id);
      pending.delete(m.id);
      idle.push(w);
      pump();
      cb(m);
    });
    w.on('error', (e) => {
      console.error('worker error', e);
      process.exit(1);
    });
  }
  function pump() {
    while (idle.length && queue.length) {
      const w = idle.pop();
      const job = queue.shift();
      w.postMessage(job, [job.trace.buffer]);
    }
  }
  const solve = (trace, tauR, tauD, wantFiltered) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      queue.push({ id, trace, tauR, tauD, fs, mfr, wantFiltered });
      pump();
    });

  /** build_kernel at fs (h[0] = 0, peak 1) convolved with counts. */
  const convolveK = (cnt, tr, td) => {
    const len = Math.max(2, Math.ceil(13.8155 * td * fs));
    const h = new Float64Array(len);
    let pk = 0;
    for (let i = 0; i < len; i++) {
      h[i] = Math.exp(-i / fs / td) - Math.exp(-i / fs / tr);
      if (h[i] > pk) pk = h[i];
    }
    const y = new Float32Array(cnt.length);
    for (let t = 0; t < cnt.length; t++) {
      if (cnt[t] === 0) continue;
      for (let i = 0; i < len && t + i < cnt.length; i++) y[t + i] += (cnt[t] * h[i]) / pk;
    }
    return y;
  };
  const padOf = (n, td) => Math.min(Math.ceil(2 * td * fs), Math.floor(n / 4));
  /** Least squares alpha, baseline of y against conv over [pad, n - pad); alpha < 0 gives alpha 0. */
  const lsqPad = (cv, y, pad) => {
    const n = y.length;
    let m = 0,
      sc = 0,
      sy = 0,
      scc = 0,
      scy = 0;
    for (let i = pad; i < n - pad; i++) {
      m++;
      sc += cv[i];
      sy += y[i];
      scc += cv[i] * cv[i];
      scy += cv[i] * y[i];
    }
    const det = scc * m - sc * sc;
    if (m === 0 || Math.abs(det) < 1e-30) return { a: 0, b: m ? sy / m : 0 };
    const a = (scy * m - sc * sy) / det;
    return a < 0 ? { a: 0, b: sy / m } : { a, b: (scc * sy - sc * scy) / det };
  };

  const fullPass = async (tR, tD) => {
    const res = new Array(N);
    await Promise.all(
      Array.from({ length: N }, (_, c) =>
        solve(row(c, 0, T), tR, tD, false).then((r) => {
          res[c] = r;
        }),
      ),
    );
    const pairs = res.map((r, c) => ({
      c: r.counts,
      f: r.sfit,
      g: truth ? truth.subarray(c * T, (c + 1) * T) : null,
      cell: c,
      alpha: r.alpha,
    }));
    let totalCounts = 0;
    for (const r of res) for (const v of r.counts) totalCounts += v;
    let trueTotal = 0;
    if (truth) for (const v of truth) trueTotal += v;
    return {
      tauRise: tR,
      tauDecay: tD,
      totalCounts,
      // Whole-trace count number against truth; countStats' countRatio excludes the edge pads.
      ...(truth
        ? { trueTotal, countRatioAll: trueTotal > 0 ? totalCounts / trueTotal : null }
        : {}),
      ...(truth
        ? {
            ...truthMetrics(pairs, fs),
            ...countStats(pairs, Math.ceil(2 * tD * fs), alphaTrue),
            corrLagTol: lagTolCorr(pairs),
          }
        : {}),
      capLimitedFrac: res.filter((r) => r.capLimited).length / N,
    };
  };

  const t0 = Date.now();
  const out = { args, N, T, fs, K, coverage, aspect, seed, mfr, conv, trail: [] };
  let tauR = 0.2;
  let tauD = 1.0;
  let convergedAt = null;
  let stopAt = null;
  let iterations = 0;

  if (args.kernel) {
    [tauR, tauD] = args.kernel.split(',').map(Number);
    out.fixedKernel = true;
  } else {
    const rects = subsetRectangles(K, T, N, coverage, aspect, seed);
    out.rects = rects;
    let kernelLength = 0;

    /** Free kernel and bi-exponential fit per subset (iteration-manager.ts's kernel step). */
    const kernelJobs = (perSubset, kLen, prevKernels, prevBiexp, validTauD, curR, curD) => {
      const res = [];
      rects.forEach((rect, si) => {
        const cells = [];
        let total = 0;
        for (let c = rect.cellStart; c < rect.cellEnd; c++) {
          const r = perSubset[si].get(c);
          if (!r) continue;
          if (r.alpha === 0 || r.counts.every((v) => v === 0)) continue;
          if (r.filteredKf) {
            const y = r.filteredKf;
            const { a, b } = lsqPad(convolveK(r.counts, curR, curD), y, padOf(y.length, curD));
            if (a > 0) {
              cells.push({ tr: y, s: r.counts, alpha: a, baseline: b });
              total += y.length;
            }
            continue;
          }
          const tr = r.filtered ?? row(c, rect.tStart, rect.tEnd);
          cells.push({ tr, s: r.counts, alpha: r.alpha, baseline: r.baseline });
          total += tr.length;
        }
        if (cells.length === 0) return;
        const tf = new Float32Array(total);
        const sf = new Float32Array(total);
        const tl = new Uint32Array(cells.length);
        const al = new Float64Array(cells.length);
        const bl = new Float64Array(cells.length);
        let off = 0;
        cells.forEach((v, i) => {
          tf.set(v.tr, off);
          sf.set(v.s, off);
          tl[i] = v.tr.length;
          al[i] = v.alpha;
          bl[i] = v.baseline;
          off += v.tr.length;
        });
        // Iterations fit on each subset's valid window (validTauD = the tau_d the trace solves
        // used); the seed passes validTauD = 0 (plain fit), as the app does.
        let hFree;
        let validWindowFallback = false;
        const warmK = prevKernels?.[si] ?? new Float32Array(0);
        if (validTauD > 0) {
          const fit = solver.indeca_estimate_kernel_valid(
            tf,
            sf,
            tl,
            al,
            bl,
            kLen,
            KERNEL_ITERS,
            KERNEL_TOL,
            warmK,
            0,
            validTauD,
            fs,
          );
          hFree = Float32Array.from(fit.kernel);
          validWindowFallback = fit.fell_back;
        } else {
          hFree = new Float32Array(
            solver.indeca_estimate_kernel(
              tf,
              sf,
              tl,
              al,
              bl,
              kLen,
              KERNEL_ITERS,
              KERNEL_TOL,
              warmK,
              0,
            ),
          );
        }
        const w = prevBiexp?.[si];
        const fitArgs = [
          hFree,
          fs,
          true,
          0,
          w?.tauRise ?? 0,
          w?.tauDecay ?? 0,
          w?.tauRiseFast ?? 0,
          w?.tauDecayFast ?? 0,
          w?.beta ?? 0,
          w?.betaFast ?? 0,
          w?.residual ?? 0,
          w != null,
        ];
        if (realign !== null) fitArgs.push(realign);
        const b = solver.indeca_fit_biexponential(...fitArgs);
        res.push({
          subsetIdx: si,
          hFree,
          tauRise: b.tau_rise,
          tauDecay: b.tau_decay,
          beta: b.beta,
          residual: b.residual,
          tauRiseFast: b.tau_rise_fast,
          tauDecayFast: b.tau_decay_fast,
          betaFast: b.beta_fast,
          fitMode: b.fit_mode,
          countShift: b.count_shift ?? null,
          peakFrame: hFree.reduce((bi, v, i, a) => (v > a[bi] ? i : bi), 0),
          free: freeStats(hFree),
          validWindowFallback,
          nCells: cells.length,
        });
      });
      return res;
    };

    /** Converged cold free kernel over `cells` on the valid window of `winTd`. */
    const testKernel = (cells, winTd) => {
      if (!cells.length) return null;
      let total = 0;
      for (const v of cells) total += v.tr.length;
      const tf = new Float32Array(total);
      const sf = new Float32Array(total);
      const tl = new Uint32Array(cells.length);
      const al = new Float64Array(cells.length);
      const bl = new Float64Array(cells.length);
      let off = 0;
      cells.forEach((v, i) => {
        tf.set(v.tr, off);
        sf.set(v.s, off);
        tl[i] = v.tr.length;
        al[i] = v.alpha;
        bl[i] = v.baseline;
        off += v.tr.length;
      });
      const fit = solver.indeca_estimate_kernel_valid(
        tf,
        sf,
        tl,
        al,
        bl,
        kernelLength,
        TEST_KERNEL_ITERS,
        TEST_KERNEL_TOL,
        new Float32Array(0),
        0,
        winTd,
        fs,
      );
      return { h: Array.from(fit.kernel), fellBack: fit.fell_back, nCells: cells.length };
    };

    /**
     * One-step noise-reuse test at the loop's state (solve kernel sR, sD). Per subset, a converged
     * cold free kernel and the crate's cold bi-exponential fit for four (trace, counts) arms:
     * `same|loop` (the data's working trace, the loop's counts), `twin|loop` (the twin's working
     * trace at the same kernel, the loop's counts), `same|truth` and `twin|truth` (true counts).
     * Alpha and baseline are refit per cell on the valid window of max(sD, true tau_d).
     * `same|loop|shipAB` keeps the solve's own alpha and baseline on the state's window, and
     * `loopOwn` is the loop's own free kernel and fit of this iteration.
     */
    async function twinTest(perSubset, kr, it, sR, sD) {
      const win = Math.max(sD, trD);
      const tw = rects.map(() => new Map());
      const jobs = [];
      rects.forEach((rect, si) => {
        for (const [c] of byCell(perSubset[si])) {
          jobs.push(
            solve(trow(c, rect.tStart, rect.tEnd), sR, sD, true).then((q) => tw[si].set(c, q)),
          );
        }
      });
      await Promise.all(jobs);
      const coldFit = (h) => {
        const b = solver.indeca_fit_biexponential(
          Float32Array.from(h),
          fs,
          true,
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          false,
        );
        return {
          tauRise: b.tau_rise,
          tauDecay: b.tau_decay,
          beta: b.beta,
          tauRiseFast: b.tau_rise_fast,
          tauDecayFast: b.tau_decay_fast,
          betaFast: b.beta_fast,
          fitMode: b.fit_mode,
        };
      };
      const o = {
        iter: it,
        state: [sR, sD],
        trueK: [trR, trD],
        win,
        kLen: kernelLength,
        subsets: [],
      };
      rects.forEach((rect, si) => {
        const by = {};
        const add = (name, v) => {
          (by[name] ??= []).push(v);
        };
        let nLoop = 0,
          sumLoop = 0,
          sumTrue = 0;
        for (const [c, r] of byCell(perSubset[si])) {
          const g = truth.slice(c * T + rect.tStart, c * T + rect.tEnd);
          const pW = padOf(g.length, win);
          const tf = Float32Array.from(tw[si].get(c).filtered);
          const kS = convolveK(r.counts, sR, sD);
          const kT = convolveK(g, trR, trD);
          const loopOk = !(r.alpha === 0 || r.counts.every((v) => v === 0));
          for (const [tn, y] of [
            ['same', r.filtered],
            ['twin', tf],
          ]) {
            if (loopOk) {
              const { a, b } = lsqPad(kS, y, pW);
              if (a > 0) add(`${tn}|loop`, { tr: y, s: r.counts, alpha: a, baseline: b });
            }
            if (!g.every((v) => v === 0)) {
              const { a, b } = lsqPad(kT, y, pW);
              if (a > 0) add(`${tn}|truth`, { tr: y, s: g, alpha: a, baseline: b });
            }
          }
          if (loopOk) {
            add('same|loop|shipAB', {
              tr: r.filtered,
              s: r.counts,
              alpha: r.alpha,
              baseline: r.baseline,
            });
            nLoop++;
            for (const v of r.counts) sumLoop += v;
            for (const v of g) sumTrue += v;
          }
        }
        const sub = { si, arms: {}, countRatio: sumTrue > 0 ? sumLoop / sumTrue : null, nLoop };
        const loopFit = kr.find((q) => q.subsetIdx === si);
        if (loopFit) {
          sub.arms.loopOwn = {
            h: Array.from(loopFit.hFree),
            fit: { tauRise: loopFit.tauRise, tauDecay: loopFit.tauDecay, fitMode: loopFit.fitMode },
          };
        }
        for (const [name, cells] of Object.entries(by)) {
          const f = testKernel(cells, name === 'same|loop|shipAB' ? sD : win);
          if (f) {
            f.fit = coldFit(f.h);
            sub.arms[name] = f;
          }
        }
        o.subsets.push(sub);
      });
      console.error(`twin test at iteration ${it} done`);
      return o;
    }

    if (start) {
      [tauR, tauD] = start;
      out.seed = { tauR, tauD, start: true };
    } else {
      // Seed phase.
      const seedRes = rects.map(() => new Map());
      rects.forEach((rect, si) => {
        for (let c = rect.cellStart; c < rect.cellEnd; c++) {
          const r = solver.seed_trace(row(c, rect.tStart, rect.tEnd), fs);
          seedRes[si].set(c, {
            counts: new Float32Array(r.s_counts),
            alpha: r.alpha,
            baseline: r.baseline,
            filtered: null,
          });
        }
      });
      const seedKernelLength = Math.max(10, Math.min(200, Math.ceil(1.5 * fs)));
      const seedK = kernelJobs(seedRes, seedKernelLength, undefined, undefined, 0, tauR, tauD);
      const trustSeed = seedK.filter(isTrustworthy);
      if (trustSeed.length > 0) {
        tauR = median(trustSeed.map((r) => r.tauRise));
        tauD = median(trustSeed.map((r) => r.tauDecay));
      }
      out.seed = {
        tauR,
        tauD,
        fits: seedK.map(({ hFree, ...r }) => r),
        metrics: subsetMetrics(seedRes, rects),
      };
    }
    kernelLength = Math.max(10, Math.ceil(KERNEL_DURATION_MULTIPLE * tauD * fs));

    let prevKernels, prevBiexp;
    let prevShape = tauToShape(tauR, tauD);
    let prevTauR = tauR;
    let prevTauD = tauD;
    let stable = 0;
    let firstStable = null;
    const shapeTrail = [];
    const twinDumps = [];
    let settleRun = 0;
    let settleAt = null;
    for (let iter = 0; iter < conv.maxIter; iter++) {
      iterations = iter + 1;
      const perSubset = rects.map(() => new Map());
      const jobs = [];
      rects.forEach((rect, si) => {
        for (let c = rect.cellStart; c < rect.cellEnd; c++) {
          jobs.push(
            solve(row(c, rect.tStart, rect.tEnd), tauR, tauD, true).then(async (r) => {
              if (kfTwin) {
                const ro = await solve(trow(c, rect.tStart, rect.tEnd), tauR, tauD, true);
                r.filteredKf = Float32Array.from(ro.filtered);
              } else if (kfRefit) r.filteredKf = Float32Array.from(r.filtered);
              perSubset[si].set(c, { ...r, cell: c });
            }),
          );
        }
      });
      await Promise.all(jobs);
      const curR = tauR;
      const curD = tauD;
      const kr = kernelJobs(perSubset, kernelLength, prevKernels, prevBiexp, tauD, curR, curD);
      if (testIters.includes(iter + 1)) {
        twinDumps.push(await twinTest(perSubset, kr, iter + 1, tauR, tauD));
        writeFileSync(`${args.out}.twin.json`, JSON.stringify(twinDumps));
      }
      if (kr.length === 0) break;
      prevKernels = new Array(rects.length);
      prevBiexp = new Array(rects.length);
      for (const r of kr) {
        const { hFree, subsetIdx, ...warm } = r;
        prevKernels[subsetIdx] = new Float32Array(hFree);
        prevBiexp[subsetIdx] = warm;
      }
      const trusted = kr.filter(isTrustworthy);
      const voting = trusted.length > 0 ? trusted : kr;
      tauR = median(voting.map((r) => r.tauRise));
      tauD = median(voting.map((r) => r.tauDecay));
      const shape = tauToShape(tauR, tauD);
      const rmse = shape && prevShape ? kernelShapeRmse(prevTauR, prevTauD, tauR, tauD, fs) : null;
      if (shape)
        shapeTrail.push({ tauRise: tauR, tauDecay: tauD, tPeak: shape.tPeak, fwhm: shape.fwhm });
      out.trail.push({
        iteration: iter + 1,
        solveTauR: curR,
        solveTauD: curD,
        tauRise: tauR,
        tauDecay: tauD,
        tPeak: shape?.tPeak ?? null,
        fwhm: shape?.fwhm ?? null,
        kernelRmse: rmse,
        degenerate: kr.length - trusted.length,
        subsets: kr.map(({ hFree, ...r }) => r),
        metrics: subsetMetrics(perSubset, rects, curD),
        elapsedS: (Date.now() - t0) / 1000,
      });
      console.error(
        `iter ${iter + 1}: tauR=${(tauR * 1000).toFixed(1)}ms tauD=${(tauD * 1000).toFixed(1)}ms rmse=${rmse?.toFixed(4)} t=${((Date.now() - t0) / 1000).toFixed(0)}s`,
      );
      if (rmse !== null && iter + 1 >= conv.minIters && rmse < conv.tol) {
        if (stable === 0) firstStable = iter + 1;
        stable++;
      } else {
        stable = 0;
        firstStable = null;
      }
      if (shape) {
        prevShape = shape;
        prevTauR = tauR;
        prevTauD = tauD;
      }
      if (settle) {
        settleRun = rmse !== null && rmse < settle[0] ? settleRun + 1 : 0;
        if (settleRun >= settle[1] && settleAt === null) settleAt = iter + 1;
      }
      if (stable >= conv.patience && stopAt === null) {
        convergedAt = firstStable;
        stopAt = iter + 1;
        // The kernel the app's stop rule would ship: median shape of the last selWindow iterates.
        const tail = shapeTrail.slice(-Math.max(1, conv.selWindow));
        const tau = shapeToTau(median(tail.map((q) => q.tPeak)), median(tail.map((q) => q.fwhm)));
        out.stopKernel = tau
          ? { tauRise: tau.tauRise, tauDecay: tau.tauDecay }
          : { tauRise: tauR, tauDecay: tauD };
        if (!runTo) break;
      }
      if (settleAt !== null && stopAt !== null) break;
    }
    out.settleAt = settleAt;
    if (shapeTrail.length > 0) {
      const tail = shapeTrail.slice(-Math.max(1, conv.selWindow));
      const tau = shapeToTau(median(tail.map((s) => s.tPeak)), median(tail.map((s) => s.fwhm)));
      if (tau) {
        tauR = tau.tauRise;
        tauD = tau.tauDecay;
      } else {
        tauR = median(tail.map((s) => s.tauRise));
        tauD = median(tail.map((s) => s.tauDecay));
      }
    }
  }
  out.kernel = { tauRise: tauR, tauDecay: tauD, ...(tauToShape(tauR, tauD) ?? {}) };
  if (trD > 0) out.trueKernel = { tauRise: trR, tauDecay: trD, ...tauToShape(trR, trD) };
  out.iterations = iterations;
  out.convergedAt = convergedAt;
  out.stopAt = stopAt;
  out.loopSeconds = (Date.now() - t0) / 1000;
  console.error(
    `kernel tauR=${(tauR * 1000).toFixed(1)}ms tauD=${(tauD * 1000).toFixed(1)}ms converged at ${convergedAt}`,
  );

  if (args['no-final'] !== 'true') {
    out.final = await fullPass(tauR, tauD);
    if (runTo && out.stopKernel) {
      out.finalStop = await fullPass(out.stopKernel.tauRise, out.stopKernel.tauDecay);
    }
  }
  out.totalSeconds = (Date.now() - t0) / 1000;
  writeFileSync(`${args.out}.json`, JSON.stringify(out));
  console.error(`done in ${out.totalSeconds.toFixed(0)}s`);
  for (const w of workers) await w.terminate();
}
