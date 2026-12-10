#!/usr/bin/env node
/**
 * Memory breakdown of a cala run over time, per thread (local only: needs a
 * served build of the app and a recording on disk).
 *
 *   node apps/cala/scripts/memory-measure.mjs --url http://localhost:5195/ --data <folder>
 *        --out <dir> [--project] [--keep name1,name2] [--tag x] [--mode joint|separate]
 *        [--tap] [--profile-extract A:L]
 *        [--every 10] [--max-min 90] [--cdp 9335] [--headed] [--single]
 *        [--lookback [--toggle] [--csettle-yield N] [--csrate R] [--csettle-off]
 *        [--pacefps F] [--pace-after S:N] [--lbpool S] [--needfirst]] [--extract]
 *   `--query '&a=b'`: extra URL parameters (e.g. `--query '&visitrate=off'`, the visit rate off).
 *   `--single`: one recording folder (Discover only, no export; `--discover-only`: stop once Discover's
 *   frames are done, while its Final settle may still run).
 *   `--smooth 0`: smooth playback off (the comparison run). Every run saves the displayed-frame times
 *   and a once-a-second processing readout as `<tag>-display.json`.
 *   A run opens with `?lookback=0` (the Look-back level Off: Discover re-reads nothing; the look-back
 *   workers and the Final settle run as at every level) unless `--lookback` is given: plain `--single`
 *   measures Discover at Off and stops once its Final settle has ended.
 *   `--lookback` (with `--single`): leaves look-back on and picks the Look-back level Standard on the
 *   setup page before Run (a recording's default level is Off, which re-reads nothing during
 *   Discover), and stops once Discover has settled (the final library); it samples the look-back
 *   counters (`__cala.lookback()`) and fails unless frames were re-read and the
 *   settle pass fed its whole plan (or was stopped). `--toggle`: first load a config file with
 *   `lookback.enabled` false (the Look-back level Off), so picking Standard turns it on. `--extract`
 *   (with `--single`, at any Look-back level): once Discover has settled, press Extract once and wait
 *   for it. Every `--single` run writes the QC it ends with as `<tag>-cellqc.json` (`saveQc`), on
 *   Extract's basis after `--extract`.
 *   `--csettle`, `--csettle-yield N`, `--csrate R`, `--csettle-off` and `--needfirst` add
 *   `&csettle`, `&csettle=yieldN`, `&csrate=R`, `&csettle=0` and `&needfirst`: the app records
 *   them and they change nothing (they set older builds' Background settle; kept so old command
 *   lines run). Every look-back run also logs exact
 *   times (an in-page probe every 100 ms: last frame, settled, the longest
 *   stretch without a new frame, every settle checkpoint), the frames
 *   dropped for the slow loop, and how far the end settle moved the library
 *   Discover ended with; both libraries are written as `<tag>-live.json` and
 *   `<tag>-final.json`.
 *   `--pace-after S:N`: set the target to N fps (0 = Max) once Discover has run S seconds (the
 *   `POOL_JOINED` line it logs needs older builds' Background settle status, so it never fires).
 *   `--finish-after S`: press "End Discover" once Discover has run S seconds (a short run: the end
 *   settle then covers the frames read so far). `--stop-settle-after S`: press "Stop Final
 *   settle" once the settle has run S seconds; `--restart-after-settle S`: once settled, start
 *   Discover again and log look-back after S seconds (smoke tests). Every run also records the work readout
 *   (`__cala.pipeline.work()`, once a second) as `<tag>-work.json` and logs the `?debug` text
 *   readout at each sample.
 *   `--lbpool S` overrides the settle pool size (`?debug&lbpool=S`, 0 included).
 *   `--detlog`: the slow worker's determinism log (`?debug&detlog`), saved as `<tag>-detlog.json`
 *   once Discover has settled (`scripts/detlog-diff.mjs` names where two runs first differ).
 *   Every run prints the page URL it opened and fails when `--pacefps`, `visits=` or `--lbpool`
 *   did not take effect (`FLAGS_CHECK`).
 *   `--settle-engine frame|window` (with `--single`; the default engine is the params default): loads a config file setting
 *   `settle.on_factors.engine` on the setup page before Run, and fails unless the Final settle
 *   reports that engine.
 *   `--headed` runs system Chrome with a real GPU (headless SwiftShader hides memory behaviour).
 *   `--profile-slow d20:10,s5:10` (measurement): CPU profiles of the slow worker, each
 *   `d<start>:<len>` seconds after Discover started or `s<start>:<len>` seconds after its last
 *   frame (the Final settle), written as `<tag>-slow-<spec>.cpuprofile` (sampling every
 *   `--profile-us` µs, default 500). Run it apart from timed runs: profiling costs time.
 *   `--profile-lookback`: the look-back workers too, in the same windows (`<tag>-lb<k>-<spec>`).
 *   `--tap` (measurement): records every `pipeline-step` batch answer the page gets (Discover and
 *   Extract: arrival time, stage timings, busy ms, solve ms) and writes them as `<tag>-tap.json`
 *   when Extract is done (`tools/cala-eval/extract_profile_tap.py` reads them).
 *   `--profile-extract A:L` (measurement): CPU profiles of the main thread and the frame, motion,
 *   trace, solve and OPFS-writer workers, A s after Extract starts, for L s
 *   (`<tag>-x-<thread>.cpuprofile`; `tools/cala-eval/extract_profile_cpu.py`). Rust function
 *   names need a WASM build that keeps its name section: add `-g` to the `wasm-opt` list in
 *   `crates/cala/Cargo.toml` locally and rebuild; release builds strip it.
 *   At Extract's end every run logs `EXTRACT_INFO` (seconds, cells, route) and writes the final
 *   library (`<tag>-library.bin`) and the motion and flicker record (`<tag>-record.json`). Every
 *   run writes its run record at the end (`<tag>-runrecord.json`, as `__cala.runRecord()` gives
 *   it), and `--detlog` saves the determinism log at Look-back Off too, once the Final settle ends.
 *
 * Opens `<folder>` through the folder input with `?debug`. With `--single` it is one recording
 * folder. Otherwise (`--project`, the default) it is a parent of several session folders: the
 * project page lists them, the sessions whose names contain one of `--keep` (all without it) go
 * into one plan step, Joint (`--mode joint`, the default) or Separate (`--mode separate`), and
 * Run plan starts it (Discover, Extract and the export of every run). It samples
 * every `--every` seconds: the renderer's RSS and macOS physical footprint
 * (`footprint`), the GPU process, and per thread (main and every worker,
 * attached over raw CDP) the JS heap, the ArrayBuffer backing stores and the
 * WASM heap (`globalThis.__calaWasmHeapBytes`). After the run it forces a GC
 * and samples once more. Writes `<tag>.json` (all samples), `<tag>.log` and
 * the results zip (the save dialog is removed, so the export is a download
 * into `--out`: nothing is ever written into the data folder).
 */
import { chromium } from '@playwright/test';

/* global window, document */ // the page.evaluate callbacks run in the browser
import { execFileSync, execSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i < 0 ? d : args[i + 1];
};
const url = opt('--url', 'http://localhost:5195/');
const data = opt('--data');
if (!data || !opt('--out')) throw new Error('--data and --out are required');
const keep = (opt('--keep', '') || '').split(',').filter(Boolean);
const out = opt('--out');
const tag = opt('--tag', 'run');
const mode = opt('--mode', 'joint');
if (!['joint', 'separate'].includes(mode)) throw new Error(`--mode ${mode}: joint or separate`);
const every = Number(opt('--every', '10')) * 1000;
const maxMin = Number(opt('--max-min', '90'));
const cdpPort = Number(opt('--cdp', '9335'));
const lookback = args.includes('--lookback');
const extract = args.includes('--extract');
const toggle = args.includes('--toggle');
const csettle = args.includes('--csettle');
const csYield = opt('--csettle-yield', '');
const csRate = opt('--csrate', '');
const paceFps = opt('--pacefps', '');
const finishAfter = Number(opt('--finish-after', '0'));
// `--stop-settle-after S`: press "Stop Final settle" once the settle has run S seconds (smoke tests).
const stopSettleAfter = Number(opt('--stop-settle-after', '0'));
let settleStopped = false;
// `--restart-after-settle S`: once settled, start Discover again and log look-back after S seconds.
const restartAfter = Number(opt('--restart-after-settle', '0'));
// `--again` (with `--extract`): after Extract, Discover and Extract once more in the same page
// (workers ended after a run must come back); the second Extract's digest is `<tag>-extract2.json`.
const again = args.includes('--again');
// `--reextract` (with `--extract`, or a plan): Extract once more in the same page with the same
// library; the second digest is `<tag>-extract2.json` (equal to the first: Extract depends on the
// library only).
const reextract =
  args.includes('--reextract') ||
  args.includes('--reextract-fused') ||
  args.includes('--reextract-one-front');
// `--reextract-fused` (a plan, with `--tap`): the second Extract solves in the trace worker
// (fused), so its digest compares the solve worker's traces with the fused path's.
const reextractFused = args.includes('--reextract-fused');
// `--reextract-one-front` (a plan, with `--tap`): the second Extract runs every batch's front half
// in the frame worker (the front helper unlinked), so its digest compares the two front workers'
// traces with one front worker's.
const reextractOneFront = args.includes('--reextract-one-front');
let round = 1;
let restartAt = null;
// `--pace-after S:N`: once Discover has run S seconds, set the target to N fps mid-run (0 = Max).
const paceAfter = (opt('--pace-after', '') || '').split(':').map(Number);
const csQuery0 = csettle
  ? `&csettle${csYield ? `=yield${csYield}` : ''}${csRate ? `&csrate=${csRate}` : ''}`
  : '';
// `--pacefps N`: read the recording no faster than N frames a second (a stream's rate).
// `--smooth 0`: smooth playback off (the comparison run).
const smoothOpt = opt('--smooth', '');
const lbPool = opt('--lbpool', '');
// `--settle-engine frame|window`: the Final settle's engine on factors, set by a config file.
const settleEngine = opt('--settle-engine', '');
/** `--params '{"motion":{"template_tau_s":30}}'`: params a config file sets on the setup page (with `--single`). */
const paramsOpt = opt('--params', '');
if (settleEngine && !['frame', 'window'].includes(settleEngine))
  throw new Error(`--settle-engine ${settleEngine}: frame or window`);
// `--detlog`: the slow worker's determinism log (`?debug&detlog`), saved as `<tag>-detlog.json`
// once Discover has settled; `scripts/detlog-diff.mjs` compares two of them.
const detlog = args.includes('--detlog');
// `--query '&a=b'`: extra URL parameters as given (e.g. `&visitrate=off`).
const extraQuery = opt('--query', '');
const csQuery =
  extraQuery +
  csQuery0 +
  (paceFps ? `&pacefps=${paceFps}` : '') +
  (smoothOpt ? `&smooth=${smoothOpt}` : '') +
  (lbPool !== '' ? `&lbpool=${lbPool}` : '') +
  (args.includes('--needfirst') ? '&needfirst' : '') +
  (args.includes('--csettle-off') ? '&csettle=0' : '') +
  (detlog ? '&detlog' : '');
mkdirSync(out, { recursive: true });
const udd = join(out, `udd-${tag}`);
rmSync(udd, { recursive: true, force: true });
const logFile = join(out, `${tag}.log`);
writeFileSync(logFile, '');
const L = (s) => {
  console.log(s);
  appendFileSync(logFile, s + '\n');
};

const ctx = await chromium.launchPersistentContext(udd, {
  headless: !args.includes('--headed'),
  // `--chrome`: system Chrome headless (a real GPU for WebGPU; Playwright's headless shell has none).
  ...(args.includes('--headed') || args.includes('--chrome') ? { channel: 'chrome' } : {}),
  args: [
    '--enable-precise-memory-info',
    '--enable-unsafe-webgpu',
    `--remote-debugging-port=${cdpPort}`,
    `--memtag=${tag}`,
  ],
  acceptDownloads: true,
  viewport: { width: 1600, height: 1000 },
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => L(`[pageerror] ${e.message}`));
// The app's own console lines (`cala ...`: worker notes).
page.on('console', (m) => {
  if (m.text().startsWith('cala ')) L(`[console] ${m.text()}`);
});
page.on('crash', () => L('[PAGE CRASH]'));
page.on('response', (r) => {
  if (r.status() >= 400) L(`[http ${r.status()}] ${r.url().slice(0, 200)}`);
});
page.on('console', (m) => {
  // (and the app's own `cala ...` notes, e.g. the flat-field waits of a repeatable run)
  if (m.type() === 'error' || m.type() === 'warning' || m.text().startsWith('cala '))
    L(`[console.${m.type()}] ${m.text().slice(0, 300)}`);
});
let downloads = 0;
page.on('download', async (d) => {
  const p = join(out, `${tag}-${d.suggestedFilename()}`);
  await d.saveAs(p);
  downloads++;
  L(`download ${p}`);
});
// `--cores N`: the page sees N logical cores (`navigator.hardwareConcurrency`), so the app sizes
// its workers for a smaller machine; `--burn K`: K busy-loop processes for the whole run take K of
// this machine's cores (a rough smaller machine: they compete with the page's threads, and the
// OS still schedules over every core).
const coresOpt = opt('--cores', '');
if (coresOpt) {
  const n = Number(coresOpt);
  await page.addInitScript((c) => {
    Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => c });
  }, n);
  L(`CORES ${n}`);
}
// `--burn-nice N`: the busy loops run at niceness N (19: they take only CPU the page leaves).
const burnNice = Number(opt('--burn-nice', '0'));
const burners = Array.from({ length: Number(opt('--burn', '0')) }, () => {
  const b =
    burnNice > 0
      ? spawn('nice', ['-n', String(burnNice), process.execPath, '-e', 'for (;;) {}'], {
          stdio: 'ignore',
        })
      : spawn(process.execPath, ['-e', 'for (;;) {}'], { stdio: 'ignore' });
  // Not holding the driver open: they end with it (`exit` below).
  b.unref();
  return b;
});
if (burners.length) L(`BURN ${burners.length} nice ${burnNice}`);
process.on('exit', () => burners.forEach((b) => b.kill()));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));
await page.addInitScript(() => {
  // Builds with a Speed block save its target and cap in the browser and apply them at page load:
  // a measurement run takes its speed from the URL (`--pacefps`, `--csrate`) or `--params` only.
  try {
    localStorage.removeItem('cala.speed.v1');
  } catch {
    // No storage: nothing to clear.
  }
  delete window.showDirectoryPicker;
  delete window.showSaveFilePicker;
});

// `--tap` (measurement): every `pipeline-step` batch answer the page receives (Discover and
// Extract), with its arrival time, stage timings and busy ms, kept in `window.__calaTap`.
const tap = args.includes('--tap');
if (tap)
  await page.addInitScript(() => {
    const W = window.Worker;
    const rows = (window.__calaTap = []);
    const made = (window.__calaWorkers = []);
    window.Worker = class extends W {
      constructor(u, o) {
        super(u, o);
        const name = String(u).split('/').pop().split('?')[0];
        made.push({ name, worker: this });
        this.addEventListener('message', (e) => {
          const d = e.data;
          if (!d || d.type !== 'pipeline-step' || !d.step || d.step.kind !== 'batch') return;
          const s = d.step;
          const c = window.__cala;
          rows.push({
            t: performance.now(),
            w: name,
            start: s.start,
            count: s.count,
            tm: s.timings,
            busy: s.stageBusyMs,
            solve: s.cells?.solveMs,
            swap: s.cells?.swapMs,
            fwd: s.cells?.forwardMs,
            cells: s.cells?.ids?.length ?? 0,
            ext: c?.pass2?.status?.() ?? null,
            pst: c?.pipeline?.status?.() ?? null,
          });
        });
      }
    };
  });
// `--profile-extract A:L` (measurement): CPU profiles of the page and the frame, motion and trace
// workers, A s after Extract starts, for L s (`<tag>-x-<name>.cpuprofile`).
const profileExtract = (opt('--profile-extract', '') || '').split(':').filter(Boolean).map(Number);

// ---- raw CDP: per-target heap usage and wasm heap ----
const ver = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let nextId = 1;
const pending = new Map();
const workers = new Map(); // sessionId -> url
let pageSession = null;
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) rej(new Error(JSON.stringify(m.error)));
    else res(m.result);
  } else if (m.method === 'Target.attachedToTarget') {
    const { sessionId, targetInfo } = m.params;
    if (targetInfo.type === 'worker') {
      workers.set(sessionId, targetInfo.url.split('/').pop().split('?')[0]);
      // keep the worker running (auto-attach pauses only with waitForDebuggerOnStart)
      send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
    }
  } else if (m.method === 'Target.detachedFromTarget') {
    workers.delete(m.params.sessionId);
  }
});
function send(method, params = {}, sessionId) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        rej(new Error('timeout ' + method));
      }
    }, 20000);
  });
}
async function attachPage() {
  const { targetInfos } = await send('Target.getTargets');
  const t = targetInfos.find((x) => x.type === 'page' && x.url.startsWith(url));
  if (!t) throw new Error('no page target');
  const { sessionId } = await send('Target.attachToTarget', {
    targetId: t.targetId,
    flatten: true,
  });
  pageSession = sessionId;
  await send(
    'Target.setAutoAttach',
    { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
    sessionId,
  );
}

const procs = () => {
  const rows = execSync('ps -axo pid=,ppid=,rss=,command=', { maxBuffer: 1e8 })
    .toString()
    .split('\n')
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({ pid: +m[1], ppid: +m[2], rss: +m[3] / 1024, cmd: m[4] }));
  const root = rows.find((r) => r.cmd.includes(`--memtag=${tag}`) && !r.cmd.includes('--type='));
  if (!root) return [];
  const set = new Set([root.pid]);
  let ch = true;
  while (ch) {
    ch = false;
    for (const r of rows) {
      if (!set.has(r.pid) && set.has(r.ppid)) {
        set.add(r.pid);
        ch = true;
      }
    }
  }
  return rows
    .filter((r) => set.has(r.pid))
    .map((r) => ({
      pid: r.pid,
      rss: r.rss,
      type: r.cmd.match(/--type=(\S+)/)?.[1] ?? 'browser',
    }));
};
const footprintMB = (pid) => {
  try {
    const s = execFileSync('footprint', ['-p', String(pid), '-f', 'bytes'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
    const m = s.match(/Footprint:\s+([\d,]+)\s*B/) || s.match(/phys_footprint:\s+([\d,]+)/);
    return m ? +m[1].replace(/,/g, '') / 1048576 : null;
  } catch {
    return null;
  }
};

async function targetMem(sessionId) {
  const h = await send('Runtime.getHeapUsage', {}, sessionId).catch(() => null);
  const w = await send(
    'Runtime.evaluate',
    {
      expression: 'globalThis.__calaWasmHeapBytes ? globalThis.__calaWasmHeapBytes() : 0',
      returnByValue: true,
    },
    sessionId,
  ).catch(() => null);
  return {
    jsUsed: h ? h.usedSize / 1048576 : null,
    jsTotal: h ? h.totalSize / 1048576 : null,
    backing: h && h.backingStorageSize !== undefined ? h.backingStorageSize / 1048576 : null,
    embedder: h && h.embedderHeapUsedSize !== undefined ? h.embedderHeapUsedSize / 1048576 : null,
    wasm: w?.result?.value ? w.result.value / 1048576 : 0,
  };
}

async function sample(gc = false) {
  if (gc) {
    for (const s of [pageSession, ...workers.keys()])
      await send('HeapProfiler.collectGarbage', {}, s).catch(() => {});
  }
  const main = await targetMem(pageSession);
  const ws_ = [];
  for (const [s, u] of workers) ws_.push({ url: u, ...(await targetMem(s)) });
  const ps = procs();
  const rend = ps.filter((p) => p.type === 'renderer');
  const gpu = ps.filter((p) => p.type === 'gpu-process');
  const st = await page
    .evaluate(() => {
      const c = window.__cala;
      if (!c) return null;
      return {
        pst: c.pipeline.status(),
        pp: c.pipeline.processed(),
        fps: c.pipeline.fps?.() ?? 0,
        extract: c.pass2.status(),
        cells: c.cells.library?.()?.ids.length ?? 0,
        final: c.cells.status?.()?.final ?? false,
        lb: c.lookback?.() ?? null,
        batch: (() => {
          const b = c.cells.batch?.();
          return b ? { fwd: b.forwardedFrames, drop: b.droppedFrames } : null;
        })(),
        slow: (() => {
          const s = c.cells.status?.();
          return s
            ? {
                observed: s.observed,
                skipped: s.skipped,
                jobs: s.jobs,
                visitMs: s.visitMs,
                refines: s.counters?.refines ?? 0,
                visits: s.counters?.visits ?? 0,
                adds: s.counters?.adds ?? 0,
              }
            : null;
        })(),
        run: document.querySelector('[data-testid=session-run-status]')?.textContent ?? '',
      };
    })
    .catch(() => null);
  return {
    t: (Date.now() - t0) / 1000,
    st,
    rendererRss: rend.reduce((a, p) => a + p.rss, 0),
    rendererFoot: rend.map((p) => footprintMB(p.pid)).reduce((a, b) => a + (b ?? 0), 0),
    gpuRss: gpu.reduce((a, p) => a + p.rss, 0),
    gpuFoot: gpu.map((p) => footprintMB(p.pid)).reduce((a, b) => a + (b ?? 0), 0),
    totalRss: ps.reduce((a, p) => a + p.rss, 0),
    main,
    workers: ws_,
  };
}
const fmt = (r) => {
  const w = r.workers;
  const sum = (k) => w.reduce((a, x) => a + (x[k] ?? 0), 0);
  const st = r.st || {};
  const lb = st.lb
    ? ` lb pushed ${st.lb.pushed} need ${st.lb.inNeed} births ${st.lb.births}${st.lb.settling ? ' settling' : ''}${st.lb.settle ? ` settle ${st.lb.settle.fed}/${st.lb.settle.total}${st.lb.settle.moving ? ` moving ${st.lb.settle.moving.above}/${st.lb.settle.moving.cells}` : ''}` : ''}${st.lb.error ? ` ERR ${st.lb.error}` : ''}${st.final ? ' final' : ''}`
    : '';
  const cs = st.lb?.csettle
    ? ` cs ${st.lb.csettle.fit}+${st.lb.csettle.heldOut}+${st.lb.csettle.dropped}/${st.lb.csettle.requested} live ${st.lb.csettle.live} ans ${st.lb.csettle.answers} ${(st.lb.csettle.answerMs / Math.max(1, st.lb.csettle.answers)).toFixed(1)}ms max ${st.lb.csettle.maxBlockMs.toFixed(0)}ms${st.lb.csettle.governor ? ` gov ${st.lb.csettle.governor.rate.toFixed(0)}/s ${st.lb.csettle.governor.limit} backlog ${(st.lb.csettle.governor.backlog ?? 0).toFixed(0)}` : ''}`
    : '';
  const drop = st.batch ? ` drop ${st.batch.drop}/${st.batch.drop + st.batch.fwd}` : '';
  const slow = st.slow ? ` jobs ${st.slow.jobs} refines ${st.slow.refines}` : '';
  return (
    `${r.t.toFixed(0)}s ${st.pst}${lb}${cs}${drop}${slow} ${st.pp} fps${(st.fps ?? 0).toFixed(0)} ext ${st.extract} cells ${st.cells} | ` +
    `rend rss ${r.rendererRss.toFixed(0)} foot ${r.rendererFoot.toFixed(0)} gpu ${r.gpuFoot.toFixed(0)} | ` +
    `main js ${r.main.jsUsed?.toFixed(0)} buf ${r.main.backing?.toFixed(0)} wasm ${r.main.wasm.toFixed(0)} | ` +
    `workers(${w.length}) js ${sum('jsUsed').toFixed(0)} buf ${sum('backing').toFixed(0)} wasm ${sum('wasm').toFixed(0)} :: ` +
    w
      .map(
        (x) =>
          `${x.url.replace('-worker.ts', '').replace('.ts', '')}:${x.wasm.toFixed(0)}/${x.jsUsed?.toFixed(0)}/${x.backing?.toFixed(0)}`,
      )
      .join(' ')
  );
};

let t0 = Date.now();
// `?lookback=0` holds the Look-back level at Off for every start (the picker cannot change it), so
// `--toggle` opens without it and starts from a config file with look-back off instead.
const pageUrl = `${url}?debug${lookback ? '' : '&lookback=0'}${csQuery}`;
L(`URL ${pageUrl}`);
await page.goto(pageUrl);
const pageHref = await page.evaluate(() => window.location.href);
L(`PAGE_URL ${pageHref}`);
if (pageHref !== pageUrl) throw new Error(`the page opened ${pageHref}, not ${pageUrl}`);
await attachPage();

// ---- `--profile-slow`: CPU profiles of the slow worker (measurement only) ----
const profileSpecs = (opt('--profile-slow', '') || '')
  .split(',')
  .filter(Boolean)
  .map((x) => {
    const m = x.match(/^([ds])(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
    if (!m) throw new Error(`--profile-slow: bad spec ${x}`);
    return { spec: x, base: m[1], at: Number(m[2]) * 1000, len: Number(m[3]) * 1000, done: false };
  });
const profileUs = Number(opt('--profile-us', '500'));
function slowSession() {
  for (const [sid, u] of workers) if (u.startsWith('slow-worker')) return sid;
  return null;
}
// `--profile-lookback`: the look-back workers are profiled in the same windows (`<tag>-lb<k>-<spec>`,
// k in attach order: 0 is look-back worker 0, which the page starts first; pool workers follow).
const profileLb = args.includes('--profile-lookback');
function lookbackSessions() {
  const out = [];
  for (const [sid, u] of workers) if (u.startsWith('lookback-worker')) out.push(sid);
  return out;
}
async function profileOnce(p) {
  const sid = slowSession();
  if (!sid) {
    L(`PROFILE ${p.spec}: no slow worker target`);
    return;
  }
  const targets = [{ sid, name: 'slow' }];
  if (profileLb) lookbackSessions().forEach((s, k) => targets.push({ sid: s, name: `lb${k}` }));
  for (const t of targets) {
    await send('Profiler.enable', {}, t.sid);
    await send('Profiler.setSamplingInterval', { interval: profileUs }, t.sid);
  }
  await Promise.all(targets.map((t) => send('Profiler.start', {}, t.sid)));
  L(`PROFILE ${p.spec}: start (${targets.map((t) => t.name).join(', ')})`);
  await new Promise((r) => setTimeout(r, p.len));
  for (const t of targets) {
    const { profile } = await send('Profiler.stop', {}, t.sid);
    writeFileSync(
      join(out, `${tag}-${t.name}-${p.spec.replace(':', '_')}.cpuprofile`),
      JSON.stringify(profile),
    );
    L(`PROFILE ${p.spec} ${t.name}: ${profile.samples?.length ?? 0} samples written`);
  }
}
if (profileSpecs.length) {
  (async () => {
    for (;;) {
      await new Promise((r) => setTimeout(r, 250));
      const pr = await page.evaluate(() => window.__calaProbe).catch(() => null);
      if (!pr || pr.t0 === null) continue;
      const now = await page.evaluate(() => performance.now()).catch(() => null);
      if (now === null) continue;
      for (const p of profileSpecs) {
        if (p.done) continue;
        const base = p.base === 'd' ? pr.t0 : pr.framesDone;
        if (base === null || now - base < p.at) continue;
        p.done = true;
        await profileOnce(p).catch((e) => L(`PROFILE ${p.spec}: ${e.message}`));
      }
      if (profileSpecs.every((p) => p.done)) break;
    }
  })();
}
// Exact times and every settle checkpoint (the 5 s samples miss them): an in-page probe.
await page.evaluate((withRelease) => {
  const p = (window.__calaProbe = {
    t0: null,
    framesDone: null,
    final: null,
    frames: 0,
    lastFrameAt: null,
    maxGapMs: 0,
    gaps250: 0,
    atFramesDone: null,
    checkpoints: [],
  });
  // Release probe (smooth pacing): when each batch's frames arrive on the main thread, polled
  // every 5 ms. The gate releases a batch one pipeline latency earlier, so this adds the
  // pipeline's own jitter to the true spread: a ceiling for the release evenness.
  const rel = withRelease ? (window.__calaRelease = { t: [], n: [] }) : null;
  let relLast = 0;
  if (withRelease)
    setInterval(() => {
      const c = window.__cala;
      if (!c || c.pipeline.status() !== 'running') return;
      const n = c.pipeline.processed();
      if (n < relLast) {
        rel.t = [];
        rel.n = [];
      }
      if (n !== relLast) {
        rel.t.push(performance.now());
        rel.n.push(n);
      }
      relLast = n;
    }, 5);
  // Who is doing what (`__cala.pipeline.work()`): one reading a second, plain data.
  const work = (window.__calaWork = []);
  setInterval(() => {
    const c = window.__cala;
    const w = c?.pipeline.work?.();
    if (!w) return;
    const prev = work.at(-1);
    if (prev && prev.work === w) return;
    work.push({
      t: performance.now(),
      status: c.pipeline.status(),
      work: w,
      maxFps: c.pipeline.maxFps(),
      pace: c.pipeline.paceStats?.() ?? null,
      governor: c.lookback?.()?.csettle?.governor ?? null,
      settleWorkers: c.lookback?.()?.csettle?.settleWorkers ?? null,
      // The slow worker's raw cumulative accounting (with `detail` and `stage` under ?debug).
      acct: c.pipeline.accounting?.() ?? null,
      // The Final settle's status (source, workers, fed/total, waiting) and the compressor's
      // (backend, Discover's GPU waits, lag at the end), without the window list.
      settle: c.lookback?.()?.settle ?? null,
      compress: (() => {
        const cs = c.compress?.status?.();
        if (!cs) return null;
        const { compressed, ...rest } = cs;
        return { ...rest, windowsDone: compressed?.length ?? 0 };
      })(),
    });
  }, 500);
  // `--pace-after`: the first time the settle pool serves after the target change.
  setInterval(() => {
    const c = window.__cala;
    const pa = window.__calaPaceAt;
    if (pa && !window.__calaPoolJoin && (c.lookback?.()?.csettle?.settleWorkers ?? 0) >= 1) {
      const dropped = c.cells.batch?.()?.droppedFrames ?? 0;
      window.__calaPoolJoin = {
        afterS: (performance.now() - pa.t) / 1000,
        dropped,
        droppedSince: dropped - pa.dropped,
        settleDropped: c.lookback?.()?.csettle?.dropped ?? null,
      };
    }
  }, 100);
  // Display and processing (`--smooth`): once a second, frames processed, rate, dropped for the slow loop.
  const proc = (window.__calaProc = []);
  setInterval(() => {
    const c = window.__cala;
    if (!c) return;
    proc.push({
      t: performance.now(),
      status: c.pipeline.status(),
      processed: c.pipeline.processed(),
      fps: c.pipeline.fps(),
      dropped: c.cells.batch?.()?.droppedFrames ?? 0,
      playback: c.pipeline.playbackStats?.() ?? null,
    });
  }, 1000);
  let lastKey = '';
  setInterval(() => {
    const c = window.__cala;
    if (!c) return;
    const now = performance.now();
    const pst = c.pipeline.status();
    const n = c.pipeline.processed();
    if (pst === 'running') {
      if (p.t0 === null || n < p.frames) {
        // (A restart begins again.)
        p.t0 = now;
        p.lastFrameAt = now;
        p.maxGapMs = 0;
        p.gaps250 = 0;
        p.framesDone = null;
        p.final = null;
        p.checkpoints = [];
        p.heldMs = 0;
        p.minHold = null;
      } else if (n > p.frames) {
        const gap = now - p.lastFrameAt;
        if (gap > p.maxGapMs) p.maxGapMs = gap;
        if (gap > 250) p.gaps250++;
        p.lastFrameAt = now;
      }
      p.frames = n;
      // The Discover visit rate's hold, in builds that have one (null: not held), its time and
      // lowest value.
      const hold = c.pipeline.visitHold?.() ?? null;
      if (hold !== null) {
        p.heldMs = (p.heldMs ?? 0) + 100;
        p.minHold =
          p.minHold === null || p.minHold === undefined ? hold : Math.min(p.minHold, hold);
      }
    }
    const st = c.cells.status?.();
    const lb = st?.lookback;
    if (pst === 'done' && p.framesDone === null && p.t0 !== null) {
      p.framesDone = now;
      p.frames = n;
      const b = c.cells.batch?.();
      p.atFramesDone = {
        cells: c.cells.library?.()?.ids.length ?? 0,
        heldS: (p.heldMs ?? 0) / 1000,
        minHold: p.minHold ?? null,
        visitMode: c.pipeline.visitMode?.() ?? null,
        consumed: st?.consumed ?? null,
        visitRate: st?.visitRate ?? null,
        repeatable: st?.repeatable ?? null,
        fwd: b?.forwardedFrames ?? 0,
        drop: b?.droppedFrames ?? 0,
        lb: lb ? JSON.parse(JSON.stringify(lb)) : null,
        slow: st
          ? {
              observed: st.observed,
              skipped: st.skipped,
              jobs: st.jobs,
              refines: st.counters.refines,
              visits: st.counters.visits,
              adds: st.counters.adds,
            }
          : null,
      };
    }
    const m = lb?.settle?.moving;
    if (m && lb.settle) {
      const key = `${lb.settle.fed}|${m.above}|${m.cells}`;
      // (The count changes only at a checkpoint; log it once.)
      const prev = p.checkpoints.at(-1);
      if (key !== lastKey && !(prev && prev.above === m.above && prev.cells === m.cells)) {
        p.checkpoints.push({ t: now, fed: lb.settle.fed, above: m.above, cells: m.cells });
      }
      lastKey = key;
    }
    if (pst === 'done' && st?.final && !lb?.settling && p.final === null && p.framesDone !== null)
      p.final = now;
  }, 100);
}, Boolean(paceFps));
const single = args.includes('--single');
/** Runs the plan writes (one results zip each): 1 for a Joint step, one per session for Separate. */
let planRuns = 1;
await page.setInputFiles('[data-testid=folder-input]', data);
if (single && (settleEngine || paramsOpt || (lookback && toggle))) {
  // Settings the URL has no flag for (`settle.on_factors.engine`, ...):
  // a config file sets them, as Load config does.
  const params = paramsOpt ? JSON.parse(paramsOpt) : {};
  if (settleEngine) params.settle = { ...params.settle, on_factors: { engine: settleEngine } };
  if (lookback && toggle) params.lookback = { ...params.lookback, enabled: false };
  const cfg = join(out, `${tag}-config.json`);
  writeFileSync(cfg, JSON.stringify({ params }));
  const sheet = page.getByTestId('setup-settings');
  await sheet.getByTestId('config-load-input').setInputFiles(cfg, { timeout: 120000 });
  await sheet
    .getByTestId('config-file')
    .filter({ hasText: `${tag}-config.json` })
    .waitFor({ timeout: 30000 });
  L(`CONFIG ${JSON.stringify(params)}`);
}
if (single) {
  // One recording folder: it opens on its setup page; Run opens the run page and starts.
  if (lookback) {
    // The user's path: pick the Look-back level Standard on the setup page before Run (over a
    // recording's default, Off, and with `--toggle` over the config file's look-back off).
    const standard = page.getByTestId('lookback-level-standard');
    await standard.click({ timeout: 120000 });
    await page
      .locator('[data-testid=lookback-level-standard][aria-checked=true]')
      .waitFor({ timeout: 10000 });
    L(`${toggle ? 'toggle: ' : ''}Look-back Standard picked on the setup page`);
  }
  await page.click('[data-testid=run-start]', { timeout: 120000 });
  await page.waitForFunction(() => window.__cala?.pipeline.status() === 'running', null, {
    timeout: 120000,
  });
} else {
  // The project page (a parent of several session folders): the sessions whose names contain one
  // of `--keep` (all when not given) go into one Joint step (`--mode joint`) or one Separate step
  // (`--mode separate`), then Run plan. `--project` names this flow; it is also the default.
  await page.waitForSelector('[data-testid=project-row]', { timeout: 120000 });
  await page.waitForTimeout(2000);
  const rows = await page.$$eval('[data-testid=project-row]', (e) => e.map((x) => x.textContent));
  if (keep.length) {
    const picked = rows.map((n) => keep.some((k) => n.includes(k)));
    if (!picked.some(Boolean)) throw new Error(`--keep ${keep.join(',')}: no session matches`);
    for (let i = 0; i < rows.length; i++)
      if (picked[i]) await page.getByTestId('project-row').nth(i).getByTestId('row-select').check();
    planRuns = mode === 'joint' ? 1 : picked.filter(Boolean).length;
  } else {
    await page.getByTestId('select-all').check();
    planRuns = mode === 'joint' ? 1 : rows.length;
  }
  L('sessions: ' + JSON.stringify(rows.map((x) => x.slice(0, 60))));
  await page.getByTestId(mode === 'joint' ? 'plan-chain' : 'plan-separate').click();
  await page.waitForTimeout(500);
  L('pre-start ' + fmt(await sample(true)));
  await page.getByTestId('plan-start').click();
  t0 = Date.now();
}
/** The in-page probe's times, the end settle's change and the two libraries (look-back runs). */
async function probeReport() {
  const p = await page.evaluate(() => window.__calaProbe).catch(() => null);
  if (!p || p.t0 === null) return;
  const s = (a, b) => (a !== null && b !== null ? ((a - b) / 1000).toFixed(1) : '?');
  const frames = p.frames;
  const dSec = p.framesDone !== null ? (p.framesDone - p.t0) / 1000 : NaN;
  L(
    `PROBE discover ${s(p.framesDone, p.t0)}s ${frames} frames ${(frames / dSec).toFixed(0)} fps · end settle ${s(p.final, p.framesDone)}s · total ${s(p.final, p.t0)}s · longest stretch without a new frame ${p.maxGapMs.toFixed(0)} ms (${p.gaps250} over 250 ms)`,
  );
  const rel = await page.evaluate(() => window.__calaRelease).catch(() => null);
  if (rel && rel.t.length > 3) {
    // Arrival intervals per batch (a poll that saw several batches at once is split evenly).
    const iv = [];
    for (let i = 1; i < rel.t.length; i++) {
      const batches = Math.max(1, Math.round((rel.n[i] - rel.n[i - 1]) / 8));
      for (let k = 0; k < batches; k++) iv.push((rel.t[i] - rel.t[i - 1]) / batches);
    }
    const mean = iv.reduce((a, b) => a + b, 0) / iv.length;
    const sd = Math.sqrt(iv.reduce((a, b) => a + (b - mean) ** 2, 0) / iv.length);
    const sorted = [...iv].sort((a, b) => a - b);
    const q = (f) => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))];
    L(
      `PROBE release intervals n=${iv.length} mean ${mean.toFixed(1)} ms (${(8000 / mean).toFixed(1)} fps) CV ${((100 * sd) / mean).toFixed(1)}% p5 ${q(0.05).toFixed(0)} p50 ${q(0.5).toFixed(0)} p95 ${q(0.95).toFixed(0)} max ${sorted[sorted.length - 1].toFixed(0)} ms`,
    );
    // The first 3 s (warm-up) are excluded from the steady-state spread.
    const t0r = rel.t[0] + 3000;
    const steady = [];
    for (let i = 1; i < rel.t.length; i++) if (rel.t[i] > t0r) steady.push(rel.t[i] - rel.t[i - 1]);
    if (steady.length > 3) {
      const m2 = steady.reduce((a, b) => a + b, 0) / steady.length;
      const sd2 = Math.sqrt(steady.reduce((a, b) => a + (b - m2) ** 2, 0) / steady.length);
      L(
        `PROBE release steady (after 3 s) n=${steady.length} mean ${m2.toFixed(1)} ms CV ${((100 * sd2) / m2).toFixed(1)}% max ${Math.max(...steady).toFixed(0)} ms`,
      );
    }
  }
  L(`PROBE at-frames-done ${JSON.stringify(p.atFramesDone)}`);
  L(
    `PROBE checkpoints ${p.checkpoints.map((c) => `${c.fed}:${c.above}/${c.cells}@${((c.t - p.framesDone) / 1000).toFixed(0)}s`).join(' ')}`,
  );
  const ch = await page.evaluate(() => window.__cala.endSettleChange?.() ?? null).catch(() => null);
  L(`PROBE end-settle-change ${JSON.stringify(ch)}`);
  const plain = (l) =>
    l && {
      version: l.version,
      frame: l.frame,
      width: l.width,
      height: l.height,
      ids: Array.from(l.ids),
      starts: Array.from(l.starts),
      pixels: Array.from(l.pixels),
      values: Array.from(l.values, (v) => Math.round(v * 1e5) / 1e5),
    };
  const libs = await page
    .evaluate(
      `(() => { const plain = ${plain.toString()}; const c = window.__cala; return { live: plain(c.discoverEnd?.()?.library), final: plain(c.cells.library()), noise: Array.from(c.cells.status()?.footprintNoise ?? []) }; })()`,
    )
    .catch((e) => (L(`PROBE libraries failed: ${e.message}`), null));
  if (libs?.live) writeFileSync(join(out, `${tag}-live.json`), JSON.stringify(libs.live));
  if (libs?.final)
    writeFileSync(
      join(out, `${tag}-final.json`),
      JSON.stringify({ ...libs.final, noise: libs.noise }),
    );
  writeFileSync(join(out, `${tag}-probe.json`), JSON.stringify({ probe: p, endSettleChange: ch }));
}

/**
 * Plain runs (Discover only): the library as it stands now, written as `<tag>-<kind>.json`
 * (`live` and `final`, both at the end of Discover), and at the end the probe's times.
 */
async function saveLibrary(kind) {
  const plain = (l) =>
    l && {
      version: l.version,
      frame: l.frame,
      width: l.width,
      height: l.height,
      ids: Array.from(l.ids),
      starts: Array.from(l.starts),
      pixels: Array.from(l.pixels),
      values: Array.from(l.values, (v) => Math.round(v * 1e5) / 1e5),
    };
  const lib = await page
    .evaluate(
      `(() => { const plain = ${plain.toString()}; const c = window.__cala; return { lib: plain(c.cells.library()), noise: Array.from(c.cells.status()?.footprintNoise ?? []) }; })()`,
    )
    .catch((e) => (L(`PROBE library ${kind} failed: ${e.message}`), null));
  if (lib?.lib)
    writeFileSync(
      join(out, `${tag}-${kind}.json`),
      JSON.stringify(kind === 'final' ? { ...lib.lib, noise: lib.noise } : lib.lib),
    );
  if (kind === 'final') {
    const p = await page.evaluate(() => window.__calaProbe).catch(() => null);
    if (p) {
      const s = (a, b) => (a !== null && b !== null ? ((a - b) / 1000).toFixed(1) : '?');
      L(
        `PROBE plain discover ${s(p.framesDone, p.t0)}s frames ${p.frames} at-frames-done ${JSON.stringify(p.atFramesDone)}`,
      );
      writeFileSync(join(out, `${tag}-probe.json`), JSON.stringify({ probe: p }));
    }
  }
}

/**
 * `--extract`: what Extract produced, as FNV-1a digests of its bytes (cell ids, the footprints
 * solved with, the clipped and the signed traces), written as `<tag>-<kind>.json`: two runs
 * with equal digests produced the same results bit for bit.
 */
async function saveExtractDigest(kind) {
  const d = await page
    .evaluate(async () => {
      const r = window.__cala.pass2.result();
      if (!r) return null;
      const fnv = () => {
        let h = 0x811c9dc5;
        return {
          add(a) {
            const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
            for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193) >>> 0;
          },
          hex: () => h.toString(16).padStart(8, '0'),
        };
      };
      const one = (a) => {
        const f = fnv();
        f.add(a);
        return f.hex();
      };
      const file = async (t) => {
        if (!t) return null;
        const f = fnv();
        for (let s = 0; s < r.frames; s += 1024)
          f.add(await t.readFrames(s, Math.min(r.frames, s + 1024)));
        return f.hex();
      };
      const l = r.library;
      return {
        frames: r.frames,
        cells: r.cells,
        version: r.version,
        source: r.source ?? null,
        ids: one(r.ids),
        footprints: { starts: one(l.starts), pixels: one(l.pixels), values: one(l.values) },
        traces: await file(r.traces),
        signed: await file(r.signed),
      };
    })
    .catch((e) => (L(`EXTRACT_DIGEST failed: ${e.message}`), null));
  L(`EXTRACT_DIGEST ${JSON.stringify(d)}`);
  if (d) writeFileSync(join(out, `${tag}-${kind}.json`), JSON.stringify(d));
}

/**
 * The QC snapshot the page holds (`__cala.cells.qc()`), summed up as `<tag>-cellqc.json`: its basis
 * (`provisional`, `discover` or `extract`), the cells measured and passing, the flag counts and the
 * peak SNR quartiles of the passing cells, and per cell `[id, pass, flags, peak SNR]`. With `extract`, waits up to 60 s for Extract's QC.
 */
async function saveQc(extract = false) {
  if (extract)
    await page
      .waitForFunction(() => window.__cala.cells.qcBasis?.() === 'extract', null, {
        timeout: 60_000,
        polling: 500,
      })
      .catch(() => L('QC extract basis not reached'));
  const q = await page
    .evaluate(() => {
      const c = window.__cala.cells;
      const s = c.qc?.();
      if (!s) return null;
      const q = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null);
      const measured = s.rows.filter((r) => !(r.flags & 8));
      const pass = measured.filter((r) => r.pass);
      const snr = pass.map((r) => r.peakSnr).sort((a, b) => a - b);
      const bit = (b) => measured.filter((r) => r.flags & b).length;
      return {
        basis: c.qcBasis?.() ?? null,
        frame: s.frame,
        cells: s.rows.length,
        measured: measured.length,
        pass: pass.length,
        low_snr: bit(1),
        correlated_pair: bit(2),
        likely_duplicate: bit(4),
        pass_snr_q25: q(snr, 0.25),
        pass_snr_median: q(snr, 0.5),
        pass_snr_q75: q(snr, 0.75),
        global: s.global,
        rows: s.rows.map((r) => [r.id, r.pass ? 1 : 0, r.flags, Math.round(r.peakSnr * 100) / 100]),
      };
    })
    .catch((e) => (L(`QC failed: ${e.message}`), null));
  L(`CELL_QC ${JSON.stringify({ ...q, rows: q?.rows.length })}`);
  if (q) writeFileSync(join(out, `${tag}-cellqc.json`), JSON.stringify(q));
}

/** The work readings of the page, saved (also when a run stops without settling). */
async function saveWork() {
  const w = await page.evaluate(() => window.__calaWork).catch(() => null);
  if (w?.length) writeFileSync(join(out, `${tag}-work.json`), JSON.stringify(w));
  const d = await page
    .evaluate(() => ({
      display: window.__cala.pipeline.displayLog?.() ?? [],
      proc: window.__calaProc ?? [],
    }))
    .catch(() => null);
  if (d?.display.length || d?.proc.length)
    writeFileSync(join(out, `${tag}-display.json`), JSON.stringify(d));
}

/**
 * Whether the page runs with the asked speed and visit workers, from its first work reading that
 * has a pace readout (false: no such reading yet). Throws on a mismatch, so a run whose URL flags
 * did not take effect never passes as the configuration it was asked for.
 */
async function checkFlags() {
  const w = await page.evaluate(() => window.__calaWork?.at(-1) ?? null).catch(() => null);
  if (!w?.work) return false;
  const visitsAsked = new URLSearchParams(csQuery).get('visits');
  const got = { pace: w.pace?.target ?? null, visitWorkers: w.work.visit?.length ?? null };
  L(`FLAGS_CHECK ${JSON.stringify(got)}`);
  if (paceFps && got.pace !== Number(paceFps))
    throw new Error(`--pacefps ${paceFps} asked, the page paces at ${got.pace}`);
  if (visitsAsked !== null && got.visitWorkers !== Number(visitsAsked))
    throw new Error(`visits=${visitsAsked} asked, the page has ${got.visitWorkers} visit workers`);
  return true;
}

/** The page's determinism log (`__calaDetlog`), as `<tag>-detlog.json`. */
async function saveDetlog() {
  const d = await page.evaluate(() => window.__calaDetlog ?? null).catch(() => null);
  if (!d) {
    L('DETLOG none');
    return;
  }
  writeFileSync(join(out, `${tag}-detlog.json`), JSON.stringify(d));
  L(`DETLOG ${d.rows.length} rows (session ${d.session})`);
}

let flagsChecked = false;
let extractSeenAt = null;
let extractSaved = false;
let extractProfiled = false;
/** `--profile-extract`: profile the page and the stage workers for `len` ms. */
async function profileExtractOnce(len) {
  const targets = [{ sid: pageSession, name: 'main' }];
  for (const [sid, u] of workers)
    for (const w of [
      'frame-worker',
      'motion-worker',
      'trace-worker',
      'solve-worker',
      'opfs-writer-worker',
    ])
      if (u.startsWith(w)) targets.push({ sid, name: w.replace('-worker', '') });
  for (const t of targets) {
    await send('Profiler.enable', {}, t.sid);
    await send('Profiler.setSamplingInterval', { interval: profileUs }, t.sid);
  }
  await Promise.all(targets.map((t) => send('Profiler.start', {}, t.sid)));
  L(`PROFILE_EXTRACT start (${targets.map((t) => t.name).join(', ')})`);
  await new Promise((r) => setTimeout(r, len));
  for (const t of targets) {
    const { profile } = await send('Profiler.stop', {}, t.sid);
    writeFileSync(join(out, `${tag}-x-${t.name}.cpuprofile`), JSON.stringify(profile));
    L(`PROFILE_EXTRACT ${t.name}: ${profile.samples?.length ?? 0} samples`);
  }
}
/** At Extract's end: the tap rows, the result's time and route, the library bytes and the record. */
async function saveExtractArtifacts() {
  const info = await page.evaluate(() => {
    const c = window.__cala;
    const r = c.pass2.result();
    return {
      seconds: r?.seconds ?? null,
      frames: r?.frames ?? null,
      cells: r?.cells ?? null,
      source: r?.source ?? 'replay',
      extractor: r?.extractor ?? null,
      stageBusy: c.pass2.stageBusy(),
      motionBackend: c.pass2.motionBackend(),
      tapRows: window.__calaTap?.length ?? 0,
    };
  });
  L(`EXTRACT_INFO ${JSON.stringify(info)}`);
  if (tap) {
    const rows = await page.evaluate(() => JSON.stringify(window.__calaTap));
    writeFileSync(join(out, `${tag}-tap.json`), rows);
  }
  const blobs = await page.evaluate(() => {
    const b64 = (u8) => {
      let s = '';
      for (let i = 0; i < u8.length; i += 0x8000)
        s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      return btoa(s);
    };
    const c = window.__cala;
    const lib = c.cells.libraryBytes();
    const rec = c.pipeline.record?.()?.snapshot?.();
    const u8 = (a) => (a ? b64(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)) : null);
    return {
      library: lib ? b64(lib) : null,
      record: rec
        ? {
            dy: u8(rec.dy),
            dx: u8(rec.dx),
            flags: u8(rec.flags),
            flickerOffset: u8(rec.flickerOffset),
            flickerGain: u8(rec.flickerGain),
            sessionTransforms: rec.sessionTransforms ?? null,
          }
        : null,
    };
  });
  if (blobs.library)
    writeFileSync(join(out, `${tag}-library.bin`), Buffer.from(blobs.library, 'base64'));
  if (blobs.record) writeFileSync(join(out, `${tag}-record.json`), JSON.stringify(blobs.record));
  L(`EXTRACT_SAVED library ${blobs.library ? 'yes' : 'no'} record ${blobs.record ? 'yes' : 'no'}`);
}
let finishedEarly = false;
let pacedLater = false;
let poolJoinLogged = false;
let extractClicked = false;
let discoverDoneAt = null;
let framesDoneAt = null;
const samples = [];
let stop = null;
let lastKey = '';
while (!stop) {
  await page.waitForTimeout(every);
  const r = await sample(false);
  samples.push(r);
  L(fmt(r));
  const wtxt = await page
    .evaluate(() => document.querySelector('[data-testid=work-debug]')?.textContent ?? '')
    .catch(() => '');
  if (wtxt) L(`WORK ${r.t.toFixed(0)}s\n${wtxt}`);
  if (!flagsChecked) flagsChecked = await checkFlags();
  if (paceAfter.length === 2 && r.st?.pst === 'running' && r.t > paceAfter[0] && !pacedLater) {
    pacedLater = true;
    L(`PACE_AFTER ${r.t.toFixed(1)}s -> ${paceAfter[1]} fps`);
    await page.evaluate((fps) => {
      window.__calaPaceAt = {
        t: performance.now(),
        dropped: window.__cala.cells.batch?.()?.droppedFrames ?? 0,
      };
      window.__cala.pipeline.setPaceFps(fps);
    }, paceAfter[1]);
  }
  if (pacedLater && !poolJoinLogged) {
    const j = await page.evaluate(() => window.__calaPoolJoin ?? null).catch(() => null);
    if (j) {
      poolJoinLogged = true;
      L(`POOL_JOINED ${JSON.stringify(j)}`);
    }
  }
  if (finishAfter > 0 && r.st?.pst === 'running' && r.t > finishAfter && !finishedEarly) {
    finishedEarly = true;
    L(`FINISH_EARLY ${r.t.toFixed(1)}s`);
    await page.evaluate(() => window.__cala.pipeline.finishEarly());
  }
  if (
    stopSettleAfter > 0 &&
    framesDoneAt !== null &&
    r.st?.lb?.settling &&
    r.t - framesDoneAt > stopSettleAfter &&
    !settleStopped
  ) {
    settleStopped = true;
    L(`STOP_SETTLE ${r.t.toFixed(1)}s ${JSON.stringify(r.st.lb.settle ?? null)}`);
    await page.click('[data-testid=strip-settle-stop]');
  }
  if (r.rendererFoot > 6000 || r.rendererRss > 6000) stop = 'cap';
  if (r.st?.extract === 'running' && extractSeenAt === null) {
    extractSeenAt = r.t;
    L(`EXTRACT_RUNNING ${r.t.toFixed(1)}s`);
    if (profileExtract.length === 2 && !extractProfiled) {
      extractProfiled = true;
      const [a, len] = profileExtract;
      setTimeout(
        () => void profileExtractOnce(len * 1000).catch((e) => L(`PROFILE_EXTRACT ${e.message}`)),
        a * 1000,
      );
    }
  }
  if (r.st?.extract === 'done' && !extractSaved) {
    extractSaved = true;
    L(`EXTRACT_DONE_SEEN ${r.t.toFixed(1)}s`);
    await saveExtractArtifacts().catch((e) => L(`EXTRACT_SAVE failed: ${e.message}`));
    // A plan's (first) Extract: its digest, as `--single --lookback --extract` writes one.
    if (!single) await saveExtractDigest('extract');
  }
  const key = `${r.st?.pst}|${r.st?.extract}`;
  if (key !== lastKey) lastKey = key;
  const run = r.st?.run ?? '';
  if (single && (lookback || extract)) {
    // Discover (with look-back alongside, if on) settles after its last frame; then Extract.
    if (r.st?.pst === 'done' && framesDoneAt === null) {
      framesDoneAt = r.t;
      L(`DISCOVER_FRAMES_DONE ${r.t.toFixed(1)}s`);
    }
    const settled = r.st?.pst === 'done' && r.st?.final && !r.st?.lb?.settling;
    if (settled && discoverDoneAt === null) {
      discoverDoneAt = r.t;
      L(`DISCOVER_SETTLED ${r.t.toFixed(1)}s ${JSON.stringify(r.st.lb)}`);
      if (settleEngine && r.st.lb?.settle?.engine !== settleEngine)
        throw new Error(
          `--settle-engine ${settleEngine} asked, the Final settle ran ${r.st.lb?.settle?.engine}`,
        );
      // `--lbpool S`: the Final settle runs on worker 0 and the S pool workers.
      const settleWorkers = r.st.lb?.settle?.workers;
      if (lbPool !== '' && round === 1 && settleWorkers !== Number(lbPool) + 1)
        throw new Error(
          `--lbpool ${lbPool} asked, the Final settle ran on ${settleWorkers} workers`,
        );
      if (detlog && round === 1) await saveDetlog();
      if (round === 1) await probeReport();
      if (extract) {
        extractClicked = true;
        // "Extract after Discover" (on by default) starts it by itself: press it only if not.
        await page.waitForTimeout(2000);
        const ext = await page.evaluate(() => window.__cala.pass2.status());
        if (ext === 'idle') await page.click('[data-testid=pass2-run]');
        else L(`EXTRACT_AUTO ${ext}`);
      } else if (restartAfter > 0) {
        // Smoke: Discover again in the same page; the look-back worker must still serve.
        restartAt = r.t;
        L(`RESTART ${r.t.toFixed(1)}s`);
        await page.evaluate(() => void window.__cala.pipeline.start());
      } else stop = 'done';
    }
    if (restartAt !== null && r.t - restartAt > restartAfter) {
      L(
        `RESTART_LB ${(r.t - restartAt).toFixed(1)}s ${r.st?.pst} ${JSON.stringify(r.st?.lb ?? null)}`,
      );
      stop = 'done';
    }
    if (extractClicked && r.st?.extract === 'done') {
      L(`EXTRACT_DONE ${r.t.toFixed(1)}s`);
      await saveExtractDigest(round === 1 ? 'extract' : 'extract2');
      if (single && round === 1) await saveQc(true);
      if (reextract && round === 1) {
        // Extract once more with the same library (its helpers were ended after the first).
        round = 2;
        L(`REEXTRACT ${r.t.toFixed(1)}s`);
        await page.click('[data-testid=pass2-run]');
        await page.waitForFunction(() => window.__cala.pass2.status() === 'running', null, {
          timeout: 60_000,
        });
        await page.waitForFunction(() => window.__cala.pass2.status() === 'done', null, {
          timeout: 30 * 60_000,
          polling: 1000,
        });
        L(`REEXTRACT_DONE`);
        await saveExtractDigest('extract2');
        stop = 'done';
      } else if (again && round === 1) {
        round = 2;
        extractClicked = false;
        discoverDoneAt = null;
        framesDoneAt = null;
        L(`AGAIN ${r.t.toFixed(1)}s`);
        await page.evaluate(() => void window.__cala.pipeline.start());
      } else stop = 'done';
    }
    if (r.st?.pst === 'error' || r.st?.extract === 'error') stop = 'error';
  } else if (single && args.includes('--discover-only')) {
    // Discover only (with `--finish-after S` a short one): stop once its frames are done (the Final
    // settle may still run).
    if (r.st?.pst === 'done') {
      L(`DISCOVER_DONE ${r.t.toFixed(1)}s`);
      stop = 'done';
    }
    if (r.st?.pst === 'error') stop = 'error';
  } else if (single) {
    // Discover at the Look-back level Off: stop once its Final settle has ended.
    if (r.st?.pst === 'done' && r.st?.final) {
      L(`DISCOVER_DONE ${r.t.toFixed(1)}s`);
      await saveLibrary('live');
      await saveLibrary('final');
      await saveQc();
      if (detlog) await saveDetlog();
      stop = 'done';
    }
    if (r.st?.pst === 'error') stop = 'error';
  }
  // A plan ends when its status says every session is done and each run's results zip arrived.
  if (!single && downloads >= planRuns && /done/i.test(run)) {
    // `--reextract`: Extract the plan's (last) run once more in the same page, as the result
    // page's Extract button does; `<tag>-extract2.json` must equal the first digest.
    if (reextract) {
      L(
        `REEXTRACT ${r.t.toFixed(1)}s${reextractFused ? ' (fused)' : ''}${reextractOneFront ? ' (one front worker)' : ''}`,
      );
      // `--reextract-fused` (with `--tap`): unlink the solve worker first, so the trace worker
      // solves in its fused call as it does without one (the frame client still counts it as
      // linked and does not link it again for this Extract).
      if (reextractFused)
        await page.evaluate(() => {
          const t = window.__calaWorkers.find((w) => w.name.startsWith('trace-worker'));
          t.worker.postMessage({ type: 'connect-solve', id: -1 });
        });
      // `--reextract-one-front`: unlink the front helper the same way (the frame client still
      // counts it as linked and does not link it again).
      if (reextractOneFront)
        await page.evaluate(() => {
          const f = window.__calaWorkers.find((w) => w.name.startsWith('frame-worker'));
          f.worker.postMessage({ type: 'link-front', id: -1 });
        });
      await page.evaluate(() => void window.__cala.pass2.run());
      await page.waitForFunction(() => window.__cala.pass2.status() === 'done', null, {
        timeout: 30 * 60_000,
        polling: 1000,
      });
      // Stages that reported busy time (5: with the front helper, 4: the solve worker ran, 3: the
      // trace worker solved).
      L(
        `REEXTRACT_DONE stages ${await page.evaluate(() => window.__cala.pass2.stageBusy().length)}`,
      );
      await saveExtractDigest('extract2');
    }
    stop = 'done';
  }
  if (!single && /^Stopped|error|failed/i.test(run)) stop = 'error: ' + run;
  if (!single && (r.st?.pst === 'error' || r.st?.extract === 'error')) stop = 'error';
  if (r.t > maxMin * 60) stop = 'time';
}
L('STOP ' + stop);
await saveWork();
// The run record as an export would write it (`__cala.runRecord`), as `<tag>-runrecord.json`.
const record = await page.evaluate(() => window.__cala.runRecord?.() ?? null).catch(() => null);
if (record) writeFileSync(join(out, `${tag}-runrecord.json`), JSON.stringify(record));
const readouts = await page
  .$$eval('.cala-readout', (els) => els.map((e) => e.textContent?.trim()).filter(Boolean))
  .catch(() => []);
for (const t of readouts) L(`READOUT ${t}`);
if (lookback) {
  const lb = samples.at(-1)?.st?.lb;
  const sp = lb?.settle;
  const ok =
    stop === 'done' &&
    lb &&
    lb.pushed > 0 &&
    sp &&
    sp.done &&
    (sp.fed === sp.total || sp.stopped) &&
    !lb.error;
  L(`LOOKBACK_CHECK ${ok ? 'PASS' : 'FAIL'} ${JSON.stringify(lb)}`);
  if (!ok) process.exitCode = 1;
}
await page.waitForTimeout(5000);
const end = await sample(true);
samples.push({ ...end, gc: true });
L('end(gc) ' + fmt(end));
writeFileSync(join(out, `${tag}.json`), JSON.stringify(samples));
if (process.env.HOLD) await page.waitForTimeout(+process.env.HOLD * 1000);
ws.close();
burners.forEach((b) => b.kill());
await ctx.close();
rmSync(udd, { recursive: true, force: true });
