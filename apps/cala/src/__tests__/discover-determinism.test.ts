// @vitest-environment node
/**
 * Discover on the frame-indexed schedule over the real WASM bindings: the final library depends on
 * the input and settings only, not on how many visit workers there are or when and in what order
 * their results arrive. The pinned digest is the reference a change to the Discover driver must
 * reproduce bit for bit (or replace, saying why, in the change that moves it).
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { SlowLoop, TraceLibrary, VisitWorker } from '../lib/cala-wasm.ts';
import { FastLoop } from '../lib/fast-loop.ts';
import { SlowRunner } from '../lib/slow-runner.ts';
import { traceBackend } from '../lib/trace-backend.ts';
import { paramsHandle } from '../lib/params-handle.ts';
import type {
  FastToSlow,
  OwnerToVisit,
  SlowToFast,
  SlowToMain,
  VisitToOwner,
} from '../workers/slow-types.ts';
import { lcgClassic } from './blob-movie.ts';
import { initTestWasm } from './wasm-test.ts';
import { engineLayer, resolvedParams } from './params-fixtures.ts';

beforeAll(initTestWasm);

const W = 256;
const H = 256;
const PX = W * H;
const BATCH = 8;
const FRAMES = 640;
/** Cells on a 5 x 5 grid, 48 px apart, jittered by the seed: several tiles hold cells. */
const CELLS: [number, number][] = (() => {
  const rand = lcgClassic(11);
  const out: [number, number][] = [];
  for (let gy = 0; gy < 5; gy++)
    for (let gx = 0; gx < 5; gx++)
      out.push([16 + gy * 48 + Math.floor(rand() * 12), 16 + gx * 48 + Math.floor(rand() * 12)]);
  return out;
})();

/** The movie: Gaussian noise plus four cells with random transients; the same for every call. */
function movie(): Float32Array {
  const rand = lcgClassic(3);
  const gauss = () => {
    let s = 0;
    for (let k = 0; k < 12; k++) s += rand();
    return s - 6;
  };
  const level = CELLS.map(() => 0);
  const out = new Float32Array(FRAMES * PX);
  for (let t = 0; t < FRAMES; t++) {
    for (let c = 0; c < CELLS.length; c++) {
      level[c] *= 0.7;
      if (rand() < 0.08) level[c] += 25;
    }
    const f = out.subarray(t * PX, (t + 1) * PX);
    for (let p = 0; p < PX; p++) f[p] = gauss();
    for (let c = 0; c < CELLS.length; c++) {
      const [cy, cx] = CELLS[c];
      for (let y = cy - 8; y <= cy + 8; y++)
        for (let x = cx - 8; x <= cx + 8; x++)
          f[y * W + x] += level[c] * Math.exp(-((y - cy) ** 2 + (x - cx) ** 2) / 8);
    }
  }
  return out;
}

/** Fixed visit schedule at the highest target, so a 256 x 256 field gets several visits out at once. */
function params(): string {
  return resolvedParams(
    {
      ...engineLayer(6),
      discover: { ...engineLayer(6).discover, visit: { mode: 'fixed', target: 4 } },
    },
    20,
    W,
    H,
  );
}

/**
 * FNV-1a over the arrays' bytes, as 8 hex digits. Library versions and cell ids are left out: they
 * count across every slow loop of the WASM instance, so they depend on what ran before.
 */
function digest(arrays: ArrayBufferView[]): string {
  let h = 0x811c9dc5;
  for (const a of arrays)
    for (const b of new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
      h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/**
 * When visit results reach the slow worker: `prompt` at the next turn; `late` held until the slow
 * worker waits at its barrier, then delivered with the workers in reverse order.
 */
type Delivery = 'prompt' | 'late';

/**
 * Runs Discover over the movie with `workers` visit workers; returns the digest of the final
 * library's footprints, its cell count, the visits made and the most visits out at once.
 */
async function discover(frames: Float32Array, workers: number, delivery: Delivery) {
  const toSlow: FastToSlow[] = [];
  const toMain: SlowToMain[] = [];
  const toFast: SlowToFast[] = [];
  let finalBytes: Uint8Array | null = null;
  let finalVersion = 0;
  const fast = new FastLoop(
    {
      width: W,
      height: H,
      batchSize: BATCH,
      session: 1,
      params: params(),
      visitSchedule: 'fixed',
      startFrame: BATCH,
      budget: 1e8,
      qc: false,
      repeatable: true,
    },
    { postMessage: (msg) => toSlow.push(msg) },
    traceBackend,
  );
  const inbox: OwnerToVisit[][] = Array.from({ length: workers }, () => []);
  const visitWorkers: (VisitWorker | null)[] = Array.from({ length: workers }, () => null);
  const held: { i: number; msg: VisitToOwner }[] = [];
  let jobs = 0;
  let delivered = 0;
  let maxHeld = 0;
  const slow = new SlowRunner({
    create: (i) => new SlowLoop(i.width, i.height, i.fov, i.noise, paramsHandle(i.params)),
    toFast: { postMessage: (msg) => toFast.push(msg) },
    toMain: { postMessage: (msg) => toMain.push(msg) },
    visits: inbox.map((q) => ({ postMessage: (m: OwnerToVisit) => q.push(m) })),
  });
  const runVisitWorkers = () => {
    for (let i = 0; i < workers; i++) {
      for (const msg of inbox[i].splice(0)) {
        if (msg.type === 'init') {
          visitWorkers[i]?.free();
          visitWorkers[i] = new VisitWorker(
            msg.width,
            msg.height,
            msg.fov,
            msg.noise,
            paramsHandle(msg.params),
          );
        } else if (msg.type === 'noise') visitWorkers[i]!.setNoise(msg.noise);
        else if (msg.type === 'job') {
          jobs++;
          const bytes = visitWorkers[i]!.run(msg.bytes);
          held.push({ i, msg: { type: 'result', session: msg.session, bytes, ms: 1 } });
        }
      }
    }
  };
  /** Delivers held results: all of them when the slow worker is stuck, else by the policy. */
  const deliver = (stuck: boolean) => {
    if (delivery === 'prompt' || stuck) {
      const out = held.splice(0);
      maxHeld = Math.max(maxHeld, jobs - delivered);
      delivered += out.length;
      // A port delivers in order: workers are interleaved last first, each in the order it sent.
      if (delivery === 'late') out.sort((x, y) => y.i - x.i);
      for (const r of out) slow.handleVisit(r.i, r.msg);
    }
  };
  /** Hands the slow worker's messages to the fast loop, keeping the newest library's bytes. */
  const takeLibraries = () => {
    for (const m of toFast.splice(0)) {
      if (m.type === 'library' && m.version > finalVersion) {
        finalVersion = m.version;
        finalBytes = m.bytes.slice();
      }
      fast.handleSlow(m);
    }
  };
  /** Feeds one message to the slow worker, running the visit workers until it has taken it. */
  const feed = async (msg: FastToSlow) => {
    let done = false;
    const p = slow.handleAsync(msg, () => Promise.resolve()).then(() => (done = true));
    for (let spins = 0; !done; spins++) {
      runVisitWorkers();
      deliver(spins > 0);
      await new Promise((r) => setImmediate(r));
      if (spins > 10_000) throw new Error('the slow worker never took the message');
    }
    await p;
    runVisitWorkers();
    takeLibraries();
  };
  const calib = {
    fovMask: () => new Uint8Array(PX).fill(1),
    noiseSigma: () => new Float32Array(PX).fill(1),
  };
  for (let start = 0; start < FRAMES; start += BATCH) {
    for (let room = fast.forwardRoom(); room; room = fast.forwardRoom()) {
      while (toSlow.length) await feed(toSlow.shift()!);
      await Promise.race([room, new Promise((r) => setImmediate(r))]);
    }
    fast.process(frames.subarray(start * PX, (start + BATCH) * PX), start, BATCH, calib);
    while (toSlow.length) await feed(toSlow.shift()!);
  }
  fast.end();
  while (toSlow.length) await feed(toSlow.shift()!);
  // The end's drain hands out visits after the last message: run them until the final library.
  const finished = () => toMain.some((m) => m.type === 'status' && m.status.final);
  for (let spins = 0; !finished(); spins++) {
    runVisitWorkers();
    deliver(true);
    await new Promise((r) => setImmediate(r));
    takeLibraries();
    if (spins > 10_000) throw new Error('the slow worker never published its final library');
  }
  takeLibraries();
  const errors = toMain.filter((m) => m.type === 'error');
  expect(errors).toEqual([]);
  if (!finalBytes) throw new Error('no library published');
  const lib = TraceLibrary.fromBytes(finalBytes);
  const cells = lib.cellCount;
  const content = [lib.supportStarts(), lib.supportPixels(), lib.footprintValues()];
  lib.free();
  for (const w of visitWorkers) w?.free();
  fast.dispose();
  return { digest: digest(content), cells, visits: jobs, maxOut: maxHeld };
}

describe('Discover on the frame-indexed schedule', () => {
  it('gives the same final library whatever the visit workers and their timing', async () => {
    // The Rust half (`crates/cala/src/discover/js/determinism.rs`) reads these params from the fixture.
    const fixture = new URL(
      '../../../../crates/cala/tests/fixtures/discover-determinism-params.json',
      import.meta.url,
    );
    expect(params()).toBe(readFileSync(fixture, 'utf8'));
    const frames = movie();
    // The input itself, so a change of the movie is not taken for a change of Discover.
    expect(digest([frames])).toBe('f4609c8b');
    const runs = [
      await discover(frames, 2, 'prompt'),
      await discover(frames, 1, 'late'),
      await discover(frames, 4, 'late'),
    ];
    for (const r of runs) {
      // Several visits out together, so slot order and hand-out order matter.
      expect(r.maxOut).toBeGreaterThan(1);
      expect({ ...r, maxOut: 0 }).toEqual({ ...runs[0], maxOut: 0 });
    }
    expect(runs[0].cells).toBeGreaterThanOrEqual(20);
    expect(runs[0].visits).toBeGreaterThan(30);
    expect(runs[0].digest).toBe('5ce29edf');
  }, 120_000);
});
