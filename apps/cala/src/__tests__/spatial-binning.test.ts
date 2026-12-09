import { beforeAll, describe, expect, it } from 'vitest';
import { entriesFromFiles, FrameSource } from '../lib/frame-source.ts';
import { binnedReader } from '../lib/spatial-binning.ts';
import { FrontStage } from '../lib/pipeline-stages.ts';
import { StagePool } from '../lib/stage-pool.ts';
import { diameterPlan } from '../lib/param-layers.ts';
import { detectScope } from '../lib/scope-detect.ts';
import { mergeLayers, type ParamsLayer } from '../lib/run-params.ts';
import { spatialBinningRefusal } from '../components/RunSettings.tsx';
import { scopePreset } from '../params/presets.ts';
import { seedGridRefusal } from '../lib/seed.ts';
import { buildAvi, makeFile } from './synth-avi.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

const W = 49; // odd: the last column is dropped at 2 × 2
const H = 40;
const FRAMES = 40;

const open = () =>
  FrameSource.open(
    entriesFromFiles([
      makeFile('0.avi', buildAvi({ width: W, height: H, frames: FRAMES }), 'rec'),
      makeFile('metaData.json', '{"frameRate": "20FPS"}', 'rec'),
    ]),
  );

/** Each 2 × 2 block's mean, not rounded, a partial last column or row dropped. */
function reference(raw: Uint8Array, w: number, h: number): Float32Array {
  const bw = Math.floor(w / 2);
  const bh = Math.floor(h / 2);
  const out = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++)
    for (let x = 0; x < bw; x++) {
      const i = 2 * y * w + 2 * x;
      out[y * bw + x] = (raw[i] + raw[i + 1] + raw[i + w] + raw[i + w + 1]) / 4;
    }
  return out;
}

const isFraction = (v: number) => v !== Math.round(v);

const V2: ParamsLayer = { input: { spatial_binning: 2 } };
const v4 = () => scopePreset('miniscope-v4')!.layer;

describe('spatial binning', () => {
  it('reads every frame binned 2 × 2 with the engine arithmetic', async () => {
    const src = await open();
    const binned = binnedReader(src, 2);
    expect([binned.info.width, binned.info.height]).toEqual([24, 20]);
    expect(binned.info.frameCount).toBe(FRAMES);
    const raw = (await src.readFrames(3, 1)) as Uint8Array;
    const got = await binned.readFrames(3, 1);
    expect(got).toBeInstanceOf(Float32Array);
    expect(Array.from(got)).toEqual(Array.from(reference(raw, W, H)));
    // The block means keep their quarter grey levels: nothing rounds them to 8 bits.
    expect(Array.from(got).some(isFraction)).toBe(true);
    expect(binned.info.spatialBinning).toBe(2);
    expect(binnedReader(src, 1)).toBe(src);
    src.dispose();
  });

  it('runs the front stage on the binned frame, the params resolved on the recording', async () => {
    const src = await open();
    const options = {
      calibrationFrames: 16,
      motionWarmupFrames: 16,
      batchSize: 8,
      previewMaxSide: 32,
      paramsLayer: { ...V2, scales: { cell_diameter_px: 12 } },
    };
    const pool = new StagePool(3, options.batchSize * 24 * 20);
    const a = new FrontStage(src, options, () => pool.acquire());
    expect([a.setup.width, a.setup.height]).toEqual([24, 20]);
    expect(a.params.engine.frame).toEqual([24, 20]);
    expect(a.params.context.frame).toEqual([W, H]);
    // A pixel diameter counts pixels of the recording as saved.
    expect(a.params.engine.cell_diameter.px).toBe(6);
    let job = await a.next();
    expect(job).not.toBeNull();
    // Calibration takes the block means as they are; the first job with a preview of the raw frame
    // (at full size: the frame itself) shows their quarter grey levels.
    while (job && !job.raw) job = await a.next();
    expect(job?.raw).toBeDefined();
    expect(Array.from(job!.raw!.data).some(isFraction)).toBe(true);
    a.dispose();
    src.dispose();
  });

  it('halves the footprint and doubles the µm per pixel in the setup plan', () => {
    const one = diameterPlan(v4(), 600);
    const two = diameterPlan(mergeLayers(v4(), V2), 600);
    expect([one.px, two.px]).toEqual([10, 5]);
    expect(two.umPerPx).toBeCloseTo(3.2, 12);
    expect(two.spatialBinning).toBe(2);
    expect(spatialBinningRefusal(v4(), 600)).toBeNull();
  });

  it('refuses 2 × 2 on a recording already subsampled 2 × 2, named after the binning', () => {
    // The V4 preset picked: 304 px is binning 2 at acquisition (3.2 µm per pixel, 5 px cells).
    expect(diameterPlan(v4(), 304).px).toBe(5);
    const plan = diameterPlan(mergeLayers(v4(), V2), 304);
    expect(plan.issues[0]?.pointer).toBe('/input/spatial_binning');
    expect(spatialBinningRefusal(v4(), 304)).toMatch(/2\.5 px/);
  });

  it('takes a detected microscope at binning 1 whatever the width (a crop or a subsampled file)', () => {
    const detected = detectScope({ device: { deviceType: 'Miniscope_V4_BNO' } })!;
    // A 304 px frame named V4 by its metadata is read as a crop: 1.6 µm per pixel, 10 px cells,
    // so 2 × 2 is offered (5 px); the footprint readout notes the frame is half the sensor.
    expect(diameterPlan(detected.layer, 304).px).toBe(10);
    expect(diameterPlan(detected.layer, 304).binningNote).toMatch(/set Sensor binning to 2/);
    expect(spatialBinningRefusal(detected.layer, 304)).toBeNull();
  });

  it('refuses footprints from a past run on another grid, naming the binning', () => {
    // This run bins a 600 px recording to 300 px: a 1 × run's 600 px footprints do not fit.
    expect(seedGridRefusal({ width: 600, height: 600 }, 300, 300, 2)).toMatch(
      /600 × 600 px grid.*300 × 300 px frames \(2 × 2 spatial binning\)/,
    );
    expect(seedGridRefusal({ width: 300, height: 300 }, 300, 300, 2)).toBeNull();
  });
});
