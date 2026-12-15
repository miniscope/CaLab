// @vitest-environment node
/**
 * Seeded runs and Apply (`lib/seed.ts`, `SlowRunner.setSeed`): the params' request, the cells
 * taken, the wire, the run file's link, the lineage match file, a plan step's links as params,
 * and the slow worker placing the seed with the first batch (an Apply run makes no visits and
 * rebuilds its last library).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  parseIds,
  plannedSeedLink,
  prepareSeed,
  seedLink,
  shiftLabel,
  seedRequest,
  seedWire,
  selectSeedIds,
  type SeedOrigin,
} from '../lib/seed.ts';
import { SlowRunner } from '../lib/slow-runner.ts';
import { baseLayers, stepLinkLayer } from '../lib/project-store.ts';
import { configText, isRefusal, readConfig } from '../lib/config-file.ts';
import type { ParamsLayer } from '../lib/run-params.ts';
import { emptyProject, fileText, nextMatchId, readText, seedMatch } from '@calab/project';
import { calaRunFile } from '../lib/run-file.ts';
import type { LoadedResult } from '../lib/result-file.ts';
import type { QcSnapshot } from '../lib/qc.ts';
import {
  seedReport,
  type FastToSlow,
  type OwnerToVisit,
  type SeedWire,
  type SlowToMain,
} from '../workers/slow-types.ts';
import { fakeLib, INIT, stubSlowLoop } from './slow-fixtures.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

/** A three-cell export (ids 3, 5, 9), cell 5 failing QC, with a mean image and skirts. */
function result(over: Partial<LoadedResult> = {}): LoadedResult {
  const ids = Uint32Array.of(3, 5, 9);
  const byId = new Map(
    [3, 5, 9].map((id) => [id, { id, pass: id !== 5 }] as const),
  ) as unknown as QcSnapshot['byId'];
  return {
    formatVersion: 9,
    meta: {
      run: {
        run: { id: 'r-src' },
        config: { fingerprint: 'sha256:ab', resolved: { scales: { cell_diameter_px: 10 } } },
        derived: { '/scales/cell_diameter_px': { value: 12.5 } },
        results: [{ stream: 's1', id_space: 'cala:r-src' }],
      },
    },
    label: 's1',
    width: 4,
    height: 2,
    frames: 10,
    fps: 20,
    ids,
    library: {
      version: 7,
      frame: 10,
      width: 4,
      height: 2,
      ids,
      centers: Float32Array.of(0, 0, 1, 1, 1, 3),
      radii: Float32Array.of(1, 1, 1),
      starts: Uint32Array.of(0, 1, 2, 3),
      pixels: Uint32Array.of(0, 5, 7),
      values: Float32Array.of(1, 1, 1),
      skirt: {
        starts: Uint32Array.of(0, 1, 1, 1),
        blocks: Uint32Array.of(0),
        values: Float32Array.of(0.1),
        blockPx: 8,
      },
    },
    firstSeen: new Map(),
    qc: { byId, rows: [] } as unknown as QcSnapshot,
    stages: [],
    images: [
      {
        key: 'fov_mean',
        width: 4,
        height: 2,
        data: new Float32Array(8).fill(2),
        range: { lo: 0, hi: 1 },
        domain: '',
      },
    ],
    flatField: null,
    history: null,
    missing: new Set(),
    readFrames: async () => new Float32Array(0),
    readSignedFrames: null,
    boundary: null,
    keep: null,
    ...over,
  };
}

const ORIGIN: SeedOrigin = {
  run: 'r-src',
  stream: 's1',
  artifact: 'cala-export.npz',
  idSpace: 'cala:r-src',
  fingerprint: 'sha256:ab',
  sourceDiameterPx: 12.5,
};

describe('seedRequest', () => {
  it('reads the params seed block; no source is no seed', () => {
    expect(seedRequest({})).toBeNull();
    expect(seedRequest({ seed: { from: null } })).toBeNull();
    expect(seedRequest({ seed: { from: { run: null, file: null } } })).toBeNull();
    expect(
      seedRequest({ seed: { from: { run: 'r1', stream: 's' }, select: 'qc_pass', apply: true } }),
    ).toEqual({
      from: { run: 'r1', stream: 's', file: null },
      select: 'qc_pass',
      ids: [],
      apply: true,
    });
    expect(
      seedRequest({ seed: { from: { file: 'x.npz' }, select: 'weird', ids: [1, 2.5, 3] } }),
    ).toEqual({
      from: { run: null, stream: null, file: 'x.npz' },
      select: 'all',
      ids: [1, 3],
      apply: false,
    });
  });
});

describe('selectSeedIds and seedWire', () => {
  it('takes all, the QC passes, or the listed ids, in export order', () => {
    const r = result();
    expect([...selectSeedIds(r, 'all')]).toEqual([3, 5, 9]);
    expect([...selectSeedIds(r, 'qc_pass')]).toEqual([3, 9]);
    expect([...selectSeedIds(r, 'ids', [9, 3, 42])]).toEqual([3, 9]);
    expect([...selectSeedIds(result({ qc: null }), 'qc_pass')]).toEqual([]);
  });

  it('carries the arrays, skirts and mean image; every cell is an empty keep', () => {
    const w = seedWire(result(), Uint32Array.of(3, 5, 9), false);
    expect(w.keep.length).toBe(0);
    expect(w.reference?.length).toBe(8);
    expect(w.skirt?.blockPx).toBe(8);
    expect(seedWire(result(), Uint32Array.of(9), true).keep).toEqual(Uint32Array.of(9));
    expect(seedWire(result({ images: [] }), Uint32Array.of(9), true).reference).toBeNull();
  });

  it('prepareSeed reads the source and refuses an empty selection', async () => {
    const open = async () => ({ result: result(), artifact: 'cala-export.npz' });
    const req = seedRequest({ seed: { from: { run: 'r-src', stream: 's1' }, select: 'qc_pass' } })!;
    const p = await prepareSeed(req, open);
    expect([...p.wire.keep]).toEqual([3, 9]);
    expect(p.origin).toEqual(ORIGIN);
    await expect(prepareSeed({ ...req, select: 'ids', ids: [1] }, open)).rejects.toThrow(/No cell/);
  });
});

describe('links and the match file', () => {
  const report = seedReport([0, 0, -2, 3, 0.04, -2.2, 3.1, 0.8, 0.2, 3, 2, 1, 3, 9], false, 50);

  it('reads the slow worker answer', () => {
    expect(report).toMatchObject({
      method: 'shift',
      transform: [0, -2, 3],
      ncc: 0.8,
      offered: 3,
      kept: 2,
      dropped: 1,
      frame: 50,
    });
    expect([...report.keptIds]).toEqual([3, 9]);
    expect(seedReport([3, 0, 0, 0, 0, 0, 0, NaN, NaN, 1, 1, 0, 4], true, 0).ncc).toBeNull();
  });

  it('writes a seed link (a library link for Apply) with counts and alignment', () => {
    expect(seedLink(ORIGIN, 'qc_pass', report)).toMatchObject({
      role: 'seed',
      run: 'r-src',
      stream: 's1',
      id_space: 'cala:r-src',
      select: 'qc_pass',
      cells_offered: 3,
      cells_kept: 2,
      alignment: { dy: -2, dx: 3, rot_deg: 0, score: 0.8, method: 'session-align:shift' },
      source_fingerprint: 'sha256:ab',
      source_scales: { cell_diameter_px: 12.5 },
    });
    const wire = seedWire(result(), Uint32Array.of(3, 9), true);
    const req = {
      from: { run: 'r-src', stream: 's1', file: null },
      select: 'qc_pass' as const,
      ids: [],
      apply: true,
    };
    expect(plannedSeedLink(ORIGIN, req, wire)).toMatchObject({
      role: 'library',
      cells_offered: 2,
      cells_kept: null,
    });
  });

  it('pairs the seed ids still in the final cells; ids count up', () => {
    expect(nextMatchId([])).toBe('m-0001');
    expect(nextMatchId(['identity/m-0001.json', 'identity/m-0009.json'])).toBe('m-0010');
    const m = seedMatch('m-0002', 'r-new', 'cala:r-src', 'cala:r-new', [9, 3, 5], [3, 9, 12]);
    expect(m).toEqual({
      format: 'calab-cell-match',
      version: 2,
      id: 'm-0002',
      method: 'seed',
      made_by: 'r-new',
      a: 'cala:r-src',
      b: 'cala:r-new',
      pairs: [
        [3, 3],
        [9, 9],
      ],
      scores: null,
    });
  });

  it('the run file carries the links and, for Apply, the source id space', () => {
    const doc = calaRunFile({
      id: 'r-new',
      project: null,
      plan: null,
      status: 'planned',
      stopped: null,
      created: 't',
      updated: 't',
      version: 'v',
      sessions: [
        {
          record: {
            index: 0,
            name: 's2',
            dir: 's2',
            resultsPath: 's2',
            startFrame: 0,
            frames: 10,
            fps: 20,
            recordingStartMs: null,
            status: 'pending',
          },
          stream: 's2',
          info: null,
        },
      ],
      joint: false,
      record: null,
      links: [seedLink(ORIGIN, 'all', { ...report, apply: true })],
      idSpace: 'cala:r-src',
    });
    expect(doc.links[0]).toMatchObject({ role: 'library', run: 'r-src' });
    expect(doc.results[0].id_space).toBe('cala:r-src');
  });

  it("a step's apply or seed link becomes the seed params", () => {
    expect(stepLinkLayer(null)).toEqual({});
    expect(
      stepLinkLayer({ kind: 'apply', links: [{ role: 'library', run: 'r1', stream: 's1' }] }),
    ).toEqual({ seed: { from: { run: 'r1', stream: 's1' }, apply: true } });
    expect(stepLinkLayer({ kind: 'separate', links: [{ role: 'seed', run: 'r1' }] })).toEqual({
      seed: { from: { run: 'r1', stream: null } },
    });
    expect(stepLinkLayer({ kind: 'separate', links: [{ role: 'library', run: 'r1' }] })).toEqual(
      {},
    );
  });

  it('parses listed ids with ranges', () => {
    expect(parseIds('1, 4 7-9, x, 3-2')).toEqual([1, 2, 3, 4, 7, 8, 9]);
  });
});

describe('SlowRunner seeding', () => {
  function frames(
    start: number,
    seedMoving?: Float32Array,
  ): Extract<FastToSlow, { type: 'frames' }> {
    return {
      type: 'frames',
      session: 1,
      start,
      count: 2,
      version: 0,
      cells: 0,
      frames: Float32Array.of(1, 2, 3, 4),
      traces: new Float32Array(0),
      ...(seedMoving ? { seedMoving } : {}),
    };
  }

  function run(
    apply: boolean,
    seedSession = 1,
    frozenSet = false,
    seedMoving?: Float32Array,
    keep?: { version: number; mask: Uint8Array },
    toVisit?: OwnerToVisit[],
  ) {
    const toMain: SlowToMain[] = [];
    const free = vi.fn();
    const loop = stubSlowLoop({
      seedFrom: vi.fn(() => [0, 0, 1, 0, 0, 1, 0, 0.9, 0.1, 3, 2, 1, 3, 9]),
      step: vi.fn(() => undefined),
      finalize: vi.fn(() => fakeLib(2)),
    });
    const runner = new SlowRunner({
      create: () => loop,
      seedSource: () => ({ free }),
      toFast: { postMessage: () => {} },
      toMain: { postMessage: (m) => toMain.push(m) },
      now: () => 0,
      timer: () => () => {},
      ...(toVisit ? { visits: [{ postMessage: (m: OwnerToVisit) => toVisit.push(m) }] } : {}),
    });
    const wire = {
      ...(seedWire(result(), Uint32Array.of(3, 9), apply) as SeedWire),
      frozenSet,
    };
    runner.setSeed(seedSession, wire);
    runner.handle(INIT);
    // The fast loop sends a keep change ahead of the frames solved under it.
    if (keep) runner.handle({ type: 'keep', session: 1, ...keep });
    runner.handle(frames(50, seedMoving));
    runner.handle(frames(52));
    runner.handle({ type: 'end', session: 1 });
    return { loop, toMain, free };
  }

  it('places the seed with the first batch only, reports it and publishes', () => {
    const { loop, toMain, free } = run(false);
    expect(loop.seedFrom).toHaveBeenCalledTimes(1);
    const [, keep, moving] = (loop.seedFrom as ReturnType<typeof vi.fn>).mock.calls[0];
    expect([...keep]).toEqual([3, 9]);
    expect([...moving]).toEqual([1, 2, 3, 4]);
    expect(free).toHaveBeenCalled();
    const seeded = toMain.find((m) => m.type === 'seeded');
    expect(seeded && seeded.type === 'seeded' && seeded.report.kept).toBe(2);
    expect(loop.setEditScope).not.toHaveBeenCalled();
    expect(loop.step).toHaveBeenCalled();
    expect(loop.touch).not.toHaveBeenCalled();
    expect(toMain.some((m) => m.type === 'library')).toBe(true);
  });

  it('crops the seeded cells to the keep region in force, after placing the seed', () => {
    const keep = { version: 3, mask: Uint8Array.of(1, 0) };
    const { loop } = run(false, 1, false, undefined, keep);
    const seeded = (loop.seedFrom as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const sets = loop.setKeep as ReturnType<typeof vi.fn>;
    // The keep message reaches the loop before the seed is placed (nothing to crop yet), and the
    // placed cells are cropped to the same keep afterwards.
    expect(sets.mock.calls.map(([m, v]) => [Array.from(m as Uint8Array), v])).toEqual([
      [[1, 0], 3],
      [[1, 0], 3],
    ]);
    expect(sets.mock.invocationCallOrder[0]).toBeLessThan(seeded);
    expect(sets.mock.invocationCallOrder[1]).toBeGreaterThan(seeded);
  });

  it('gives the visit workers keep as often as the loop takes it, the last after the seed', () => {
    const keep = { version: 3, mask: Uint8Array.of(1, 0) };
    const toVisit: OwnerToVisit[] = [];
    const { loop } = run(false, 1, false, undefined, keep, toVisit);
    // Each setKeep takes the noise map again on both sides: a visit job names the loop's noise
    // map generation, so the visit workers must see every one.
    const keeps = toVisit.filter((m) => m.type === 'keep');
    expect(keeps).toHaveLength((loop.setKeep as ReturnType<typeof vi.fn>).mock.calls.length);
    expect(keeps.map((m) => (m.type === 'keep' ? Array.from(m.mask) : []))).toEqual([
      [1, 0],
      [1, 0],
    ]);
  });

  it('crops the seeded cells to the keep region its init carries', () => {
    const { loop } = run(false);
    const seeded = (loop.seedFrom as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const sets = loop.setKeep as ReturnType<typeof vi.fn>;
    expect(sets).toHaveBeenCalledTimes(1);
    expect(sets.mock.calls[0]).toEqual([INIT.fov, INIT.keepVersion ?? 0]);
    expect(sets.mock.invocationCallOrder[0]).toBeGreaterThan(seeded);
  });

  it('aligns by the frames before the background floor when the fast loop sends them', () => {
    const { loop } = run(false, 1, false, Float32Array.of(5, 6, 7, 8));
    const [, , moving] = (loop.seedFrom as ReturnType<typeof vi.fn>).mock.calls[0];
    expect([...moving]).toEqual([5, 6, 7, 8]);
  });

  it('an Apply run freezes the cell set, makes no visits and rebuilds its last library', () => {
    const { loop } = run(true);
    expect(loop.setEditScope).toHaveBeenCalledWith('refine');
    expect(loop.step).not.toHaveBeenCalled();
    expect(loop.touch).toHaveBeenCalledTimes(1);
  });

  it('a seeded run without Find new cells freezes its cell set but keeps its visits', () => {
    const { loop } = run(false, 1, true);
    expect(loop.setEditScope).toHaveBeenCalledWith('refine');
    expect(loop.setEditScope).not.toHaveBeenCalledWith('all');
    expect(loop.step).toHaveBeenCalled();
    expect(loop.touch).not.toHaveBeenCalled();
  });

  it("another session's seed is not placed", () => {
    const { loop, toMain } = run(false, 7);
    expect(loop.seedFrom).not.toHaveBeenCalled();
    expect(toMain.some((m) => m.type === 'seeded')).toBe(false);
  });
});

describe('the seed block round-trips', () => {
  const seedLayer = {
    seed: {
      from: { run: 'r1', stream: 's1', file: null },
      select: 'qc_pass',
      ids: [],
      apply: true,
    },
  };

  it('through a config file', () => {
    const text = configText(seedLayer as ParamsLayer, { '/seed/from': 'ui' });
    const back = readConfig(text, 'x.json');
    expect(isRefusal(back)).toBe(false);
    if (!isRefusal(back)) expect(back.layer).toMatchObject(seedLayer);
  });

  it('as a plan step layer (a schema error would drop the whole layer)', () => {
    const p = emptyProject('m', new Date(0));
    const layers = baseLayers(p, { params: seedLayer }, ['s1']);
    expect(layers.find((l) => l.tag === 'step')?.layer).toMatchObject(seedLayer);
    const apply = baseLayers(p, { kind: 'apply', links: [{ role: 'library', run: 'r9' }] }, []);
    expect(apply[0].layer).toEqual({ seed: { from: { run: 'r9', stream: null }, apply: true } });
  });

  it("the project file's identity list survives writing and reading", () => {
    const p = { ...emptyProject('m', new Date(0)), identity: ['identity/m-0001.json'] };
    const back = readText('project', fileText('project', p));
    expect(back.ok && back.value.identity).toEqual(['identity/m-0001.json']);
  });
});

describe('shiftLabel', () => {
  it('shows how the tissue moved: the negated transform', () => {
    expect(shiftLabel([0, -7, 11])).toBe('shift 7, -11 px');
  });

  it('shows a rotation as the negated angle, and a zero shift without a sign', () => {
    expect(shiftLabel([1.5, 0, 3])).toBe('shift 0, -3 px · -1.50°');
    expect(shiftLabel([0, 0, 0])).toBe('shift 0, 0 px');
  });
});
