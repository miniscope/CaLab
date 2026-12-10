// @vitest-environment node
/**
 * A run's export, loaded back with Load config, starts the same run: the same resolved params
 * and fingerprint, and the playback speed the run started at, whatever the loading page held.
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

const PLAYBACK = '/compute/playback';

const CASES: [string, string][] = [
  ['Off (full speed)', 'off'],
  ['1x', '1x'],
  ['2x', '2x'],
  ['4x', '4x'],
];

describe('export, then Load config', () => {
  it.each(CASES)('%s: the same params, fingerprint and playback speed', async (_, playback) => {
    const a = await started((s) => {
      s.params.set(PLAYBACK, playback);
      s.params.set('/discover/accept_z', 4.5);
    });
    expect(a.run.params.compute.playback).toBe(playback);
    const cfg = readConfigJson(exportedRunFile(a.store, a.run), 'cala-export.npz');
    if (isRefusal(cfg)) throw new Error(cfg.message);
    const b = await started((s) => {
      s.params.set(PLAYBACK, playback === '4x' ? '1x' : '4x');
      s.params.load(cfg);
    });
    expect(b.run.params).toEqual(a.run.params);
    expect(b.run.fingerprint).toBe(a.run.fingerprint);
  });

  it('a paced run and a full-speed run have the same fingerprint', async () => {
    const max = await started(() => {});
    const paced = await started((s) => s.params.set(PLAYBACK, '2x'));
    expect(paced.run.params.compute.playback).toBe('2x');
    expect(paced.run.fingerprint).toBe(max.run.fingerprint);
  });
});

describe('a params version 10 config', () => {
  const v10 = (params: Record<string, unknown>, version = 10) => ({
    format: 'calab-config',
    app: 'cala',
    params_version: version,
    params,
  });

  it('loads without its Speed block and Repeatable switch', async () => {
    const cfg = readConfigJson(
      v10({
        compute: { repeatable: true, speed: { mode: 'curve', curve: 'step-down', fps: 45 } },
        discover: { accept_z: 4.5 },
      }),
      'old.json',
    );
    if (isRefusal(cfg)) throw new Error(cfg.message);
    expect(cfg.layer).toEqual({ discover: { accept_z: 4.5 } });
    expect(cfg.unknown).toEqual([]);
    expect(cfg.ignored).toEqual({});
    const run = await started((s) => s.params.load(cfg));
    expect(run.run.params.discover.accept_z).toBe(4.5);
    expect(run.run.params.compute.playback).toBe('off');
  });

  it('loads a version 10 run file without its Speed block', async () => {
    const a = await started((s) => s.params.set('/discover/accept_z', 4.5));
    const file = exportedRunFile(a.store, a.run) as {
      config: { params_version: number; requested: Record<string, unknown> };
    };
    file.config.params_version = 10;
    file.config.requested.compute = { repeatable: true, speed: { mode: 'auto', auto_budget: 1 } };
    const cfg = readConfigJson(file, 'cala-export.npz');
    if (isRefusal(cfg)) throw new Error(cfg.message);
    expect(cfg.kind).toBe('run');
    expect(cfg.unknown).toEqual([]);
    const b = await started((s) => s.params.load(cfg));
    expect(b.run.fingerprint).toBe(a.run.fingerprint);
  });

  it('loads at version 10 and 11 with lookback.enabled false as look-back Off (rate 0)', async () => {
    for (const version of [10, 11]) {
      const cfg = readConfigJson(
        v10({ lookback: { enabled: false, rate: 0.5 } }, version),
        'old.json',
      );
      if (isRefusal(cfg)) throw new Error(cfg.message);
      expect(cfg.layer).toEqual({ lookback: { rate: 0 } });
      expect(cfg.unknown).toEqual([]);
      const run = await started((s) => s.params.load(cfg));
      expect(run.run.params.lookback.rate).toBe(0);
    }
  });

  it('loads at version 10 and 11 with lookback.enabled true keeping its rate', async () => {
    for (const version of [10, 11]) {
      const cfg = readConfigJson(
        v10({ lookback: { enabled: true, rate: 0.5 } }, version),
        'old.json',
      );
      if (isRefusal(cfg)) throw new Error(cfg.message);
      expect(cfg.layer).toEqual({ lookback: { rate: 0.5 } });
      const run = await started((s) => s.params.load(cfg));
      expect(run.run.params.lookback.rate).toBe(0.5);
    }
  });

  it('is refused at any other old version', () => {
    const cfg = readConfigJson({ ...v10({}), params_version: 9 }, 'x.json');
    expect(isRefusal(cfg)).toBe(true);
  });
});
