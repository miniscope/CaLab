/** The example animal's session A prepared for a place run, and the run through the worker's calls. */
import { mergeLayer } from '@calab/core';
import { handle } from '../cabana-core.ts';
import type { CabanaClient } from '../cabana-client.ts';
import { prepareBehavior } from '../prepare-behavior.ts';
import { schemaDefaults } from '../../params/schema.ts';
import { resolveSessions } from '../resolve-inputs.ts';
import { readActivity, readBehavior } from '../session-data.ts';
import { behaviorParams, positionSeries } from '../prepare-behavior.ts';
import { exampleOpened } from './example-folder.ts';
import { SESSION_A } from '../examples/example-project.ts';
import type { CabanaParams } from '../../params/cabana-params.d.ts';
import type { PlaceResults } from '../place-results.ts';

/** The planted place cells are the first 8 of the example's 24. */
export const PLANTED_CELLS = 8;

export async function sessionInputs() {
  const p = await exampleOpened();
  const r = resolveSessions(p.project, p.index, {}).find((s) => s.session === SESSION_A)!;
  const activity = await readActivity(p.folder, r);
  const behavior = await readBehavior(p.folder, r);
  const defaults = p.project.defaults.cabana.params as Record<string, unknown>;
  const params = mergeLayer(
    schemaDefaults() as unknown as Record<string, unknown>,
    mergeLayer(defaults, {
      null: { n_shuffles: 199, min_shift_s: 10 },
      place: { stability_block_s: 10 },
    }),
  ) as unknown as CabanaParams;
  const series = positionSeries(behavior)!;
  const pre = handle({
    type: 'preprocess',
    id: 0,
    neuralT: activity.frameTimes,
    series,
    params: JSON.stringify(
      behaviorParams(params, behavior.doc, behavior.doc.position!.clock).preprocess,
    ),
  });
  return { p, r, activity, params, pre };
}

export async function run(
  i: Awaited<ReturnType<typeof sessionInputs>>,
  progress?: (d: number, t: number) => void,
): Promise<PlaceResults> {
  return handle(
    {
      type: 'place',
      id: 1,
      activity: Float64Array.from(i.activity.values),
      nCells: i.activity.cellIds.length,
      fsHz: i.activity.fs,
      xCm: i.pre.xCm,
      yCm: i.pre.yCm,
      moving: i.pre.moving,
      arena: i.pre.info.extent_cm,
      params: JSON.stringify(i.params),
    },
    (p) => progress?.(p.done, p.total),
  );
}

/** A client that answers in this thread (no worker), for tests that prepare behaviour. */
export const inProcessClient = (): Pick<CabanaClient, 'preprocess' | 'qc' | 'toNeural'> => ({
  preprocess: async (neuralT, series, params) =>
    handle({ type: 'preprocess', id: 0, neuralT, series, params: JSON.stringify(params) }),
  qc: async (series, params) =>
    handle({ type: 'qc', id: 0, series, params: JSON.stringify(params) }),
  toNeural: async (cameraT, params) =>
    handle({ type: 'toNeural', id: 0, cameraT, params: JSON.stringify(params) }),
});

/** Session A's behaviour prepared on its neural frames, through {@link inProcessClient}. */
export async function preparedSession(i: Awaited<ReturnType<typeof sessionInputs>>) {
  const behavior = await readBehavior((await exampleOpened()).folder, i.r);
  return prepareBehavior(
    inProcessClient() as CabanaClient,
    behavior,
    i.activity.frameTimes,
    i.params,
  );
}
