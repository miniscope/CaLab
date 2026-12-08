// Extract on a real recording, two ways on the same frames: stage A alone (one front worker, as
// without a front helper) and stage A with a front helper that runs every other process batch on
// a `FrameSource` of its own, from a preprocessor restored from stage A's state
// (`restoreFrontReplay`), answering after a random delay so its batches finish out of turn. Both
// chains go on through motion (CPU warp; the browser warps on the GPU), the back half and the
// trace solve. Prints whether each batch's front-half frames, flicker records, job metadata,
// traces and signed traces agree bit for bit, with an FNV-1a digest of the traces. A synthetic
// flat field (`--flat`) exercises the map's hand-over to the helper. Measurement only.
//
//   node --experimental-transform-types --import ./tools/cala-eval/json_import_hook.mjs \
//     tools/cala-eval/extract_front_check.mjs \
//     --session <img dir>[,<img dir>...] --library <lib.bin> --record <record.json> --run <calab-run.json> \
//     [--frames N] [--flat]
//
// `--library` and `--record` are a memory-measure run's `<tag>-library.bin` and
// `<tag>-record.json`; `--run` its export's `calab-run.json`.
import { readFileSync, openAsBlob, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i < 0 ? d : args[i + 1];
};
const here = import.meta.dirname;
const app = resolve(here, '../../apps/cala/src/lib');
const { initCalaWasm } = await import(join(app, 'cala-wasm.ts'));
const { FrameSource, entriesFromFiles } = await import(join(app, 'frame-source.ts'));
const { BackStage, FrontStage, MotionStage, SolveStage, restoreFrontReplay } = await import(
  join(app, 'pipeline-stages.ts')
);
const { FastLoop } = await import(join(app, 'fast-loop.ts'));
const { StagePool } = await import(join(app, 'stage-pool.ts'));
const { traceBackend } = await import(join(app, 'trace-backend.ts'));
await initCalaWasm(readFileSync(resolve(here, '../../crates/cala/pkg/calab_cala_bg.wasm')));

const entriesOf = async (dir) => {
  const names = readdirSync(dir).filter((n) => /\.(avi|json|csv)$/i.test(n));
  const files = await Promise.all(
    names.map(async (name) => new File([await openAsBlob(join(dir, name))], name)),
  );
  return entriesFromFiles(files);
};
// Several comma-separated session folders: a Joint run, in that order.
const dirs = opt('--session').split(',');
const openSource = async () =>
  dirs.length === 1
    ? FrameSource.open(await entriesOf(dirs[0]))
    : FrameSource.openSessions(
        await Promise.all(
          dirs.map(async (dir, i) => ({ name: `s${i}`, dir, entries: await entriesOf(dir) })),
        ),
      );
const source = await openSource();
const helperSource = await openSource();
const PX = source.info.width * source.info.height;
const rec = JSON.parse(readFileSync(opt('--record'), 'utf8'));
const f32 = (b) => {
  const u = Buffer.from(b, 'base64');
  return new Float32Array(u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength));
};
const n = Math.min(Number(opt('--frames', String(source.info.frameCount))), source.info.frameCount);
// A smooth gain pattern of a few percent and a column offset: not a real sensor's, but every
// pixel is changed, so a map that did not reach the helper shows in every frame.
const flat = args.includes('--flat')
  ? (() => {
      const { width, height } = source.info;
      const gain = new Float32Array(PX);
      const offset = new Float32Array(PX);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          gain[y * width + x] = 1 + 0.04 * Math.sin(x / 37) * Math.cos(y / 53);
          offset[y * width + x] = 0.5 * Math.sin(x / 3);
        }
      return { gain, offset, dark: 2, binsUsed: 0, framesUsed: 0, gainSd: 0.03 };
    })()
  : undefined;
const replay = {
  frameCount: n,
  dy: f32(rec.dy),
  dx: f32(rec.dx),
  flags: new Uint8Array(Buffer.from(rec.flags, 'base64')),
  flickerOffset: f32(rec.flickerOffset),
  flickerGain: f32(rec.flickerGain),
  ...(rec.sessionTransforms
    ? { sessionTransforms: rec.sessionTransforms.map((t) => t ?? undefined) }
    : {}),
  ...(flat ? { flatField: flat } : {}),
};
const run = JSON.parse(readFileSync(opt('--run'), 'utf8'));
const library = new Uint8Array(readFileSync(opt('--library')));

/** In-process front helper: its own source and preprocessor, answers after 0-3 ms. */
function makeHelper() {
  let replayFront = null;
  let batches = 0;
  return {
    get batches() {
      return batches;
    },
    init(init) {
      // As the helper worker gets it: a structured clone, not stage A's own objects.
      replayFront = restoreFrontReplay(helperSource, structuredClone(init)).replay;
    },
    async run(start, count, out) {
      await new Promise((r) => setTimeout(r, Math.random() * 3));
      const t0 = performance.now();
      const r = await replayFront.run(start, count, out);
      batches++;
      return { ...r, front: out, busyMs: performance.now() - t0 };
    },
  };
}

function chain(helper) {
  const pools = {};
  const a = new FrontStage(
    source,
    { paramsLayer: run.config.requested, flatField: flat !== undefined },
    () => pools.front.acquire(),
    replay,
  );
  if (helper) a.frontHelper = helper;
  pools.front = new StagePool(4, a.plan.batchSize * PX);
  pools.out = new StagePool(3, a.plan.batchSize * PX);
  const b = new MotionStage(a.setup, () => pools.out.acquire(), false);
  const fast = new FastLoop(
    {
      ...a.fastSetup,
      session: 0,
      discover: false,
      qc: false,
      signed: true,
      initialLibrary: library,
    },
    null,
    traceBackend,
  );
  const back = new BackStage(a.setup, null);
  const solve = new SolveStage(fast);
  // Up to 3 staged jobs ahead (the helper's may finish out of turn), awaited in order.
  const ahead = [];
  let ended = false;
  return {
    async next() {
      while (!ended && ahead.length < 3) {
        const s = await a.nextStaged();
        if (!s) ended = true;
        else ahead.push(s.finish);
      }
      const p = ahead.shift();
      if (!p) return null;
      const job = await p;
      const front =
        job.step.phase === 'process'
          ? {
              frames: job.front.slice(0, job.step.count * PX),
              flicker: [job.flickerOffset.slice(), job.flickerGain.slice()],
              meta: JSON.stringify({
                step: job.step,
                flatField: job.flatField,
                session: job.session,
                sessionReplay: job.sessionReplay,
                dy: [...job.dy],
                dx: [...job.dx],
                flags: [...job.flags],
              }),
            }
          : null;
      const done = await b.handle(job);
      if (done.front) pools.front.release(done.front);
      const r = solve.handle(back.handle(done), done.corrected);
      if (done.corrected) pools.out.release(done.corrected);
      return { r, front };
    },
  };
}

const fnv = () => {
  let h = 0x811c9dc5;
  return {
    add(x) {
      const u = new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
      for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 0x01000193) >>> 0;
    },
    hex: () => h.toString(16).padStart(8, '0'),
  };
};
const same = (x, y) =>
  x.length === y.length &&
  Buffer.compare(
    Buffer.from(x.buffer, x.byteOffset, x.byteLength),
    Buffer.from(y.buffer, y.byteOffset, y.byteLength),
  ) === 0;

const helper = makeHelper();
const one = chain(null);
const two = chain(helper);
const digests = { one: [fnv(), fnv()], two: [fnv(), fnv()] };
let frames = 0;
let batches = 0;
let cells = 0;
const differing = { front: 0, flicker: 0, meta: 0, traces: 0 };
for (;;) {
  const x = await one.next();
  const y = await two.next();
  if (!x || !y) {
    if (x || y) throw new Error('The two chains have different numbers of steps.');
    break;
  }
  if (x.front) {
    if (!same(x.front.frames, y.front.frames)) differing.front++;
    if (!x.front.flicker.every((v, i) => same(v, y.front.flicker[i]))) differing.flicker++;
    if (x.front.meta !== y.front.meta) differing.meta++;
  }
  if (x.r.kind !== 'batch') continue;
  const c1 = x.r.cells;
  const c2 = y.r.cells;
  cells = c1.ids.length;
  digests.one[0].add(c1.traces);
  digests.one[1].add(c1.signed);
  digests.two[0].add(c2.traces);
  digests.two[1].add(c2.signed);
  if (!same(c1.traces, c2.traces) || !same(c1.signed, c2.signed) || !same(c1.ids, c2.ids))
    differing.traces++;
  frames += x.r.count;
  batches++;
}
const hex = (d) => ({ traces: d[0].hex(), signed: d[1].hex() });
const ok = Object.values(differing).every((v) => v === 0) && helper.batches > 0;
console.log(
  JSON.stringify({
    frames,
    batches,
    helperBatches: helper.batches,
    cells,
    flat: flat !== undefined,
    differing,
    oneFront: hex(digests.one),
    twoFronts: hex(digests.two),
    ok,
  }),
);
// The frame sources keep handles open: end here.
process.exit(ok ? 0 : 1);
