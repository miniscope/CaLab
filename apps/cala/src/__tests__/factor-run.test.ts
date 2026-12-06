import { describe, expect, it } from 'vitest';
import {
  EXTRACT_FILE_REASON,
  FACTOR_CUTS_FILE,
  FACTOR_QUOTA_SHARE,
  FACTOR_TILING,
  factorBytes,
  factorRunPlan,
  factorStorageReason,
  factorsFromPage,
  fileFactorNotes,
  fileFromStart,
} from '../lib/factor-run.ts';
import type { StageRun } from '../lib/run-stages.ts';

/** A Joint run of two sessions of 590 frames. */
const JOINT = { sessionStarts: [590], frameCount: 1180 };

describe('factorRunPlan', () => {
  const base = { live: false, factors: false, compress: false, discover: true };
  it('a live stream with ?factors compresses on the offset grids and settles on its factors', () => {
    expect(factorRunPlan({ ...base, live: true, factors: true })).toEqual({
      compress: FACTOR_TILING,
      factorSettle: true,
      factorFile: false,
    });
    expect(FACTOR_TILING).toBe('offset');
  });
  it('a recording with ?factors is a ?compress run (plain tiles, no factor settle)', () => {
    expect(factorRunPlan({ ...base, factors: true })).toEqual({
      compress: 'plain',
      factorSettle: false,
      factorFile: false,
    });
    expect(factorRunPlan({ ...base, compress: true })).toEqual({
      compress: 'plain',
      factorSettle: false,
      factorFile: false,
    });
  });
  it('a stream without ?factors is as today, with or without ?compress', () => {
    expect(factorRunPlan({ ...base, live: true })).toEqual({
      compress: null,
      factorSettle: false,
      factorFile: false,
    });
    expect(factorRunPlan({ ...base, live: true, compress: true })).toEqual({
      compress: 'plain',
      factorSettle: false,
      factorFile: false,
    });
  });
  it('a stream run without Discover has nothing to settle', () => {
    expect(factorRunPlan({ ...base, live: true, factors: true, discover: false })).toEqual({
      compress: 'plain',
      factorSettle: false,
      factorFile: false,
    });
  });
});

describe('factorRunPlan with ?factors=file', () => {
  const base = { live: false, factors: false, compress: false, discover: true };
  it('a recording compresses on the offset grids and is a factor file run', () => {
    expect(factorRunPlan({ ...base, factors: true, factorsFile: true })).toEqual({
      compress: FACTOR_TILING,
      factorSettle: false,
      factorFile: true,
    });
  });
  it('a stream with ?factors=file is a ?factors stream', () => {
    expect(factorRunPlan({ ...base, live: true, factors: true, factorsFile: true })).toEqual({
      compress: FACTOR_TILING,
      factorSettle: true,
      factorFile: false,
    });
  });
  it('a Joint run with an explicit ?factors=file is a factor file run', () => {
    expect(factorRunPlan({ ...base, factors: true, factorsFile: true, joint: JOINT })).toEqual({
      compress: FACTOR_TILING,
      factorSettle: false,
      factorFile: true,
    });
  });
  it('a run without Discover is a plain ?compress run, Joint or not', () => {
    const plain = { compress: 'plain', factorSettle: false, factorFile: false };
    expect(factorRunPlan({ ...base, factors: true, factorsFile: true, discover: false })).toEqual(
      plain,
    );
    expect(
      factorRunPlan({ ...base, factors: true, factorsFile: true, discover: false, joint: JOINT }),
    ).toEqual(plain);
  });
});

describe('factorsFromPage: the stream default and its switches', () => {
  const page = (q: string) => factorsFromPage(new URLSearchParams(q));
  const plan = (
    q: string,
    live: boolean,
    joint?: { sessionStarts: readonly number[]; frameCount: number },
  ) => {
    const p = page(q);
    return factorRunPlan({
      live,
      factors: p.factors,
      factorsFile: p.factorsFile,
      factorsGpu: p.factorsGpu,
      factorsDefault: p.factorsDefault,
      compress: p.compressAsked,
      discover: true,
      ...(joint ? { joint } : {}),
    });
  };
  const settle = { compress: FACTOR_TILING, factorSettle: true, factorFile: false };
  const none = { compress: null, factorSettle: false, factorFile: false };
  const plain = { compress: 'plain', factorSettle: false, factorFile: false };
  const gpu = { compress: FACTOR_TILING, factorSettle: false, factorFile: true, gpu: true };
  const cpuFile = { compress: FACTOR_TILING, factorSettle: false, factorFile: true };

  it('without a switch a stream is a factor run and a recording a GPU factor run', () => {
    expect(page('')).toMatchObject({
      factors: false,
      factorsFile: true,
      factorsGpu: true,
      factorsDefault: true,
      compressWorker: true,
      review: false,
    });
    expect(plan('', true)).toEqual(settle);
    expect(plan('', false)).toEqual(gpu);
  });
  it('a streamed recording on the GPU route keeps its factors on a slow GPU', () => {
    const streamed = (q: string) => {
      const p = page(q);
      return factorRunPlan({
        live: false,
        factors: p.factors,
        factorsFile: p.factorsFile,
        factorsGpu: p.factorsGpu,
        factorsDefault: p.factorsDefault,
        compress: p.compressAsked,
        discover: true,
        streamed: true,
      });
    };
    expect(streamed('')).toEqual({ ...gpu, gpuKeepOnWait: true });
    expect(streamed('factors=gpu')).toEqual({ ...gpu, gpuKeepOnWait: true });
    // The CPU route has no GPU wait; a local recording keeps the wait rule.
    expect(streamed('factors=file')).toEqual(cpuFile);
    expect(plan('', false)).toEqual(gpu);
  });
  it('a Joint run takes the route a recording takes: the GPU route by default', () => {
    expect(plan('', false, JOINT)).toEqual(gpu);
    expect(plan('', false, JOINT)).toEqual(plan('', false));
    expect(plan('factors=gpu', false, JOINT)).toEqual(gpu);
    expect(plan('factors=file', false, JOINT)).toEqual(cpuFile);
    // Replay: `?factors=0`, with or without `?compress`; a bare `?factors` is a compress run.
    expect(plan('factors=0', false, JOINT)).toEqual(none);
    expect(plan('factors=0&compress', false, JOINT)).toEqual(plain);
    expect(plan('compress', false, JOINT)).toEqual(gpu);
    expect(plan('factors', false, JOINT)).toEqual(plain);
  });
  it('a Joint run whose windows cannot be cut reads the files from its start, with the reason', () => {
    // A session of one frame (the second), and a last session of one frame.
    for (const joint of [
      { sessionStarts: [590, 591], frameCount: 1180 },
      { sessionStarts: [590], frameCount: 591 },
    ]) {
      expect(plan('', false, joint)).toEqual(fileFromStart(FACTOR_CUTS_FILE));
      expect(plan('factors=gpu', false, joint)).toEqual(fileFromStart(FACTOR_CUTS_FILE));
      expect(plan('factors=file', false, joint)).toEqual({
        compress: null,
        factorSettle: false,
        factorFile: true,
        fileReason: FACTOR_CUTS_FILE,
      });
      // `?factors=0` asks for the files: nothing to refuse.
      expect(plan('factors=0', false, joint)).toEqual(none);
    }
    // Sessions of 2 frames can be cut.
    expect(plan('', false, { sessionStarts: [2, 4], frameCount: 6 })).toEqual(gpu);
    expect(plan('factors=file', false, { sessionStarts: [2, 4], frameCount: 6 })).toEqual(cpuFile);
  });
  it('?factors=0 turns factors off for streams and recordings (no compress worker)', () => {
    expect(page('factors=0')).toMatchObject({
      factors: false,
      factorsFile: false,
      factorsGpu: false,
      factorsDefault: false,
      compressWorker: false,
    });
    expect(plan('factors=0', true)).toEqual(none);
    expect(plan('factors=0', false)).toEqual(none);
    expect(plan('factors=0&compress', true)).toEqual(plain);
    expect(plan('factors=0&compress', false)).toEqual(plain);
  });
  it('?factors=file keeps the CPU route and ?factors=gpu is the default route', () => {
    expect(page('factors=file')).toMatchObject({ factorsFile: true, factorsGpu: false });
    expect(plan('factors=file', false)).toEqual(cpuFile);
    expect(plan('factors=gpu', false)).toEqual(gpu);
    expect(plan('factors=gpu', false)).toEqual(plan('', false));
  });
  it('?review keeps the factor default and reviews its offset-grid factors', () => {
    expect(page('review')).toMatchObject({ factorsDefault: true, review: true });
    expect(plan('review', true)).toEqual(settle);
    expect(plan('review', false)).toEqual(gpu);
    expect(page('compress&review')).toMatchObject({ factorsDefault: true, review: true });
    // `?review=0` forces it off for every run; no switch leaves it to each run's setting.
    expect(page('review=0')).toMatchObject({ review: false, reviewOff: true });
    expect(page('')).toMatchObject({ review: false, reviewOff: false });
    expect(plan('compress&review', false)).toEqual(gpu);
  });
  it('?review goes with an explicit ?factors route', () => {
    expect(page('factors&review').review).toBe(true);
    expect(page('factors=file&review').review).toBe(true);
    expect(plan('factors=file&review', false)).toEqual(cpuFile);
  });
  it('?review needs a compress worker: off with ?factors=0 alone, plain tiles with ?compress', () => {
    expect(page('factors=0&review')).toMatchObject({ compressWorker: false, review: false });
    expect(page('factors=0&compress&review')).toMatchObject({ review: true });
    expect(plan('factors=0&compress&review', false)).toEqual(plain);
    expect(plan('factors=0&compress&review', true)).toEqual(plain);
  });
  it('?compress alone changes no default: a stream is a factor run, a recording a GPU factor run', () => {
    expect(plan('compress', true)).toEqual(settle);
    expect(plan('compress', false)).toEqual(gpu);
  });
  it('?factors=gpu is ?factors=file compressed on the GPU, for a recording only', () => {
    expect(page('factors=gpu')).toMatchObject({
      factors: true,
      factorsFile: true,
      factorsGpu: true,
    });
    expect(page('factors=file').factorsGpu).toBe(false);
    const p = page('factors=gpu');
    const input = {
      factors: p.factors,
      factorsFile: p.factorsFile,
      factorsGpu: p.factorsGpu,
      compress: p.compressAsked,
      discover: true,
    };
    expect(factorRunPlan({ ...input, live: false })).toEqual({
      compress: FACTOR_TILING,
      factorSettle: false,
      factorFile: true,
      gpu: true,
    });
    expect(factorRunPlan({ ...input, live: true })).toEqual(settle);
  });
  it('?factors and ?factors=file keep their meaning', () => {
    expect(plan('factors', true)).toEqual(settle);
    expect(plan('factors', false)).toEqual(plain);
    expect(plan('factors=file', true)).toEqual(settle);
    expect(plan('factors=file', false)).toEqual({
      compress: FACTOR_TILING,
      factorSettle: false,
      factorFile: true,
    });
  });
});

describe('factorStorageReason: the storage check at a factor run start', () => {
  const run = { frames: 10_000, width: 600, height: 600 };
  const need = factorBytes(run.frames, run.width, run.height);
  it('passes when the factors fit in their share of the free storage', async () => {
    const free = need / FACTOR_QUOTA_SHARE + 1;
    expect(await factorStorageReason(run, async () => ({ quota: free + 5e9, usage: 5e9 }))).toBe(
      null,
    );
  });
  it('refuses with the sizes when they do not', async () => {
    const free = need / FACTOR_QUOTA_SHARE - 1;
    const reason = await factorStorageReason(run, async () => ({ quota: free + 5e9, usage: 5e9 }));
    expect(reason).toMatch(
      /^The factors of this run would need about \d+\.\d GB of browser storage/,
    );
    // Only the settle depends on the factors: Extract replays the file in every factor run.
    expect(reason).toContain('so the Final settle reads the file');
    expect(reason).not.toContain('Extract');
    // Usage counts against the quota.
    expect(
      await factorStorageReason(run, async () => ({ quota: need * 10, usage: need * 9.9 })),
    ).not.toBe(null);
  });
  it("counts the previous run's factors, which the run's start removes, as free", async () => {
    const estimate = async () => ({ quota: need * 3, usage: need * 2 });
    expect(await factorStorageReason(run, estimate)).not.toBe(null);
    expect(await factorStorageReason(run, estimate, need * 2)).toBe(null);
    // Never more than the usage.
    expect(
      await factorStorageReason(run, async () => ({ quota: need, usage: 0 }), need * 9),
    ).not.toBe(null);
  });
  it('passes when the browser does not tell (no quota, or the estimate fails)', async () => {
    expect(await factorStorageReason(run, async () => ({}))).toBe(null);
    expect(await factorStorageReason(run, async () => ({ usage: 1 }))).toBe(null);
    expect(
      await factorStorageReason(run, () => Promise.reject(new Error('no storage manager'))),
    ).toBe(null);
  });
  it('sizes the factors by frames and pixels', () => {
    expect(factorBytes(2000, 600, 600)).toBe(2 * factorBytes(1000, 600, 600));
    expect(factorBytes(1000, 300, 600)).toBe(factorBytes(1000, 600, 600) / 2);
  });
});

describe("fileFactorNotes: a recording's factor run reads the factors for the settle only", () => {
  const discover = (settleSource?: 'factors' | 'file'): StageRun =>
    ({ stage: 'discover', outcome: 'done', ...(settleSource ? { settleSource } : {}) }) as StageRun;
  const extract: StageRun = {
    stage: 'extract',
    outcome: 'done',
    source: 'file',
    sourceReason: EXTRACT_FILE_REASON,
  } as StageRun;
  it('says the settle read the factors and Extract replayed the file', () => {
    expect(fileFactorNotes([discover('factors'), extract])).toEqual([
      "A recording's factor run: the Final settle read the factors; Extract replayed the file (stage records: settle_source, source and their reasons).",
    ]);
  });
  it('a settle on the file, and a run with no Extract yet', () => {
    expect(fileFactorNotes([discover('file'), extract])[0]).toContain(
      'the Final settle re-read the file; Extract replayed the file',
    );
    expect(fileFactorNotes([discover('factors')])[0]).toContain('Extract did not run');
  });
  it('a run without factors has no notes', () => {
    expect(
      fileFactorNotes([discover(), { stage: 'extract', outcome: 'done' } as StageRun]),
    ).toEqual([]);
  });
  it("Extract's reason names what solving on the factors does to weak events", () => {
    expect(EXTRACT_FILE_REASON).toMatch(/^Extract reads the file/);
    expect(EXTRACT_FILE_REASON).toContain('weak events');
  });
});
