// @vitest-environment node
// Node's Blob and File read back their bytes (`arrayBuffer`, `slice`), which the zip reader needs.
import { describe, expect, it } from 'vitest';
import { openCadeconActivity, ZipArchive } from '@calab/io';
import {
  checkFile,
  emptyIndex,
  rebuildIndex,
  readRunFile,
  runIdFor,
  withCurrent,
  streamTarget,
  type PickedFile,
} from '@calab/project';
import { CADECON_DEFAULTS } from '../cadecon-params.ts';
import { kernelLimits } from '../kernel-limits.ts';
import {
  openProject,
  readStreamTraces,
  readJointTraces,
  jointGroups,
  jointRefusal,
  jointRows,
  streamRows,
  streamSource,
  isStale,
  type JointHeader,
  type ProjectTraces,
} from '../project-source.ts';
import {
  activityRows,
  alphaRatioMedians,
  cadeconRunFile,
  writeProjectRun,
  NOT_SOLVED_REASON,
  type ProjectRunInput,
  type SolvedCell,
} from '../project-run.ts';
import {
  animalFiles,
  calaRunFile,
  fixtureProject,
  fixtureTraces,
  CALA_RUN,
  CELL_IDS,
  FRAMES,
  FRAMES_B,
  REF,
  REF_B,
} from './project-fixture.ts';
import { MemDir } from '../../../../../packages/project/src/__tests__/mem-dir.ts';
import { bytesSource } from '../../../../../packages/io/src/__fixtures__/cala-export-fixture.ts';

const NOW = new Date('2026-11-30T12:00:00.000Z');

async function picked(o?: Parameters<typeof animalFiles>[0]): Promise<PickedFile[]> {
  const files = await animalFiles(o);
  return [...files].map(([path, bytes]) => ({
    relPath: `mouse1/${path}`,
    file: new File([bytes], path.split('/').pop()!),
  }));
}

const folder = async (o?: Parameters<typeof animalFiles>[0]) => ({
  rootName: 'mouse1',
  handle: null,
  entries: await picked(o),
});

function runInput(
  p: Awaited<ReturnType<typeof openProject>>,
  source: Awaited<ReturnType<typeof readStreamTraces>>,
): ProjectRunInput {
  const solved = new Map([
    [0, { sCounts: new Float32Array(FRAMES).fill(1), alpha: 2, baseline: 0.5, pve: 0.9 }],
    [2, { sCounts: new Float32Array(FRAMES), alpha: 3, baseline: 0.1, pve: 0.7 }],
  ]);
  const skip = Uint32Array.of(0, 5, 0, 0);
  const { traces: _t, ...rest } = streamSource(source, '2026-11-10T09:00:00.000Z');
  return {
    project: p.project,
    index: p.index,
    source: rest,
    rows: [activityRows(CELL_IDS.length, FRAMES, solved, skip)],
    check: null,
    limits: null,
    steps: null,
    subsets: { perSession: [4], frames: 150, cells: 2 },
    fs: 20,
    fsSource: 'export',
    params: CADECON_DEFAULTS,
    sources: {},
    kernel: {
      tau_rise: 0.05,
      tau_decay: 0.4,
      beta: 1,
      tau_rise_fast: 0,
      tau_decay_fast: 0,
      beta_fast: 0,
      residual: 0.01,
    },
    convergence: { num_iterations: 6, converged: true, converged_at_iteration: 5 },
    started: '2026-11-30T11:59:00.000Z',
    status: 'finished',
    stopped: null,
    appVersion: 'test',
  };
}

describe('CaDecon reads an animal project', () => {
  it('lists the streams with their cala results and reads the signed traces with their ids', async () => {
    const p = await openProject(await folder(), NOW);
    const rows = streamRows(p);
    expect(rows.map((r) => [r.ref, r.role, r.cala?.run ?? null])).toEqual([
      [REF, 'miniscope', CALA_RUN],
      ['2026_11_10/09_00_00/BehavCam_0', 'behavior-camera', null],
    ]);
    const s = await readStreamTraces(p, REF);
    expect(Array.from(s.ids)).toEqual(CELL_IDS);
    expect(s.array).toBe('traces_signed');
    expect(s.fps).toBe(20);
    expect(s.idSpace).toBe(`cala:${CALA_RUN}`);
    expect(s.traces.length).toBe(CELL_IDS.length * FRAMES);
    // Row 1 is cell id 17's signed trace: the fixture's trace minus 0.5.
    expect(s.traces[FRAMES + 10]).toBeCloseTo(fixtureTraces()[FRAMES + 10] - 0.5, 5);
  });

  it('reads plain traces when the export has no signed ones, and a 0 rate as unknown', async () => {
    const p = await openProject(await folder({ signed: false, fps: 0 }), NOW);
    const s = await readStreamTraces(p, REF);
    expect(s.array).toBe('traces');
    expect(s.fps).toBe(0);
  });

  it('loads only the cells that pass cala QC by default, and every cell on request', async () => {
    const p = await openProject(await folder({ qcPass: [1, 0, 1, -1] }), NOW);
    const all = fixtureTraces();
    const s = await readStreamTraces(p, REF);
    expect(Array.from(s.ids)).toEqual([3, 42]);
    expect(s.selection).toEqual({ pass_qc_only: true, qc_judged: true, in_export: 4, loaded: 2 });
    expect(s.traces.length).toBe(2 * FRAMES);
    // Row 1 of the subset is the export's third cell (signed: the trace minus 0.5).
    expect(s.traces[FRAMES + 7]).toBeCloseTo(all[2 * FRAMES + 7] - 0.5, 5);
    const every = await readStreamTraces(p, REF, false);
    expect(Array.from(every.ids)).toEqual(CELL_IDS);
    expect(every.selection).toEqual({
      pass_qc_only: false,
      qc_judged: true,
      in_export: 4,
      loaded: 4,
    });
  });

  it('loads every cell when cala judged none, and refuses when none passes', async () => {
    const unjudged = await openProject(await folder({ qcPass: [-1, -1, -1, -1] }), NOW);
    const s = await readStreamTraces(unjudged, REF);
    expect(s.ids.length).toBe(4);
    expect(s.selection).toMatchObject({ pass_qc_only: true, qc_judged: false, loaded: 4 });
    const none = await openProject(await folder({ qcPass: [0, 0, -1, 0] }), NOW);
    await expect(readStreamTraces(none, REF)).rejects.toThrow(/passes cala's QC/);
    expect((await readStreamTraces(none, REF, false)).ids.length).toBe(4);
  });

  it('refuses a folder without a project', async () => {
    const f = { rootName: 'empty', handle: null, entries: [] };
    await expect(openProject(f, NOW)).rejects.toThrow(/holds no calab-project/);
  });
});

describe('CaDecon writes its run into the project', () => {
  it('builds a valid run file linking the cala traces in their id space', async () => {
    const p = await openProject(await folder(), NOW);
    const run = cadeconRunFile('r_cadecon', runInput(p, await readStreamTraces(p, REF)), NOW);
    expect(checkFile('run', run)).toEqual([]);
    expect(run.links).toEqual([
      {
        role: 'traces',
        run: CALA_RUN,
        stream: REF,
        id_space: `cala:${CALA_RUN}`,
        artifact: 'cala-export',
        array: 'traces_signed',
        cells: CELL_IDS.length,
      },
    ]);
    expect(run.record.cells).toEqual(runInput(p, await readStreamTraces(p, REF)).source.selection);
    expect(run.record.kernel_limits).toBeNull();
    const limits = kernelLimits(0.05, 0.4, [], [{ session: 0 }], [20], 5);
    const withLimits = cadeconRunFile(
      'r_cadecon',
      { ...runInput(p, await readStreamTraces(p, REF)), limits },
      NOW,
    );
    expect(checkFile('run', withLimits)).toEqual([]);
    expect(withLimits.record.kernel_limits).toEqual(limits);
    expect(run.results[0]).toMatchObject({
      scope: 'stream',
      stream: REF,
      sessions: [],
      artifact: 'cadecon-activity',
      path: `${REF}/cadecon-activity.npz`,
      id_space: `cala:${CALA_RUN}`,
    });
  });

  it('delivers one zip of the run folder and the index; the activity keeps the cala ids', async () => {
    const p = await openProject(await folder(), NOW);
    const input = runInput(p, await readStreamTraces(p, REF));
    const zips: { name: string; blob: Blob }[] = [];
    const out = await writeProjectRun(
      { kind: 'zip', deliver: (name, blob) => zips.push({ name, blob }) },
      input,
      NOW,
    );
    expect(zips).toHaveLength(1);
    const zip = await ZipArchive.open(zips[0].blob);
    const runDir = `calab-project/runs/${out.run.run.id}`;
    expect(zip.has('calab-project/calab-index.json')).toBe(true);
    expect(zip.has('calab-project/calab-project.json')).toBe(false);
    const runText = new TextDecoder().decode(await zip.read(`${runDir}/calab-run.json`));
    expect(readRunFile(runText).ok).toBe(true);
    const npz = bytesSource(await zip.read(`${runDir}/${REF}/cadecon-activity.npz`));
    const a = await openCadeconActivity(npz);
    expect(Array.from(a.cellIds)).toEqual(CELL_IDS);
    expect(a.alpha[0]).toBe(2);
    expect(a.alpha[2]).toBe(3);
    expect(a.skippedReason).toEqual([null, 'non_finite_samples', null, NOT_SOLVED_REASON]);
    expect(Number.isNaN(a.activity[FRAMES])).toBe(true);
    expect(a.activity[0]).toBe(1);
    expect(a.samplingRateHz).toBe(20);
    expect(a.frameTimes[1]).toBeCloseTo(0.05, 9);
    expect((a.meta.source as Record<string, unknown>).array).toBe('traces_signed');
    expect((a.run as { run: { id: string } }).run.id).toBe(out.run.run.id);
    // The new index lists the run, and its result is CaDecon's current one for the stream.
    const row = streamRows({ project: p.project, index: out.index }).find((r) => r.ref === REF);
    expect(row?.cadecon?.run).toBe(out.run.run.id);
    expect(row?.stale).toBe(false);
  });
});

describe('a CaDecon run file that still says it is going', () => {
  it('reads as interrupted, so the index lists it as stopped', async () => {
    const files = await picked();
    const p0 = await openProject({ rootName: 'mouse1', handle: null, entries: files }, NOW);
    const input = {
      ...runInput(p0, await readStreamTraces(p0, REF)),
      rows: null,
      status: 'running' as const,
    };
    const run = cadeconRunFile('2026-11-30_12-00-00_cadecon', input, NOW);
    files.push({
      relPath: 'mouse1/calab-project/runs/2026-11-30_12-00-00_cadecon/calab-run.json',
      file: new File([JSON.stringify(run)], 'calab-run.json'),
    });
    const p = await openProject({ rootName: 'mouse1', handle: null, entries: files }, NOW);
    const entry = p.index.runs.find((r) => r.id === run.run.id);
    expect(entry?.status).toBe('stopped');
    expect(entry?.stopped).toMatch(/^Interrupted/);
    expect(streamRows(p)[0].cadecon).toBeNull();
  });
});

describe('a CaDecon result made from an older cala result', () => {
  it('is stale when a newer cala run replaces it, and not when current picks the old one', async () => {
    const p = await openProject(await folder(), NOW);
    const cadecon = cadeconRunFile('r_cadecon', runInput(p, await readStreamTraces(p, REF)), NOW);
    const r1 = calaRunFile(CALA_RUN, REF, '2026-11-28T10:00:00.000Z', 4);
    const r2 = calaRunFile('2026-12-01_09-00-00_cala', REF, '2026-12-01T09:00:00.000Z', 5);
    const runs = [r1, cadecon, r2].map((run) => ({ run, folder: `runs/${run.run.id}` }));
    const index = rebuildIndex(runs, emptyIndex(NOW).streams, NOW);
    const project = fixtureProject();
    expect(isStale({ index, project }, 'r_cadecon', REF)).toBe(true);
    expect(streamRows({ index, project })[0].stale).toBe(true);
    const picked = {
      ...project,
      current: withCurrent(project.current, 'cala', streamTarget(REF), CALA_RUN),
    };
    expect(isStale({ index, project: picked }, 'r_cadecon', REF)).toBe(false);
    // Without the newer run it is not stale either.
    const before = rebuildIndex(runs.slice(0, 2), [], NOW);
    expect(isStale({ index: before, project }, 'r_cadecon', REF)).toBe(false);
  });
});

describe('a project opened through its folder handle', () => {
  /** The fixture animal folder in memory (the export's bytes are not read here). */
  async function animalDir(): Promise<MemDir> {
    const root = new MemDir('mouse1');
    for (const [path, bytes] of await animalFiles())
      if (path.endsWith('.json')) await root.put(path, new TextDecoder().decode(bytes));
    return root;
  }

  it('lists the streams', async () => {
    const p = await openProject(
      { rootName: 'mouse1', handle: await animalDir(), entries: [] },
      NOW,
    );
    expect(streamRows(p).map((r) => [r.ref, r.cala?.run ?? null])).toEqual([
      [REF, CALA_RUN],
      ['2026_11_10/09_00_00/BehavCam_0', null],
    ]);
  });

  it('writes the run folder and the index in place, never the project file', async () => {
    const root = await animalDir();
    const p = await openProject(await folder(), NOW);
    const input = runInput(p, await readStreamTraces(p, REF));
    const dir = await root.getDirectoryHandle('calab-project');
    const wanted = runIdFor(NOW, 'cadecon', new Set(p.index.runs.map((r) => r.id)));
    await dir.put(`runs/${wanted}/keep.txt`, 'taken');
    const projectText = dir.files.get('calab-project.json');
    const out = await writeProjectRun({ kind: 'folder', dir, label: 'mouse1' }, input, NOW);
    expect(out.run.run.id).toBe(`${wanted}_2`);
    expect(out.folder).toBe(`runs/${wanted}_2`);
    const runDir = dir.dirs.get('runs')!.dirs.get(`${wanted}_2`)!;
    expect(readRunFile(runDir.files.get('calab-run.json')!).ok).toBe(true);
    const streamDir = REF.split('/').reduce((d, p) => d.dirs.get(p)!, runDir);
    expect(streamDir.files.has('cadecon-activity.npz')).toBe(true);
    expect(dir.writes).toEqual(['calab-index.json']);
    expect(dir.files.get('calab-project.json')).toBe(projectText);
  });
});

describe('activityRows', () => {
  it('keeps only results that span every frame', () => {
    const solved = new Map([
      [0, { sCounts: new Float32Array(4).fill(2), alpha: 1, baseline: 0, pve: 0.5 }],
      [1, { sCounts: new Float32Array(2).fill(2), alpha: 1, baseline: 0, pve: 0.5 }],
    ]);
    const r = activityRows(2, 4, solved, null);
    expect(r.skippedReason).toEqual([null, NOT_SOLVED_REASON]);
    expect(Array.from(r.activity.subarray(0, 4))).toEqual([2, 2, 2, 2]);
    expect(r.activity.subarray(4).every(Number.isNaN)).toBe(true);
  });
});

describe('a Joint load: the sessions of one cala Joint run together', () => {
  const joint = { qcPass: [1, 0, 1, 0], joint: { qcPass: [0, 0, 1, 1] } };

  it('is offered as one group of the run, in recording order', async () => {
    const p = await openProject(await folder({ joint: {} }), NOW);
    const groups = jointGroups(p);
    expect(groups).toHaveLength(1);
    expect(groups[0].calaRun).toBe(CALA_RUN);
    expect(groups[0].rows.map((r) => r.ref)).toEqual([REF, REF_B]);
    // A one-session project has no Joint group.
    expect(jointGroups(await openProject(await folder(), NOW))).toEqual([]);
  });

  it('loads the union of the QC-passing cells by both sessions, with a QC mask per session', async () => {
    const p = await openProject(await folder(joint), NOW);
    const t = await readJointTraces(p, [REF, REF_B], true, 300);
    // Cells 0 and 2 pass in session A, 2 and 3 in B: the union is 0, 2, 3.
    expect(Array.from(t.ids)).toEqual([CELL_IDS[0], CELL_IDS[2], CELL_IDS[3]]);
    expect(t.mode).toBe('joint');
    expect(t.frames).toBe(FRAMES + FRAMES_B);
    expect(t.sessions.map((x) => x.ref)).toEqual([REF, REF_B]);
    expect(Array.from(t.sessions[0].qcPass!)).toEqual([1, 1, 0]);
    expect(Array.from(t.sessions[1].qcPass!)).toEqual([0, 1, 1]);
    expect(t.sessions.map((x) => x.selection.loaded)).toEqual([2, 2]);
    expect(t.sessions[1].startTime).toBe('2026-11-10T09:20:00.000Z');
    // Row 1 is cell 2: session A's signed trace, then session B's.
    const a = fixtureTraces();
    const b = fixtureTraces(FRAMES_B, 13);
    const row = t.traces.subarray(t.frames, 2 * t.frames);
    expect(row[0]).toBeCloseTo(a[2 * FRAMES] - 0.5, 6);
    expect(row[FRAMES]).toBeCloseTo(b[2 * FRAMES_B] - 0.5, 6);
    // Every cell, and no mask, when QC is ignored.
    const all = await readJointTraces(p, [REF, REF_B], false, 300);
    expect(all.ids.length).toBe(CELL_IDS.length);
    expect(all.sessions.every((x) => x.qcPass === null)).toBe(true);
  });

  it('is refused when the exports hold other cells or frame rates too far apart', async () => {
    const other = await openProject(await folder({ joint: { ids: [3, 17, 42, 59] } }), NOW);
    await expect(readJointTraces(other, [REF, REF_B], true, 300)).rejects.toThrow(/other cell ids/);
    const fast = await openProject(await folder({ fps: 20, joint: { fps: 20.5 } }), NOW);
    await expect(readJointTraces(fast, [REF, REF_B], true, 300)).rejects.toThrow(
      /differ by more than 1 %/,
    );
  });

  it('jointRefusal checks ids, the trace array, rates, caps and the size limit', () => {
    const h = (o: Partial<JointHeader> = {}): JointHeader => ({
      ref: 'a',
      fps: 30,
      frames: 1000,
      ids: Uint32Array.of(1, 2),
      array: 'traces_signed',
      ...o,
    });
    expect(jointRefusal([h(), h({ ref: 'b', fps: 30.2 })], 2, 300)).toBeNull();
    expect(jointRefusal([h(), h({ ref: 'b', ids: Uint32Array.of(2, 1) })], 2, 300)).toMatch(
      /other cell ids/,
    );
    expect(jointRefusal([h(), h({ ref: 'b', array: 'traces' })], 2, 300)).toMatch(/has traces/);
    expect(jointRefusal([h(), h({ ref: 'b', fps: 0 })], 2, 300)).toMatch(/does not know/);
    expect(jointRefusal([h(), h({ ref: 'b', fps: 31 })], 2, 300)).toMatch(/more than 1 %/);
    // 15 and 15.1 Hz agree within 1 % but give caps 20 and 19 at 293 spikes/s.
    expect(jointRefusal([h({ fps: 15 }), h({ ref: 'b', fps: 15.1 })], 2, 293)).toMatch(/caps/);
    expect(jointRefusal([h({ fps: 15 }), h({ ref: 'b', fps: 15.1 })], 2, 10)).toBeNull();
    expect(jointRefusal([h(), h({ ref: 'b' })], 2, 300, 2 * 2000 * 4 - 1)).toMatch(/GiB/);
  });

  it('jointRows takes cells passing in any session; a session whose QC judged none counts all', () => {
    const r = jointRows([Int8Array.of(1, 0, 0), Int8Array.of(-1, -1, -1)], true);
    expect(r.rows).toEqual([0, 1, 2]);
    expect(Array.from(r.perSession[0]!)).toEqual([1, 0, 0]);
    expect(r.perSession[1]).toBeNull();
    expect(r.judged).toEqual([true, false]);
  });

  it('writes one activity file per session under one run, with per-session fits and one spike size', async () => {
    const p = await openProject(await folder(joint), NOW);
    const { traces: _t, ...source }: ProjectTraces = await readJointTraces(
      p,
      [REF, REF_B],
      true,
      300,
    );
    const total = FRAMES + FRAMES_B;
    const counts = new Float32Array(total);
    counts[3] = 1;
    counts[FRAMES + 4] = 2;
    const solved = new Map<number, SolvedCell>([
      [
        0,
        {
          sCounts: counts,
          alpha: 2,
          baseline: 0,
          pve: 0.5,
          sessions: [
            { alpha: 2, baseline: 0.1, pve: 0.5 },
            { alpha: 4, baseline: 0.2, pve: 0.6 },
          ],
          spikeSize: 1.5,
          spikeSizeBusiestAlone: 1.75,
          sizeSession: 1,
        },
      ],
      [
        1,
        {
          sCounts: new Float32Array(total),
          alpha: 3,
          baseline: 0,
          pve: 0.4,
          sessions: [null, { alpha: 3, baseline: 0, pve: 0.4 }],
          spikeSize: 2,
          spikeSizeBusiestAlone: 2,
          sizeSession: 1,
        },
      ],
    ]);
    const rows = [
      activityRows(3, FRAMES, solved, Uint32Array.of(0, 2, 0), { index: 0, start: 0, total }),
      activityRows(3, FRAMES_B, solved, null, { index: 1, start: FRAMES, total }),
    ];
    const input: ProjectRunInput = {
      ...runInput(p, await readStreamTraces(p, REF)),
      source,
      rows,
      fs: 20,
      subsets: { perSession: [8, 7], frames: 120, cells: 1 },
    };
    const zips: { name: string; blob: Blob }[] = [];
    const out = await writeProjectRun(
      { kind: 'zip', deliver: (name, blob) => zips.push({ name, blob }) },
      input,
      NOW,
    );
    expect(checkFile('run', out.run)).toEqual([]);
    expect(out.run.links.map((l) => l.stream)).toEqual([REF, REF_B]);
    expect(out.run.results.map((r) => r.path)).toEqual([
      `${REF}/cadecon-activity.npz`,
      `${REF_B}/cadecon-activity.npz`,
    ]);
    const rec = out.run.record as Record<string, unknown>;
    expect(rec.mode).toBe('joint');
    const sessions = rec.sessions as Record<string, unknown>[];
    expect(sessions.map((x) => [x.stream, x.start_frame, x.frames, x.subsets])).toEqual([
      [REF, 0, FRAMES, 8],
      [REF_B, FRAMES, FRAMES_B, 7],
    ]);
    const resolved = out.run.config.resolved as { subsets: { num_subsets: number } };
    expect(resolved.subsets.num_subsets).toBe(15);
    expect(rec.skipped_cells).toBe(3);
    const zip = await ZipArchive.open(zips[0].blob);
    const runDir = `calab-project/runs/${out.run.run.id}`;
    const open = async (ref: string) =>
      openCadeconActivity(bytesSource(await zip.read(`${runDir}/${ref}/cadecon-activity.npz`)));
    const a = await open(REF);
    const b = await open(REF_B);
    expect([a.frames, b.frames]).toEqual([FRAMES, FRAMES_B]);
    expect(Array.from(a.cellIds)).toEqual([CELL_IDS[0], CELL_IDS[2], CELL_IDS[3]]);
    expect([a.activity[3], b.activity[4]]).toEqual([1, 2]);
    expect([a.alpha[0], b.alpha[0]]).toEqual([2, 4]);
    expect(Array.from(a.spikeSize!.subarray(0, 2))).toEqual([1.5, 2]);
    expect(Array.from(b.spikeSize!.subarray(0, 2))).toEqual([1.5, 2]);
    expect(a.skippedReason).toEqual([null, 'non_finite_samples', NOT_SOLVED_REASON]);
    expect(b.skippedReason).toEqual([null, null, NOT_SOLVED_REASON]);
    expect(a.meta.size_session).toEqual([REF_B, REF_B, null]);
    expect(a.meta.spike_size_busiest_alone).toEqual([1.75, 2, null]);
    expect((a.meta.session as Record<string, unknown>).stream).toBe(REF);
  });

  it("alphaRatioMedians reads each session against each cell's own median alpha", () => {
    const rows = [activityRows(2, 1, new Map(), null), activityRows(2, 1, new Map(), null)];
    rows[0].alpha.set([1, 2]);
    rows[1].alpha.set([2, NaN]);
    // Cell 0: median 1.5, ratios 2/3 and 4/3; cell 1: only session 0, ratio 1.
    const r = alphaRatioMedians(rows);
    expect(r[0]).toBeCloseTo((2 / 3 + 1) / 2, 9);
    expect(r[1]).toBeCloseTo(4 / 3, 9);
  });
});
