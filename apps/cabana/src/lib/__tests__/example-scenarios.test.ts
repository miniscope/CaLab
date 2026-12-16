/**
 * The built-in examples: each opens from memory, its imported behavior is what the importer
 * writes from its files, and the app's own checks find what is planted in it.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { mergeLayer } from '@calab/core';
import { sha256Hex } from '@calab/io';
import { importBehavior, type MemoryDir, type OpenedProject } from '@calab/project';
import { handle, initCabanaWasm } from '../cabana-core.ts';
import type { CabanaClient } from '../cabana-client.ts';
import { prepareBehavior, type PreparedBehavior } from '../prepare-behavior.ts';
import { readActivity, readBehavior, type SessionActivity } from '../session-data.ts';
import { resolveSessions } from '../resolve-inputs.ts';
import { placeInputsBlock } from '../place-store.ts';
import { schemaDefaults } from '../../params/schema.ts';
import type { CabanaParams } from '../../params/cabana-params.d.ts';
import {
  BEHAV_CAM,
  BEHAVIOR_RUN_A,
  HEAVY_TRACKING,
  PLANTED,
  SESSION_A,
  type ExampleOptions,
} from '../examples/example-project.ts';
import {
  DRIFT_CLOCK,
  EXAMPLE_SCENARIOS,
  exampleScenario,
  type ExampleId,
} from '../examples/scenarios.ts';
import { exampleInMemory } from './example-folder.ts';

const wasm = resolve(import.meta.dirname, '../../../../../crates/cabana/pkg/calab_cabana_bg.wasm');

/** The worker's calls, in this thread. */
const client = {
  preprocess: async (neuralT, s, p) =>
    handle({ type: 'preprocess', id: 0, neuralT, series: s, params: JSON.stringify(p) }),
  qc: async (s, p) => handle({ type: 'qc', id: 0, series: s, params: JSON.stringify(p) }),
  toNeural: async (t, p) =>
    handle({ type: 'toNeural', id: 0, cameraT: t, params: JSON.stringify(p) }),
} as CabanaClient;

interface Opened {
  o: OpenedProject;
  activity: SessionActivity;
  behavior: Awaited<ReturnType<typeof readBehavior>>;
  params: CabanaParams;
  prepared: PreparedBehavior;
}

/** Session A of the example made with `options`, read and prepared with `params` (default: the project's). */
async function sessionA(options: ExampleOptions, params?: CabanaParams): Promise<Opened> {
  const o = await exampleInMemory(options);
  const r = resolveSessions(o.project, o.index, {}).find((s) => s.session === SESSION_A)!;
  const activity = await readActivity(o.folder, r);
  const behavior = await readBehavior(o.folder, r);
  const prm =
    params ??
    (mergeLayer(
      schemaDefaults() as unknown as Record<string, unknown>,
      o.project.defaults.cabana.params as Record<string, unknown>,
    ) as unknown as CabanaParams);
  const prepared = await prepareBehavior(client, behavior, activity.frameTimes, prm);
  return { o, activity, behavior, params: prm, prepared };
}

const cache = new Map<ExampleId, Promise<Opened>>();
const scenario = (id: ExampleId) => {
  if (!cache.has(id)) cache.set(id, sessionA(exampleScenario(id).options));
  return cache.get(id)!;
};

beforeAll(async () => {
  await initCabanaWasm(readFileSync(wasm));
});

describe('the built-in examples', () => {
  it.each(EXAMPLE_SCENARIOS.map((s) => s.id))(
    '%s: its imported behavior is what the importer writes from its files',
    async (id) => {
      const { o } = await scenario(id);
      const files = (o.folder.handle as MemoryDir).allFiles();
      const names = [
        'behavior_timestamps.csv',
        'position.csv',
        'zone_annotations.csv',
        'tones.csv',
      ];
      const inputs = await Promise.all(
        names
          .filter((n) => files.has(`${SESSION_A}/${n}`))
          .map(async (n) => {
            const bytes = files.get(`${SESSION_A}/${n}`)!;
            return {
              path: `${SESSION_A}/${n}`,
              text: new TextDecoder().decode(bytes),
              bytes: bytes.length,
              sha256: await sha256Hex(bytes),
            };
          }),
      );
      const { behavior } = await importBehavior(inputs, {
        session: SESSION_A,
        stream: `${SESSION_A}/${BEHAV_CAM}`,
        created: new Date('2026-12-01T12:30:00.000Z'),
        positionUnits: files.has(`${SESSION_A}/position.csv`) ? 'px' : undefined,
        eventClock: 'camera',
        exclusiveEpochs: ['zone_annotations'],
      });
      const base = `calab-project/runs/${BEHAVIOR_RUN_A}/${SESSION_A}`;
      const text = new TextDecoder().decode(files.get(`${base}/calab-behavior.json`));
      expect(JSON.parse(text)).toEqual(behavior.doc);
      expect(files.get(`${base}/calab-behavior.npz`)).toEqual(behavior.npz);
    },
  );

  it('tuned: the few planted tracking faults are found, every series is there', async () => {
    const { prepared } = await scenario('tuned');
    expect(prepared.qc?.events.filter((e) => e.kind === 'jump')).toHaveLength(PLANTED.jumps.length);
    expect(prepared.epochs.map((e) => e.name)).toEqual(['zone_annotations']);
    expect(prepared.markers.map((m) => m.name)).toEqual(['tones']);
  });

  it('tracking: Position QC flags the dropout, the lost frames and the jumps', async () => {
    const { prepared } = await scenario('tracking');
    const r = prepared.qc!.report;
    expect(r.lost_verdict).toBe('fail');
    expect(r.lost_stretch_verdict).toBe('warn');
    expect(r.jump_verdict).toBe('fail');
    expect(r.n_jumps).toBe(2 * HEAVY_TRACKING.jumps.length);
    const dropout = HEAVY_TRACKING.dropout[1] - HEAVY_TRACKING.dropout[0] + 1;
    expect(r.n_lost).toBe(HEAVY_TRACKING.scattered.length + dropout);
    // The tuned example's faults are fewer: not every check flags there.
    const tuned = (await scenario('tuned')).prepared.qc!.report;
    expect(tuned.n_lost).toBeLessThan(r.n_lost / 5);
  });

  it("drift: the project's clock setting puts the position back on the neural frames", async () => {
    const drift = await scenario('drift');
    expect(drift.params.preprocess.clock).toEqual(DRIFT_CLOCK);
    // The same walk on the neural clock's own stamps.
    const same = await sessionA({ ...exampleScenario('drift').options, cameraClock: null });
    const medianError = (p: PreparedBehavior) => {
      const a = p.pre!.xCm;
      const b = same.prepared.pre!.xCm;
      const d = Array.from(a, (v, i) => Math.abs(v - b[i]))
        .filter(Number.isFinite)
        .sort((x, y) => x - y);
      return d[Math.floor(d.length / 2)];
    };
    // Without the setting the camera times are read as neural times: positions are off by 0.35 s
    // and more.
    const unmapped = mergeLayer(drift.params as unknown as Record<string, unknown>, {
      preprocess: { clock: { offset_s: 0, scale: 1 } },
    }) as unknown as CabanaParams;
    const raw = await prepareBehavior(client, drift.behavior, drift.activity.frameTimes, unmapped);
    const mapped = medianError(drift.prepared);
    expect(mapped).toBeLessThan(0.01);
    expect(medianError(raw)).toBeGreaterThan(20 * mapped + 0.1);
  });

  it('late-marker: the PETH events table drops the tone past the end as outside', async () => {
    const outside = async (s: Opened) => {
      const tones = s.prepared.markers.find((m) => m.name === 'tones')!;
      const [count] = handle({
        type: 'pethEvents',
        id: 0,
        neuralT: s.activity.frameTimes,
        events: [{ kind: 'times', times: Float64Array.from(tones.events.map((e) => e.time_s)) }],
        params: JSON.stringify(s.params),
      }) as { given: number; outside: number }[];
      return count;
    };
    const late = await outside(await scenario('late-marker'));
    const clean = await outside(
      await sessionA({ ...exampleScenario('late-marker').options, extraTones: [] }),
    );
    expect(late.given).toBe(clean.given + 1);
    expect(late.outside).toBe(clean.outside + 1);
  });

  it('no-position: place cells say why they cannot run; states and events are there', async () => {
    const s = await scenario('no-position');
    expect(s.behavior.doc.position).toBeNull();
    expect(s.prepared.series).toBeNull();
    const load = {
      state: 'ready' as const,
      activity: s.activity,
      activityError: null,
      behavior: s.behavior,
      behaviorError: null,
    };
    expect(placeInputsBlock(load, s.prepared)).toBe('The behavior has no position.');
    expect(placeInputsBlock(load, (await scenario('tuned')).prepared)).toBeNull();
    expect(s.prepared.epochs[0].bouts.length).toBeGreaterThan(0);
    expect(s.prepared.markers[0].events.length).toBeGreaterThan(0);
  });
});
