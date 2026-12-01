import { describe, expect, it } from 'vitest';
import { appSpec, fileText, planSummary, readText, seedMatch } from '@calab/project';
import { configText } from '../lib/config-file.ts';
import {
  addCalaSteps,
  CALA_APP,
  CALA_EXPORT_FILE,
  CALA_SPEC,
  isCalaStepKind,
} from '../lib/cala-app.ts';

/** cala as the shared project layer sees it: its registration and its plan steps. */
const A = 'd1/scope';
const B = 'd2/scope';
const C = 'd3/scope';
const order = [A, B, C];
const empty = { id: null, steps: [] };

describe('cala registration', () => {
  it('declares its step kinds and its one artifact', () => {
    expect(appSpec(CALA_APP)).toBe(CALA_SPEC);
    expect(CALA_SPEC.stepKinds).toEqual(['separate', 'joint', 'apply']);
    expect(CALA_SPEC.artifacts).toEqual([
      { name: 'cala-export', file: CALA_EXPORT_FILE, scope: 'stream' },
    ]);
    expect(isCalaStepKind('joint')).toBe(true);
    expect(isCalaStepKind('session')).toBe(false);
    expect(isCalaStepKind(null)).toBe(false);
  });
});

describe('cala plan steps', () => {
  it('makes one step per stream for Separate, one for Joint', () => {
    let plan = addCalaSteps(empty, 'joint', [B, A], order);
    plan = addCalaSteps(plan, 'separate', [C, 'x'], order);
    expect(plan.steps.map((s) => [s.id, s.kind, s.streams])).toEqual([
      ['a', 'joint', [A, B]],
      ['b', 'separate', [C]],
      ['c', 'separate', ['x']],
    ]);
    expect(planSummary(plan.steps)).toBe('3 steps, 4 sessions');
    // A one-stream Joint step is Separate; a stream moves to its new step.
    plan = addCalaSteps(plan, 'joint', [B], order);
    expect(plan.steps.map((s) => [s.id, s.kind, s.streams])).toEqual([
      ['a', 'separate', [A]],
      ['b', 'separate', [C]],
      ['c', 'separate', ['x']],
      ['d', 'separate', [B]],
    ]);
    expect(addCalaSteps(plan, 'joint', [], order)).toBe(plan);
  });

  it("leaves another app's pending step alone", () => {
    const other = {
      id: null,
      steps: [
        {
          id: 'a',
          app: 'cabana',
          kind: 'session',
          streams: [A],
          status: 'pending' as const,
          runs: [],
        },
      ],
    };
    const plan = addCalaSteps(other, 'separate', [A], order);
    expect(plan.steps.map((s) => [s.app, s.streams])).toEqual([
      ['cabana', [A]],
      ['cala', [A]],
    ]);
  });
});

describe("cala's own files are v2 files", () => {
  it('a saved config and a lineage match read back through their schemas', () => {
    const config = readText(
      'config',
      configText(
        { scales: { cell_body_diameter_um: 12 } },
        { '/scales/cell_body_diameter_um': 'ui' },
      ),
    );
    expect(config.ok && config.value).toMatchObject({ version: 2, app: 'cala' });
    const match = seedMatch('m-0001', 'r2', 'cala:r1', 'cala:r2', [1, 2], [2, 5]);
    expect(readText('cell-match', fileText('cell-match', match))).toEqual({
      ok: true,
      value: match,
    });
  });
});
