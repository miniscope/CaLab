// Trace-solve throughput with K solver threads at once (Node worker_threads, one WASM instance,
// library and engine each): do K concurrent solvers keep their single-thread speed? Frames are
// synthetic (the library's footprints times random activity plus Gaussian noise), so absolute
// ms differ from real data; the ratio across K is the result. Measurement only.
//
//   node --experimental-transform-types --import ./tools/cala-eval/json_import_hook.mjs \
//     tools/cala-eval/extract_solver_threads.mjs <lib.bin> <calab-run.json> [K list, e.g. 1,2,4,8] [seconds]
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { performance } from 'node:perf_hooks';

const here = import.meta.dirname;
const app = resolve(here, '../../apps/cala/src/lib');

if (isMainThread) {
  const [lib, run, ks = '1,2,4,6,8,12', secs = '6'] = process.argv.slice(2);
  for (const k of ks.split(',').map(Number)) {
    const ws = Array.from(
      { length: k },
      (_, i) =>
        new Worker(new URL(import.meta.url), {
          workerData: { lib, run, secs: Number(secs), seed: i + 1 },
          execArgv: process.execArgv,
        }),
    );
    const res = await Promise.all(
      ws.map((w) => new Promise((ok, no) => (w.on('message', ok), w.on('error', no)))),
    );
    await Promise.all(ws.map((w) => w.terminate()));
    const ms = res.map((r) => r.msPerFrame);
    const mean = ms.reduce((a, b) => a + b, 0) / k;
    console.log(
      JSON.stringify({
        threads: k,
        msPerFrameMean: mean,
        msPerFrame: ms,
        aggregateFps: res.reduce((a, r) => a + 1000 / r.msPerFrame, 0),
      }),
    );
  }
  process.exit(0);
} else {
  const { initCalaWasm, TraceEngine, TraceLibrary } = await import(join(app, 'cala-wasm.ts'));
  const { paramsHandle, resolveRunParams } = await import(join(app, 'params-handle.ts'));
  const { runParams } = await import(join(app, 'run-params.ts'));
  await initCalaWasm(readFileSync(resolve(here, '../../crates/cala/pkg/calab_cala_bg.wasm')));
  const lib = TraceLibrary.fromBytes(new Uint8Array(readFileSync(workerData.lib)));
  const runRec = JSON.parse(readFileSync(workerData.run, 'utf8'));
  const W = 600;
  const H = 600;
  const PX = W * H;
  const info = { width: W, height: H, fps: 29.786, frameCount: 1e5, bitDepth: 8 };
  const params = paramsHandle(runParams(resolveRunParams(runRec.config.requested, info)).json);
  const starts = lib.supportStarts();
  const pix = lib.supportPixels();
  const vals = lib.footprintValues();
  const n = lib.cellCount;
  let s = workerData.seed >>> 0;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const B = 8;
  const batches = [];
  const act = new Float32Array(n);
  for (let b = 0; b < 16; b++) {
    const f = new Float32Array(B * PX);
    for (let k = 0; k < B; k++) {
      for (let i = 0; i < n; i++)
        act[i] = Math.max(0, act[i] * 0.9 + (rnd() < 0.03 ? 5 * rnd() : 0));
      const o = k * PX;
      for (let p = 0; p < PX; p++) f[o + p] = 2 * gauss();
      for (let i = 0; i < n; i++)
        if (act[i] > 0)
          for (let q = starts[i]; q < starts[i + 1]; q++) f[o + pix[q]] += act[i] * vals[q] * 50;
    }
    batches.push(f);
  }
  const e = new TraceEngine(lib, params);
  e.setSigned(true);
  for (const f of batches.slice(0, 4)) e.processFrames(f, B);
  let frames = 0;
  let ms = 0;
  const end = performance.now() + workerData.secs * 1000;
  for (let i = 0; performance.now() < end; i++) {
    const t0 = performance.now();
    e.processFrames(batches[i % batches.length], B);
    ms += performance.now() - t0;
    frames += B;
  }
  parentPort.postMessage({ msPerFrame: ms / frames });
}
