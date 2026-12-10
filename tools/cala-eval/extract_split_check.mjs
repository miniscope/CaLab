// Extract on a real recording, two ways on the same frames: stage C fused (back half and solve in
// one WASM call, as the trace worker runs it without a solve worker) and split (stage C's back
// half alone, then `SolveStage`, as the trace and solve workers run it). Prints whether the
// traces and signed traces agree bit for bit, batch by batch, with an FNV-1a digest of each.
// The front half and the warp run once (CPU warp; the browser warps on the GPU) with the
// recorded flicker and shifts; no flat field. Measurement only.
//
//   node --experimental-transform-types --import ./tools/cala-eval/json_import_hook.mjs \
//     tools/cala-eval/extract_split_check.mjs \
//     --session <img dir>[,<img dir>...] --library <lib.bin> --record <record.json> --run <calab-run.json> \
//     [--frames N]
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
const { BackStage, FrontStage, MotionStage, SolveStage } = await import(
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
const source =
  dirs.length === 1
    ? await FrameSource.open(await entriesOf(dirs[0]))
    : await FrameSource.openSessions(
        await Promise.all(
          dirs.map(async (dir, i) => ({ name: `s${i}`, dir, entries: await entriesOf(dir) })),
        ),
      );
const PX = source.info.width * source.info.height;
const rec = JSON.parse(readFileSync(opt('--record'), 'utf8'));
const f32 = (b) => {
  const u = Buffer.from(b, 'base64');
  return new Float32Array(u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength));
};
const n = Math.min(Number(opt('--frames', String(source.info.frameCount))), source.info.frameCount);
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
};
const run = JSON.parse(readFileSync(opt('--run'), 'utf8'));
const pools = {};
const a = new FrontStage(
  source,
  { paramsLayer: run.config.requested, flatField: false },
  () => pools.front.acquire(),
  replay,
);
pools.front = new StagePool(3, a.plan.batchSize * PX);
pools.out = new StagePool(3, a.plan.batchSize * PX);
const b = new MotionStage(a.setup, () => pools.out.acquire(), false);
const library = new Uint8Array(readFileSync(opt('--library')));
const fast = () =>
  new FastLoop(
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
const fused = new BackStage(a.setup, fast());
const back = new BackStage(a.setup, null);
const solve = new SolveStage(fast());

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
const digests = { fused: [fnv(), fnv()], split: [fnv(), fnv()] };
const same = (x, y) =>
  x.length === y.length &&
  Buffer.compare(
    Buffer.from(x.buffer, x.byteOffset, x.byteLength),
    Buffer.from(y.buffer, y.byteOffset, y.byteLength),
  ) === 0;
let frames = 0;
let differing = 0;
let cells = 0;
for (;;) {
  const job = await a.next();
  if (!job) break;
  const done = await b.handle(job);
  if (done.front) pools.front.release(done.front);
  // Both stage C paths get their own copy of the registered frames (the back half is in place).
  const copy = done.corrected ? { ...done, corrected: done.corrected.slice() } : done;
  if (done.calib) copy.calib = { ...done.calib, preState: done.calib.preState.slice() };
  const rf = fused.handle(done);
  const rs = solve.handle(back.handle(copy), copy.corrected);
  if (done.corrected) pools.out.release(done.corrected);
  if (rf.kind !== 'batch') continue;
  const cf = rf.cells;
  const cs = rs.cells;
  cells = cf.ids.length;
  digests.fused[0].add(cf.traces);
  digests.fused[1].add(cf.signed);
  digests.split[0].add(cs.traces);
  digests.split[1].add(cs.signed);
  if (!same(cf.traces, cs.traces) || !same(cf.signed, cs.signed) || !same(cf.ids, cs.ids))
    differing++;
  frames += rf.count;
}
const hex = (d) => ({ traces: d[0].hex(), signed: d[1].hex() });
console.log(
  JSON.stringify({
    frames,
    cells,
    differingBatches: differing,
    fused: hex(digests.fused),
    split: hex(digests.split),
  }),
);
// The frame source keeps handles open: end here.
process.exit(differing === 0 ? 0 : 1);
