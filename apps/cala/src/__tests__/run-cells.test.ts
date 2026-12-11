import { beforeAll, describe, expect, it } from 'vitest';
import { UNBOUNDED } from '../lib/pipeline-plan.ts';
import { compressFeedOptions, fastLoopOptions, normalizeRunCells } from '../lib/run-cells.ts';
import { DEFAULT_PARAMS, DEFAULT_RUN } from './params-fixtures.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

const SETUP = { width: 4, height: 3, batchSize: 8, params: DEFAULT_PARAMS, bitDepth: 8 };

describe('normalizeRunCells', () => {
  it('keeps look-back options only with look-back', () => {
    const asked = {
      factorFile: true,
      settleFraction: 0.5,
      sessionStarts: [100],
    };
    expect(normalizeRunCells(asked)).toEqual({});
    expect(normalizeRunCells({ ...asked, lookback: true })).toEqual({ lookback: true, ...asked });
  });

  it("settles on a stream's factors with or without look-back, never on a recording's", () => {
    expect(normalizeRunCells({ factorSettle: true, settleFraction: 0.5 })).toEqual({
      factorSettle: true,
      settleFraction: 0.5,
    });
    expect(
      normalizeRunCells({ factorSettle: true, lookback: true, lookbackFactors: true }),
    ).toEqual({ lookback: true, factorSettle: true, lookbackFactors: true });
    expect(normalizeRunCells({ factorSettle: true, lookback: true, factorFile: true })).toEqual({
      lookback: true,
      factorFile: true,
    });
  });

  it('keeps settleSpread only with a settle fraction below 1', () => {
    expect(normalizeRunCells({ lookback: true, settleFraction: 0.6, settleSpread: true })).toEqual({
      lookback: true,
      settleFraction: 0.6,
      settleSpread: true,
    });
    expect(normalizeRunCells({ lookback: true, settleFraction: 1, settleSpread: true })).toEqual({
      lookback: true,
    });
    expect(normalizeRunCells({ lookback: true, settleSpread: true })).toEqual({ lookback: true });
    expect(normalizeRunCells({ settleFraction: 0.6, settleSpread: true })).toEqual({});
  });

  it('drops values at their default or out of range', () => {
    expect(
      normalizeRunCells({
        lookback: true,
        settleFraction: 1,
        sessionStarts: [],
        settleVisitRate: 0,
      }),
    ).toEqual({ lookback: true });
    expect(normalizeRunCells({ settleVisitRate: Infinity })).toEqual({});
    expect(normalizeRunCells({ visitSchedule: 'auto', settleVisitRate: 0.4 })).toEqual({
      visitSchedule: 'auto',
      settleVisitRate: 0.4,
    });
  });

  it('is idempotent and copies the session starts', () => {
    const starts = [10, 20];
    const once = normalizeRunCells({ lookback: true, sessionStarts: starts, factorFile: true });
    expect(normalizeRunCells(once)).toEqual(once);
    expect(once.sessionStarts).not.toBe(starts);
  });
});

describe('fastLoopOptions', () => {
  it('passes a Discover run its normalized options and the plan boundaries', () => {
    const o = fastLoopOptions(
      SETUP,
      { session: 2, discover: true, lookback: true, forwardBuffers: 3 },
      [50],
      true,
    );
    expect(o).toEqual({
      ...SETUP,
      session: 2,
      discover: true,
      qc: true,
      residual: false,
      signed: false,
      lookback: true,
      sessionStarts: [50],
      poolSize: 3,
    });
  });

  it('gives Extract its library and no slow-loop options', () => {
    const library = new Uint8Array([1]);
    const o = fastLoopOptions(
      SETUP,
      { session: 0, discover: false, library, lookback: true, signed: true },
      [50],
      true,
    );
    expect(o).toEqual({
      ...SETUP,
      session: 0,
      discover: false,
      qc: true,
      residual: false,
      signed: true,
      initialLibrary: library,
    });
  });

  it('a seeded run asks for the frames before the back half; a replay never does', () => {
    const seeded = { session: 1, discover: true, seeded: true };
    expect(fastLoopOptions(SETUP, seeded, undefined, true).seedMoving).toBe(true);
    expect(fastLoopOptions(SETUP, { session: 1, discover: true }, undefined, true).seedMoving).toBe(
      undefined,
    );
    const replay = { ...seeded, library: new Uint8Array(1) };
    expect(fastLoopOptions(SETUP, replay, undefined, true).seedMoving).toBe(undefined);
  });

  it('does not discover without the slow worker', () => {
    expect(fastLoopOptions(SETUP, { session: 1, discover: true }, undefined, false).discover).toBe(
      false,
    );
    expect(fastLoopOptions(SETUP, undefined, undefined, true)).toMatchObject({
      session: 0,
      discover: true,
    });
  });
});

describe('compressFeedOptions', () => {
  it('maps the compress settings, leaving defaults absent', () => {
    const STREAM = { frameCount: UNBOUNDED, boundaries: [] };
    expect(
      compressFeedOptions({ session: 1, discover: true, compress: true }, SETUP, STREAM),
    ).toEqual({
      width: 4,
      height: 3,
      session: 1,
      window: DEFAULT_RUN.engine.factors.window_frames,
      params: DEFAULT_PARAMS,
      quant: 64,
    });
    expect(
      compressFeedOptions(
        {
          session: 1,
          discover: true,
          compress: true,
          compressTiling: 'offset',
          compressPool: { discover: 2, after: 3 },
          compressBacklogCap: 0,
          compressFrameExtract: true,
          compressGpu: true,
          compressGpuCheck: 2,
        },
        SETUP,
        STREAM,
      ),
    ).toEqual({
      width: 4,
      window: DEFAULT_RUN.engine.factors.window_frames,
      params: DEFAULT_PARAMS,
      quant: 64,
      height: 3,
      session: 1,
      tiling: 'offset',
      pool: { discover: 2, after: 3 },
      backlogCap: 0,
      frameExtract: true,
      gpu: true,
      gpuCheck: 2,
    });
  });

  it('quantizes a 16-bit recording on a range that holds its values', () => {
    const cells = { session: 1, discover: true, compress: true };
    const STREAM = { frameCount: UNBOUNDED, boundaries: [] };
    const q = compressFeedOptions(cells, { ...SETUP, bitDepth: 16 }, STREAM).quant!;
    // Twice the 16-bit full scale fits in the i16 range; 8-bit keeps 1/64 grey level.
    expect(q).toBe(0.25);
    expect(32767 / q).toBeGreaterThanOrEqual(2 * 65535 - 2);
  });

  it("gives a recording's frame count and session starts, so its windows are cut at them", () => {
    const cells = { session: 1, discover: true, compress: true };
    expect(
      compressFeedOptions(cells, SETUP, { frameCount: 1801, boundaries: [900] }),
    ).toMatchObject({ frameCount: 1801, sessionStarts: [900] });
  });
});
