import { beforeAll, describe, expect, it } from 'vitest';
import { FovProjector, type FovProjections } from '../lib/fov-projection.ts';
import { lcg } from './blob-movie.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

/**
 * The projection rules in plain per-pixel form: the f64 sum and count of the
 * finite values in frame order, the max under `v > max`, NaN where a pixel has
 * no data; one span per session.
 */
function reference(
  w: number,
  h: number,
  boundaries: number[],
  batches: { registered: Float32Array; output: Float32Array; start: number; count: number }[],
): FovProjections {
  const px = w * h;
  const accs = new Map<
    number,
    { frames: number; sum: Float64Array; n: Uint32Array; max: Float32Array }
  >();
  const sessionStart = (f: number) => {
    let s = 0;
    while (s < boundaries.length && f >= boundaries[s]) s++;
    return s === 0 ? 0 : boundaries[s - 1];
  };
  for (const b of batches) {
    for (let k = 0; k < b.count; k++) {
      const s = sessionStart(b.start + k);
      let a = accs.get(s);
      if (!a) {
        a = {
          frames: 0,
          sum: new Float64Array(px),
          n: new Uint32Array(px),
          max: new Float32Array(px).fill(-Infinity),
        };
        accs.set(s, a);
      }
      a.frames++;
      for (let i = 0; i < px; i++) {
        const v = b.registered[k * px + i];
        if (Number.isFinite(v)) {
          a.sum[i] += v;
          a.n[i]++;
        }
        const o = b.output[k * px + i];
        if (o > a.max[i]) a.max[i] = o;
      }
    }
  }
  const spans = [...accs.entries()]
    .sort((x, y) => x[0] - y[0])
    .map(([start, a]) => {
      const mean = new Float32Array(px);
      const max = new Float32Array(px);
      for (let i = 0; i < px; i++) {
        mean[i] = a.n[i] > 0 ? a.sum[i] / a.n[i] : NaN;
        max[i] = a.max[i] === -Infinity ? NaN : a.max[i];
      }
      return { start, frames: a.frames, mean, max };
    });
  return { width: w, height: h, spans };
}

const SPECIALS = [NaN, Infinity, -Infinity, 0, -0, 1e-40, 3e38, -3e38];

function batchesOf(w: number, h: number, sizes: number[], seed: number) {
  const px = w * h;
  const u = lcg(seed);
  let start = 0;
  return sizes.map((count) => {
    const make = () => {
      const f = new Float32Array(count * px);
      for (let i = 0; i < f.length; i++)
        f[i] =
          i % 7 === 3
            ? SPECIALS[Math.floor(u() * SPECIALS.length)]
            : (u() - 0.3) * 500 + u() * 1e-3;
      return f;
    };
    const b = { registered: make(), output: make(), start, count };
    start += count;
    return b;
  });
}

function bitsEqual(a: Float32Array, b: Float32Array): boolean {
  if (a.length !== b.length) return false;
  const x = new Uint32Array(a.buffer, a.byteOffset, a.length);
  const y = new Uint32Array(b.buffer, b.byteOffset, b.length);
  return x.every((v, i) => v === y[i]);
}

describe('FovProjector', () => {
  it.each([
    { name: 'one recording', boundaries: [] as number[], sizes: [8, 8, 3, 8, 1] },
    { name: 'sessions split inside a batch', boundaries: [10, 19], sizes: [8, 8, 8, 4] },
  ])('matches the plain per-pixel rules bit for bit: $name', ({ boundaries, sizes }) => {
    const [w, h] = [13, 11];
    const batches = batchesOf(w, h, sizes, 42);
    const p = new FovProjector(w, h, boundaries);
    for (const b of batches) {
      p.addRegistered(b.registered, b.start, b.count);
      p.addOutput(b.output, b.start, b.count);
    }
    const got = p.result();
    p.free();
    const want = reference(w, h, boundaries, batches);
    expect(got.spans.map((s) => [s.start, s.frames])).toEqual(
      want.spans.map((s) => [s.start, s.frames]),
    );
    got.spans.forEach((s, i) => {
      expect(bitsEqual(s.mean, want.spans[i].mean)).toBe(true);
      expect(bitsEqual(s.max, want.spans[i].max)).toBe(true);
    });
  });

  it("hands out each session's accumulator for a batch inside it, none across a boundary", () => {
    const [w, h] = [13, 11];
    const boundaries = [16];
    const batches = batchesOf(w, h, [8, 8, 8, 8], 7);
    const p = new FovProjector(w, h, boundaries);
    for (const b of batches) {
      const images = p.imagesFor(b.start, b.count)!;
      images.addMean(b.registered, b.count);
      images.addMax(b.output, b.count);
    }
    expect(p.imagesFor(12, 8)).toBeNull();
    expect(p.imagesFor(16, 1)).toBe(p.imagesFor(24, 8));
    const got = p.result();
    p.free();
    const want = reference(w, h, boundaries, batches);
    expect(got.spans.map((s) => [s.start, s.frames])).toEqual([
      [0, 16],
      [16, 16],
    ]);
    got.spans.forEach((s, i) => {
      expect(bitsEqual(s.mean, want.spans[i].mean)).toBe(true);
      expect(bitsEqual(s.max, want.spans[i].max)).toBe(true);
    });
  });
});
