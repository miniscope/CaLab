// @vitest-environment node
/**
 * A run's export, loaded back with Load config, starts the same run: the same resolved params
 * and fingerprint, and the Speed block the run started at, whatever the loading page's Speed
 * block held before.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { isRefusal, readConfigJson } from '../lib/config-file.ts';
import { resolveRunParams } from '../lib/params-handle.ts';
import type { PipelineOptions } from '../lib/pipeline-plan.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { calaRunFile } from '../lib/run-file.ts';
import { runParams, type RunParams } from '../lib/run-params.ts';
import { paramsStore } from './params-fixtures.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

/** A store after `prepare` and one Discover start, with the params that start resolves to. */
async function started(
  prepare: (s: PipelineStore) => void,
): Promise<{ store: PipelineStore; run: RunParams }> {
  const { store, startPipeline } = paramsStore();
  prepare(store);
  await store.start();
  const [options] = startPipeline.mock.calls[0] as unknown as [PipelineOptions];
  const run = runParams(
    resolveRunParams(options.paramsLayer ?? {}, { fps: 20, width: 600, height: 600 }),
  );
  return { store, run };
}

/** The run file an export of `store`'s run carries (`meta_json.run`), as written to disk. */
function exportedRunFile(store: PipelineStore, run: RunParams): unknown {
  const req = store.runRequest()!;
  const file = calaRunFile({
    id: 'r1',
    project: null,
    plan: null,
    status: 'finished',
    stopped: null,
    created: '2026-01-01T00:00:00Z',
    updated: '2026-01-01T00:00:00Z',
    version: 'test',
    sessions: [],
    joint: false,
    record: {
      params: {
        fingerprint: run.fingerprint,
        values: run.params,
        requested: req.requested,
        sources: req.sources,
        overridden: req.overridden,
        ignored: req.ignored,
      },
    },
  });
  return JSON.parse(JSON.stringify(file)) as unknown;
}

/** The loading page: a Speed block at Fixed 120 fps, with other values remembered for each mode. */
function otherSpeed(s: PipelineStore): void {
  s.setSpeedParam('curve', 'find-fast', 'setting');
  s.setSpeedParam('auto_budget', 0.5, 'setting');
  s.setPaceFps(120, 'setting');
}

const CASES: [string, (s: PipelineStore) => void][] = [
  ['Fixed 45 fps', (s) => s.setPaceFps(45, 'setting')],
  // The default Fixed target: the export does not name it, so the load must not keep 120.
  ['Fixed 30 fps', (s) => s.setPaceFps(30, 'setting')],
  [
    'Curve, step down',
    (s) => {
      s.setSpeedParam('curve', 'step-down', 'setting');
      s.setSpeedParam('mode', 'curve', 'setting');
    },
  ],
  [
    'Auto, +200 %',
    (s) => {
      s.setSpeedParam('auto_budget', 2, 'setting');
      s.setSpeedParam('mode', 'auto', 'setting');
    },
  ],
  ['Max', (s) => s.setPaceFps(0, 'setting')],
];

describe('export, then Load config', () => {
  it.each(CASES)('%s: the same params, fingerprint and Speed block', async (_, speed) => {
    const a = await started((s) => {
      speed(s);
      s.params.set('/compute/repeatable', true);
      s.params.set('/discover/accept_z', 4.5);
    });
    // What ran is the run's value.
    expect(a.run.params.compute.speed).toEqual(a.store.speedParams());
    const cfg = readConfigJson(exportedRunFile(a.store, a.run), 'cala-export.npz');
    if (isRefusal(cfg)) throw new Error(cfg.message);
    const b = await started((s) => {
      otherSpeed(s);
      s.params.load(cfg);
    });
    expect(b.run.params).toEqual(a.run.params);
    expect(b.run.fingerprint).toBe(a.run.fingerprint);
    expect(b.store.speedParams()).toEqual(a.store.speedParams());
    expect(b.store.paceTarget()).toBe(a.store.paceTarget());
    expect(b.store.speedCurve()?.preset ?? null).toBe(a.store.speedCurve()?.preset ?? null);
    expect(b.store.autoBudget()).toBe(a.store.autoBudget());
  });

  it('a paced run and a Max run have different fingerprints', async () => {
    const max = await started((s) => s.setPaceFps(0, 'setting'));
    const fixed = await started((s) => s.setPaceFps(45, 'setting'));
    expect(fixed.run.params.compute.speed.mode).toBe('fixed');
    expect(fixed.run.fingerprint).not.toBe(max.run.fingerprint);
  });
});
