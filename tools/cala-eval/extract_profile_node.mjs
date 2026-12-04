// Extract cost split in one thread (Node, the app's WASM and stage classes): per batch, the
// AVI read, the preprocessing front half with the recorded flicker (stage A), the warp by the
// recorded shifts on the CPU (stage B; the browser warps on the GPU), and stage C split into the
// back half (background, noise map) and the trace solve, plus the fused call stage C really makes.
// Then the solve with a cold start every `--block` frames (block edges of candidate A), and the
// solve on footprint subsets and on a doubled frame (scaling). Measurement only.
//
//   node --experimental-transform-types tools/cala-eval/extract_profile_node.mjs \
//     --session <img dir> --library <lib.bin> --record <record.json> --run <calab-run.json> \
//     --flat <gain.f32> --out <dir> [--frames N] [--skip S] [--block 256]
//
// `--record` holds the run's recorded shifts and flicker (base64, from memory-measure `--tap`
// runs); `--offset F` is the session's first frame in that record (a Joint run).
import { readFileSync, writeFileSync, mkdirSync, openAsBlob, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i < 0 ? d : args[i + 1];
};
const here = import.meta.dirname;
const app = resolve(here, '../../apps/cala/src/lib');
const { initCalaWasm, Preprocessor, TraceEngine, TraceLibrary, TraceLibraryBuilder } = await import(
  join(app, 'cala-wasm.ts')
);
const { FrameSource, entriesFromFiles } = await import(join(app, 'frame-source.ts'));
const { FrontStage, MotionStage } = await import(join(app, 'pipeline-stages.ts'));
const { StagePool } = await import(join(app, 'stage-pool.ts'));
const { paramsHandle } = await import(join(app, 'params-handle.ts'));
await initCalaWasm(readFileSync(resolve(here, '../../crates/cala/pkg/calab_cala_bg.wasm')));

const out = opt('--out');
mkdirSync(out, { recursive: true });
const frames = Number(opt('--frames', '2400'));
const skip = Number(opt('--skip', '0'));
const block = Number(opt('--block', '256'));
const offset = Number(opt('--offset', '0'));
const dir = opt('--session');
const names = readdirSync(dir).filter((n) => /\.(avi|json|csv)$/i.test(n));
const files = await Promise.all(
  names.map(async (name) => new File([await openAsBlob(join(dir, name))], name)),
);
const source = await FrameSource.open(entriesFromFiles(files));
const { width: W, height: H } = source.info;
const PX = W * H;

const rec = JSON.parse(readFileSync(opt('--record'), 'utf8'));
const f32 = (b) => {
  const u = Buffer.from(b, 'base64');
  return new Float32Array(u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength));
};
const u8 = (b) => new Uint8Array(Buffer.from(b, 'base64'));
const n = source.info.frameCount;
const span = (a) => a.slice(offset, offset + n);
const gain = new Float32Array(readFileSync(opt('--flat')).buffer.slice(0));
const replay = {
  frameCount: n,
  dy: span(f32(rec.dy)),
  dx: span(f32(rec.dx)),
  flags: span(u8(rec.flags)),
  flickerOffset: span(f32(rec.flickerOffset)),
  flickerGain: span(f32(rec.flickerGain)),
  flatField: {
    gain,
    offset: new Float32Array(0),
    dark: 0,
    binsUsed: 0,
    framesUsed: 0,
    gainSd: 0,
  },
};
const run = JSON.parse(readFileSync(opt('--run'), 'utf8'));
const options = { paramsLayer: run.config.requested };
const pools = {};
const a = new FrontStage(source, options, () => pools.front.acquire(), replay);
const plan = a.plan;
pools.front = new StagePool(3, plan.batchSize * PX);
pools.out = new StagePool(3, plan.batchSize * PX);
const b = new MotionStage(a.setup, () => pools.out.acquire(), false);
const params = paramsHandle(a.params.json);
const libBytes = new Uint8Array(readFileSync(opt('--library')));
const lib = TraceLibrary.fromBytes(libBytes);
const cells = lib.cellCount;
console.log(
  `session ${dir}: ${n} frames ${W}x${H}, batch ${plan.batchSize}; library ${cells} cells (${libBytes.length} B)`,
);

let pre = null;
let preFused = null;
let engine = null;
let engineFused = null;
let engineCold = null;
// What one more solver would hold in its WASM heap: the library, an engine and one batch solved.
const heap = () => globalThis.__calaWasmHeapBytes?.() ?? NaN;
const heap0 = heap();
const probeLib = TraceLibrary.fromBytes(libBytes);
const probe = new TraceEngine(probeLib, params);
probe.setSigned(true);
probe.processFrames(new Float32Array(plan.batchSize * PX), plan.batchSize);
const solverHeapMB = (heap() - heap0) / 1048576;
probe.free();
probeLib.free();
console.log(
  `one solver's WASM heap growth: ${solverHeapMB.toFixed(1)} MB (heap ${(heap() / 1048576).toFixed(0)} MB)`,
);
const rows = [];
const edge = [];
const keep = { frames: [], dy: [], dx: [] };
let solved = 0;
const tAll = performance.now();
for (;;) {
  const job = await a.next();
  if (!job) break;
  const done = await b.handle(job);
  if (done.calib) {
    pre = Preprocessor.fromState(done.calib.preState);
    preFused = Preprocessor.fromState(done.calib.preState);
  }
  if (done.front) pools.front.release(done.front);
  const s = done.step;
  if (s.phase !== 'process') {
    if (done.corrected) pools.out.release(done.corrected);
    continue;
  }
  if (!engine) {
    engine = new TraceEngine(lib, params);
    engine.setSigned(true);
    engineFused = new TraceEngine(lib, params);
    engineFused.setSigned(true);
  }
  const count = s.count;
  const batch = done.corrected.subarray(0, count * PX);
  const copy = batch.slice();
  const t0 = performance.now();
  pre.backFramesRegistered(batch, count, done.dy, done.dx);
  const t1 = performance.now();
  const traces = engine.processFrames(batch, count);
  const t2 = performance.now();
  preFused.backTraceFramesRegistered(engineFused, copy, count, done.dy, done.dx);
  const t3 = performance.now();
  // Block edges: a fresh engine (cold start, traces from 0) at every `block` frames, fed the same
  // back-processed frames; per-frame time and how far its traces are from the warm ones.
  if (s.start >= skip) {
    const k = (s.start - skip) % block;
    if (k === 0 || !engineCold) {
      engineCold?.free();
      engineCold = new TraceEngine(lib, params);
      engineCold.setSigned(true);
    }
    for (let i = 0; i < count; i++) {
      const fr = batch.subarray(i * PX, (i + 1) * PX);
      const c0 = performance.now();
      const tc = engineCold.processFrames(fr, 1);
      const c1 = performance.now();
      let maxd = 0;
      for (let j = 0; j < cells; j++)
        maxd = Math.max(maxd, Math.abs(tc[j] - traces[i * cells + j]));
      edge.push({ frame: s.start + i, sinceCold: k + i, ms: c1 - c0, maxAbsDiff: maxd });
    }
    if (keep.frames.length < 24) {
      keep.frames.push(batch.slice());
      keep.dy.push(done.dy.slice());
      keep.dx.push(done.dx.slice());
    }
  }
  rows.push({
    start: s.start,
    count,
    readMs: done.timings.readMs,
    frontMs: done.timings.preprocessMs,
    previewsAMs: done.timings.otherMs,
    warpMs: done.busyMs[1],
    backMs: t1 - t0,
    solveMs: t2 - t1,
    fusedMs: t3 - t2,
  });
  pools.out.release(done.corrected);
  solved += count;
  if (solved >= frames + skip) break;
}
const wall = (performance.now() - tAll) / 1000;
const per = (k, from = skip) => {
  const r = rows.filter((x) => x.start >= from);
  const nf = r.reduce((s, x) => s + x.count, 0);
  return r.reduce((s, x) => s + x[k], 0) / nf;
};
const summary = {
  frames: solved,
  skip,
  cells,
  width: W,
  height: H,
  wallS: wall,
  msPerFrame: Object.fromEntries(
    ['readMs', 'frontMs', 'previewsAMs', 'warpMs', 'backMs', 'solveMs', 'fusedMs'].map((k) => [
      k,
      per(k),
    ]),
  ),
};
// Cold-start transient: per-frame solve ms by frames since the cold start, against warm.
const warmMs = summary.msPerFrame.solveMs;
const bySince = {};
for (const e of edge) (bySince[e.sinceCold] ??= []).push(e);
summary.coldStart = Object.entries(bySince)
  .map(([k, v]) => ({
    sinceCold: Number(k),
    n: v.length,
    ms: v.reduce((s, x) => s + x.ms, 0) / v.length,
    maxAbsDiff: Math.max(...v.map((x) => x.maxAbsDiff)),
  }))
  .sort((p, q) => p.sinceCold - q.sinceCold);
summary.coldMeanMs = edge.reduce((s, x) => s + x.ms, 0) / edge.length;
summary.warmMs = warmMs;
console.log(JSON.stringify(summary.msPerFrame));
console.log(
  `cold engine every ${block}: mean ${summary.coldMeanMs.toFixed(3)} ms/frame vs warm (batched) ${warmMs.toFixed(3)}`,
);
console.log(
  'first frames after a cold start (ms, max|diff|): ' +
    summary.coldStart
      .slice(0, 12)
      .map((c) => `${c.sinceCold}:${c.ms.toFixed(2)}/${c.maxAbsDiff.toExponential(1)}`)
      .join(' '),
);

// Scaling: unfiltered libraries from the real footprints (subsets, and the frame doubled side by
// side with every cell twice), solving the kept back-processed frames.
const starts = lib.supportStarts();
const pix = lib.supportPixels();
const vals = lib.footprintValues();
const ids = lib.ids();
const kept = keep.frames;
function buildLib(w, take, copies) {
  const bld = new TraceLibraryBuilder(w, H);
  let id = 1;
  for (let c = 0; c < copies; c++)
    for (const i of take) {
      let y0 = H;
      let x0 = w;
      let y1 = 0;
      let x1 = 0;
      for (let p = starts[i]; p < starts[i + 1]; p++) {
        const y = Math.floor(pix[p] / W);
        const x = (pix[p] % W) + c * W;
        y0 = Math.min(y0, y);
        x0 = Math.min(x0, x);
        y1 = Math.max(y1, y);
        x1 = Math.max(x1, x);
      }
      const hh = y1 - y0 + 1;
      const ww = x1 - x0 + 1;
      const v = new Float32Array(hh * ww);
      for (let p = starts[i]; p < starts[i + 1]; p++) {
        const y = Math.floor(pix[p] / W);
        const x = (pix[p] % W) + c * W;
        v[(y - y0) * ww + (x - x0)] = vals[p];
      }
      bld.addFootprint(id++, y0, x0, hh, ww, v);
    }
  bld.setNoise(new Float32Array(w * H).fill(1));
  return bld.buildUnfiltered();
}
function timeSolve(l, w, reps = 1) {
  const e = new TraceEngine(l, params);
  e.setSigned(true);
  let ms = 0;
  let nf = 0;
  for (let r = 0; r < reps; r++)
    for (const fr of kept) {
      const cnt = fr.length / PX;
      let input = fr;
      if (w !== W) {
        input = new Float32Array(cnt * w * H);
        for (let f = 0; f < cnt; f++)
          for (let y = 0; y < H; y++)
            for (let c = 0; c < w / W; c++)
              input.set(
                fr.subarray(f * PX + y * W, f * PX + (y + 1) * W),
                f * w * H + y * w + c * W,
              );
      }
      const t0 = performance.now();
      e.processFrames(input, cnt);
      ms += performance.now() - t0;
      nf += cnt;
    }
  e.free();
  return ms / nf;
}
const all = [...Array(cells).keys()];
function subset(m, seed) {
  let s = seed >>> 0;
  const r = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const p = [...all];
  for (let i = p.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  return p.slice(0, m).sort((x, y) => x - y);
}
summary.scaling = [];
summary.scaling.push({ kind: 'real', cells, width: W, ms: timeSolve(lib, W, 2) });
for (const m of [50, 100, 200, 300, cells])
  for (const seed of m === cells ? [1] : [1, 2, 3]) {
    const l = buildLib(W, subset(m, seed), 1);
    summary.scaling.push({ kind: 'unfiltered', cells: m, seed, width: W, ms: timeSolve(l, W, 2) });
    l.free();
  }
const l2 = buildLib(2 * W, all, 2);
summary.scaling.push({
  kind: 'unfiltered',
  cells: 2 * cells,
  width: 2 * W,
  ms: timeSolve(l2, 2 * W, 2),
});
l2.free();
for (const x of summary.scaling)
  console.log(`scaling ${x.kind} ${x.cells} cells ${x.width}x${H}: ${x.ms.toFixed(3)} ms/frame`);
console.log(`support px per cell ${(pix.length / cells).toFixed(0)}, ids ${ids.length}`);
writeFileSync(join(out, 'node-summary.json'), JSON.stringify(summary, null, 1));
writeFileSync(join(out, 'node-rows.json'), JSON.stringify(rows));
writeFileSync(join(out, 'node-edge.json'), JSON.stringify(edge));
process.exit(0);
