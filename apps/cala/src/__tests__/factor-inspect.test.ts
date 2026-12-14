// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import { FactorWindow, tileLayout } from '../lib/cala-wasm.ts';
import { CompressFeed, type CompressFeedOptions } from '../lib/compress-feed.ts';
import {
  componentRows,
  explainedOf,
  factorsUnavailable,
  finiteMean,
  firstGridTiles,
  GREY_LUT,
  KEEP_RHO_MIN,
  keepThreshold,
  lag1Autocorr,
  LeftoverMean,
  leftoverOf,
  lutToRgba,
  mapSpread,
  meanRank,
  noiseName,
  sampleFrame,
  sampleFramesIn,
  sampleIndex,
  sampleName,
  SAMPLE_EVERY,
  sessionOf,
  sessionOfResult,
  sigmaDiff,
  singularValues,
  tileAt,
  tileStatsOf,
  unitColumn,
  windowAt,
  windowsIn,
} from '../lib/factor-inspect.ts';
import { FactorSource } from '../lib/factor-source.ts';
import type { FastToCompress } from '../workers/compress-types.ts';
import { runner } from './compress-fixtures.ts';
import { DEFAULT_PARAMS } from './params-fixtures.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

const W = 40;
const H = 24;
const PX = W * H;
const TILE = 16;

/** Frame `t` of a movie that is rank 3 in time, plus a fixed pattern. */
function frame(t: number): Float32Array {
  const out = new Float32Array(PX);
  const a = t / 9;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const b = (x + 2 * y) / 11;
      out[y * W + x] =
        20 +
        9 * Math.sin(a) * Math.cos(b) +
        5 * Math.cos(0.7 * a) * Math.sin(2 * b) +
        3 * Math.sin(1.9 * a) * Math.cos(3 * b);
    }
  return out;
}

function batch(start: number, count: number): Float32Array {
  const out = new Float32Array(count * PX);
  for (let i = 0; i < count; i++) out.set(frame(start + i), i * PX);
  return out;
}

function feedOf(extra: Partial<CompressFeedOptions>) {
  const sent: FastToCompress[] = [];
  const feed = new CompressFeed(
    {
      width: W,
      height: H,
      session: 3,
      params: DEFAULT_PARAMS,
      tile: TILE,
      window: 100,
      quant: 64,
      tiling: 'offset',
      ...extra,
    },
    { postMessage: (m) => sent.push(m) },
  );
  return { feed, sent };
}

const floats = (b: Uint8Array) => new Float32Array(b.slice().buffer);

describe('frames, windows and sessions', () => {
  it('keeps one frame in SAMPLE_EVERY, mid-block', () => {
    expect(sampleIndex(150)).toBe(0);
    expect(sampleIndex(150 + SAMPLE_EVERY)).toBe(1);
    expect(sampleIndex(149)).toBeNull();
    expect(sampleFrame(2)).toBe(750);
    expect(sampleFramesIn(0, 1000)).toEqual([150, 450, 750]);
    expect(sampleFramesIn(451, 751)).toEqual([750]);
    expect(sampleFramesIn(0, 150)).toEqual([]);
  });

  it('maps a frame to its session and window', () => {
    expect([0, 199, 200, 590].map((f) => sessionOf(f, [200, 590]))).toEqual([0, 0, 1, 2]);
    expect(sessionOf(10, [0])).toBe(0);
    const windows = [
      { index: 0, start: 0, frames: 100 },
      { index: 1, start: 100, frames: 100 },
      { index: 2, start: 200, frames: 50 },
    ];
    expect(windowAt(windows, 0)?.index).toBe(0);
    expect(windowAt(windows, 199)?.index).toBe(1);
    expect(windowAt(windows, 249)?.index).toBe(2);
    expect(windowAt(windows, 250)).toBeNull();
    expect(windowsIn(windows, 150, 60).map((w) => w.index)).toEqual([1, 2]);
  });

  it("reads a Joint session's place from meta_json.session, else the whole run", () => {
    expect(
      sessionOfResult({ session: { mode: 'joint', index: 1, start_frame: 590 } }, 590),
    ).toEqual({ start: 590, frames: 590, index: 1 });
    expect(sessionOfResult({ session: { mode: 'separate', index: 2, start_frame: 0 } }, 9)).toEqual(
      { start: 0, frames: 9, index: 0 },
    );
    expect(sessionOfResult({}, 9)).toEqual({ start: 0, frames: 9, index: 0 });
  });

  it('says why a result has no factors to inspect', () => {
    const held = { run: 'r1', streams: ['a', 'b'] };
    const base = {
      compressing: true,
      held,
      result: { run: 'r1', session: 'b' },
      windows: 3,
      final: true,
    };
    expect(factorsUnavailable(base)).toBeNull();
    expect(factorsUnavailable({ ...base, compressing: false })).toMatch(/without factors/);
    expect(factorsUnavailable({ ...base, held: null })).toMatch(/newest run/);
    expect(factorsUnavailable({ ...base, result: { run: 'r0', session: 'b' } })).toMatch(
      /another run/,
    );
    expect(factorsUnavailable({ ...base, result: { run: 'r1', session: 'c' } })).toMatch(
      /another run/,
    );
    expect(factorsUnavailable({ ...base, windows: 0 })).toMatch(/kept no factors/);
    // No window yet while the compressor still writes: not a reason (the caller waits for it).
    expect(factorsUnavailable({ ...base, windows: 0, final: false })).toBeNull();
  });
});

describe('tiles', () => {
  it('counts the first grid as the engine lays the offset grids out', () => {
    for (const [w, h, t] of [
      [40, 24, 16],
      [33, 33, 16],
      [600, 400, 64],
      [64, 64, 64],
      [10, 10, 64],
    ]) {
      const offset = tileLayout(w, h, t, 'offset').length / 4;
      const plain = tileLayout(w, h, t, 'plain').length / 4;
      expect(firstGridTiles(w, h, t)).toBe(plain);
      expect(offset).toBeGreaterThanOrEqual(plain);
    }
  });

  it('reads tile stats, their grid, explained variance and the tile under a pixel', () => {
    const flat = [0, 0, 16, 16, 4, 8, 100, 90, 8, 8, 16, 16, 2, 6, 50, 49, 0, 0, 8, 8, 1, 4, 0, 0];
    const tiles = tileStatsOf(flat, 1);
    expect(tiles.map((t) => [t.index, t.grid, t.rank, t.svdRank])).toEqual([
      [0, 0, 4, 8],
      [1, 1, 2, 6],
      [2, 1, 1, 4],
    ]);
    expect(explainedOf(tiles[0])).toBeCloseTo(0.9);
    expect(explainedOf(tiles[2])).toBeNaN();
    expect(meanRank(tiles)).toBeCloseTo(7 / 3);
    expect(tileAt(tiles, 0, 15, 15)?.index).toBe(0);
    expect(tileAt(tiles, 1, 10, 10)?.index).toBe(1);
    expect(tileAt(tiles, 0, 16, 16)).toBeNull();
  });

  it('gives the singular values as the column norms of the scaled left factors', () => {
    // 3 pixels x rank 2: columns (3, 4, 0) and (0, 0, 2).
    const spatial = new Float32Array([3, 0, 4, 0, 0, 2]);
    expect([...singularValues(spatial, 3, 2)]).toEqual([5, 2]);
  });

  it("cuts at the compressor's lag-1 threshold: 4/√frames, never below 0.2", () => {
    expect(keepThreshold(600)).toBe(KEEP_RHO_MIN);
    expect(keepThreshold(400)).toBe(KEEP_RHO_MIN);
    expect(keepThreshold(50)).toBeCloseTo(4 / Math.sqrt(50));
  });

  it('gives the lag-1 autocorrelation of a column, mean removed', () => {
    // 4 frames x rank 2: column 0 alternates (−1 at lag 1 up to the end effect), column 1 is a ramp.
    const temporal = [1, 0, -1, 1, 1, 2, -1, 3];
    expect(lag1Autocorr(temporal, 4, 2, 0)).toBeCloseTo(-0.75);
    // Ramp 0..3, mean 1.5: (−1.5·−0.5 + −0.5·0.5 + 0.5·1.5) / 5 = 0.25.
    expect(lag1Autocorr(temporal, 4, 2, 1)).toBeCloseTo(0.25);
    expect(lag1Autocorr([2, 2, 2], 3, 1, 0)).toBe(0);
  });

  it('scales a column to unit length and lists components with their share and autocorrelation', () => {
    expect([...unitColumn([3, 0, 4, 1], 2, 2, 0)]).toEqual([0.6, 0.8].map(Math.fround));
    expect([...unitColumn([0, 0], 2, 1, 0)]).toEqual([0, 0]);
    // 2 x 2 tile (4 pixels), rank 2 over 3 frames; energy 50.
    const spatial = new Float32Array([3, 0, 4, 0, 0, 1, 0, 0]);
    const temporal = new Float32Array([1, 0, 0, 1, -1, 0]);
    const { rows, frames } = componentRows(
      { w: 2, h: 2, energy: 50 },
      {
        rank: 2,
        spatial,
        temporal,
      },
    );
    expect(frames).toBe(3);
    expect(rows.map((r) => r.j)).toEqual([0, 1]);
    expect(rows.map((r) => r.share)).toEqual([0.5, 0.02]);
    expect([...rows[0].spatial]).toEqual([0.6, 0.8, 0, 0].map(Math.fround));
    expect(rows[1].rho).toBeCloseTo(lag1Autocorr(temporal, 3, 2, 1));
    expect(componentRows({ w: 2, h: 2, energy: 0 }, { rank: 0, spatial, temporal }).rows).toEqual(
      [],
    );
  });
});

describe('difference and leftover', () => {
  it('divides the difference by σ, NaN where an input is missing or σ is not positive', () => {
    const raw = new Float32Array([10, 10, NaN, 10]);
    const rebuilt = new Float32Array([7, 13, 1, 10]);
    const sigma = new Float32Array([1.5, 1, 1, 0]);
    expect([...sigmaDiff(raw, rebuilt, sigma)]).toEqual([2, -3, NaN, NaN]);
  });

  it('is 0 where the rank cut removed noise only and positive where it dropped signal', () => {
    const discarded = new Float32Array([4, 12, NaN, 1]);
    const sigma = new Float32Array([2, 2, 2, 0]);
    expect([...leftoverOf(discarded, sigma)]).toEqual([0, 2, NaN, NaN]);
  });

  it('averages window maps by their frames, leaving NaN pixels out', () => {
    const acc = new LeftoverMean(2);
    acc.add(new Float32Array([0, NaN]), 600);
    acc.add(new Float32Array([3, 1]), 200);
    expect([...acc.result()]).toEqual([0.75, 1]);
    expect(acc.frames).toBe(800);
    expect(finiteMean([1, NaN, 3])).toBe(2);
    expect(finiteMean([NaN])).toBeNaN();
  });

  it('maps values through a lookup table on a fixed range', () => {
    const rgba = lutToRgba([0, 255, 1000, NaN], 0, 255, GREY_LUT, [1, 2, 3, 4]);
    expect([...rgba]).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 1, 2, 3, 4]);
  });
});

describe('map spread', () => {
  it('gives min, median, 99th percentile and max of the finite values', () => {
    const map = Float32Array.from({ length: 101 }, (_, i) => i - 50);
    map[3] = NaN;
    const sp = mapSpread(map)!;
    expect(sp.n).toBe(100);
    expect([sp.min, sp.max]).toEqual([-50, 50]);
    expect(sp.p50).toBeCloseTo(0.5);
    expect(sp.p99).toBeCloseTo(49.01);
    expect(mapSpread([NaN])).toBeNull();
  });
});

describe('the files beside the factors', () => {
  it('keeps one input frame in SAMPLE_EVERY and the newest noise map of each session', async () => {
    const { feed, sent } = feedOf({ frameCount: 320, sessionStarts: [200] });
    const sigma = (v: number) => new Float32Array(PX).fill(v);
    // A map that comes before the first batch waits for the run's init.
    feed.noise(0, sigma(1));
    feed.push(batch(0, 160), 0, 160);
    feed.noise(160, sigma(2));
    feed.push(batch(160, 100), 160, 100);
    feed.noise(260, sigma(3));
    feed.push(batch(260, 60), 260, 60);
    feed.end();
    expect(sent.slice(0, 3).map((m) => m.type)).toEqual(['init', 'noise', 'chunk']);
    const { r, store, toMain } = runner();
    for (const m of sent) await r.handle(m);
    await r.idle();
    expect(toMain.filter((m) => m.type === 'error')).toEqual([]);
    expect([...store.files.keys()].filter((n) => !/^f\d+\.bin$/.test(n)).sort()).toEqual([
      noiseName(0),
      noiseName(1),
      sampleName(0),
    ]);
    expect(floats(store.files.get(sampleName(0))!)).toEqual(frame(sampleFrame(0)));
    // Session 0's newest map came with frame 160, session 1's with frame 260.
    expect(floats(store.files.get(noiseName(0))!)).toEqual(sigma(2));
    expect(floats(store.files.get(noiseName(1))!)).toEqual(sigma(3));
  });

  it('reads back the tiles of both grids, the rebuilt frames, the components and the discarded map', async () => {
    const { feed, sent } = feedOf({ frameCount: 300 });
    feed.noise(0, new Float32Array(PX).fill(0.5));
    feed.push(batch(0, 300), 0, 300);
    feed.end();
    const { r, store } = runner();
    for (const m of sent) await r.handle(m);
    await r.idle();
    const windows = [0, 1, 2].map((i) => ({ index: i, start: 100 * i, frames: 100 }));
    const src = new FactorSource(
      { folder: 'run', tiling: 'offset', windows },
      { read: (name) => store.readAll(name) },
      (b) => FactorWindow.fromBytes(b),
    );
    const win = await src.window(windows[1]);
    const layout = tileLayout(W, H, TILE, 'offset');
    expect(win.tiles.map((t) => [t.x0, t.y0, t.w, t.h])).toEqual(
      win.tiles.map((_, i) => [...layout.slice(4 * i, 4 * i + 4)]),
    );
    expect(win.tiles.filter((t) => t.grid === 0)).toHaveLength(firstGridTiles(W, H, TILE));
    // The movie is rank 3: every tile keeps nearly all its energy.
    for (const t of win.tiles) expect(explainedOf(t)).toBeGreaterThan(0.99);
    const raw = (await src.sample(sampleFrame(0), PX))!;
    expect(raw).toEqual(frame(sampleFrame(0)));
    const rebuilt = win.rebuild(sampleFrame(0));
    let worst = 0;
    for (let p = 0; p < PX; p++) worst = Math.max(worst, Math.abs(raw[p] - rebuilt[p]));
    expect(worst).toBeLessThan(0.05);
    const d = win.discarded();
    expect(d).toHaveLength(PX);
    expect(Math.max(...d)).toBeLessThan(0.01);
    const t0 = win.tiles[0];
    const c = win.components(t0.index);
    const s = singularValues(c.spatial, t0.w * t0.h, c.rank);
    expect([...s].reduce((a, v) => a + v * v, 0) / t0.kept).toBeCloseTo(1, 2);
    expect(c.temporal).toHaveLength(100 * c.rank);
    // Every kept component of every tile passes the keep rule as the panel recomputes it.
    for (const t of win.tiles) {
      const { rows, frames } = componentRows(t, win.components(t.index));
      expect(frames).toBe(100);
      expect(rows).toHaveLength(t.rank);
      for (const r of rows) expect(r.rho).toBeGreaterThan(keepThreshold(frames));
    }
    expect(await src.noiseMap(0, PX)).toEqual(new Float32Array(PX).fill(0.5));
    expect(await src.noiseMap(1, PX)).toBeNull();
    expect(await src.sample(151, PX)).toBeNull();
    // A summary leaves the cache as it is; the views stay open until their window is evicted.
    expect((await src.summary(windows[0])).tiles).toHaveLength(win.tiles.length);
    expect(() => win.rebuild(150)).not.toThrow();
    await src.window(windows[2]);
    expect(() => win.rebuild(150)).not.toThrow();
    src.dispose();
    expect(() => win.rebuild(150)).toThrow(/no longer open/);
  });
});
