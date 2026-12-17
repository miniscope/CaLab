import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { handle, initCabanaWasm } from '../cabana-core.ts';
import { aurocNpz, comparisonRecords, readAurocNpz } from '../auroc-results.ts';
import { pethNpz, readPethNpz } from '../peth-results.ts';
import { eventsInput, statesInput, epochSets, markerSets } from '../behavior-sources.ts';
import { aurocHistogram, splitByState, summarizeComparison } from '../auroc-view-model.ts';
import { eventCounts, eventTrials, pethCellOrder } from '../peth-view-model.ts';
import {
  aurocWarnings,
  baselineGapWarning,
  baselineNearOnsetWarning,
  pethWarnings,
  shortSessionWarning,
  TRACE_AUROC_WARNING,
  TRACE_PETH_WARNING,
} from '../run-warnings.ts';
import { preparedSession, sessionInputs } from './place-session.ts';

/** PETH windows and event rules these tests were written for, kept fixed when the defaults change. */
const PETH_WINDOWS = {
  pre_s: 3,
  post_s: 3,
  baseline_start_s: -2,
  baseline_end_s: 0,
  response_end_s: 2,
  min_events: 5,
  min_epoch_s: 0,
};

const wasm = resolve(import.meta.dirname, '../../../../../crates/cabana/pkg/calab_cabana_bg.wasm');
beforeAll(async () => {
  await initCabanaWasm(readFileSync(wasm));
});

async function runs() {
  const i = await sessionInputs();
  const prepared = await preparedSession(i);
  const a = i.activity;
  const base = { activity: Float64Array.from(a.values), nCells: a.cellIds.length };
  const states = {
    source: 'epochs' as const,
    set: 'zone_annotations',
    values: ['center', 'periphery'],
  };
  const auroc = handle({
    type: 'auroc',
    id: 1,
    ...base,
    fsHz: a.fs,
    frameT: a.frameTimes.slice(),
    states: statesInput(states, prepared),
    stateNames: states.values,
    speed: prepared.pre!.speedCmS.slice(),
    params: JSON.stringify(i.params),
  });
  const peth = handle({
    type: 'peth',
    id: 2,
    ...base,
    neuralT: a.frameTimes.slice(),
    events: eventsInput(
      { source: 'epoch_onsets', set: 'zone_annotations', value: 'center' },
      {
        ...prepared,
      },
    ),
    params: JSON.stringify({ ...i.params, peth: { ...i.params.peth, ...PETH_WINDOWS } }),
  });
  return { i, prepared, auroc, peth };
}

describe('behavior sources', () => {
  it('offers the example epoch and marker sets and refuses a missing one', async () => {
    const { prepared } = await runs();
    expect(
      epochSets(prepared)[0]
        .values.map((v) => v.value)
        .sort(),
    ).toEqual(['center', 'periphery']);
    expect(markerSets(prepared)[0].values).toEqual([{ value: 'tone', count: 3 }]);
    expect(() =>
      statesInput({ source: 'epochs', set: 'nope', values: ['a', 'b'] }, prepared),
    ).toThrow(/no epoch set/);
    expect(() =>
      statesInput({ source: 'epochs', set: 'zone_annotations', values: ['center'] }, prepared),
    ).toThrow(/at least two/);
  });
});

describe('auROC results', () => {
  it('round-trips through the npz and the record', async () => {
    const { i, auroc } = await runs();
    const ids = i.activity.cellIds;
    const back = readAurocNpz(aurocNpz(auroc, ids).slice().buffer, {
      analysis_id: auroc.analysis,
      core_version: auroc.coreVersion,
      rng_version: auroc.rngVersion,
      frames_per_bin: auroc.framesPerBin,
      n_samples: auroc.nSamples,
      n_mixed_dropped: auroc.nMixedDropped,
      min_shift_samples: auroc.minShiftSamples,
      min_shift_s: auroc.minShiftS,
      min_shift_note: auroc.minShiftNote,
      comparisons: comparisonRecords(auroc),
      states: { values: auroc.stateNames },
    });
    expect(Array.from(back.cellIds)).toEqual(Array.from(ids));
    auroc.comparisons.forEach((c, j) => {
      expect(Array.from(back.results.comparisons[j].p)).toEqual(Array.from(c.p));
      expect(Array.from(back.results.comparisons[j].selective)).toEqual(Array.from(c.selective));
    });
    expect(Array.from(back.results.member)).toEqual(Array.from(auroc.member));
  });

  it('summarizes counts, the histogram and the activity split consistently', async () => {
    const { i, auroc } = await runs();
    const c = auroc.comparisons[0];
    const s = summarizeComparison(c);
    expect(s.higher + s.lower + s.neither).toBe(s.cells);
    const h = aurocHistogram(c, 20);
    expect(h.reduce((n, b) => n + b.higher + b.lower + b.neither, 0)).toBe(s.cells);
    const split = splitByState(auroc, i.activity.values.subarray(0, i.activity.frames));
    expect(split.map((x) => x.name)).toEqual(['center', 'periphery']);
    expect(split[0].n + split[1].n).toBeLessThanOrEqual(auroc.scored.reduce((n, v) => n + v, 0));
    expect(split[0].n).toBe(auroc.comparisons[0].nPos);
  });

  it('words the speed, short-session and trace warnings as the Python run does', async () => {
    const { auroc } = await runs();
    const w = aurocWarnings(auroc, 120, 600, 'cadecon');
    expect(w.at(-1)).toBe(shortSessionWarning(120, 600));
    expect(w).not.toContain(TRACE_AUROC_WARNING);
    expect(aurocWarnings(auroc, 900, 600, 'cadecon').some((x) => x.includes('shorter than'))).toBe(
      false,
    );
    expect(aurocWarnings(auroc, 900, 600, 'cala:traces')[0]).toBe(TRACE_AUROC_WARNING);
    expect(aurocWarnings(auroc, 900, 600, 'cabana:events')).not.toContain(TRACE_AUROC_WARNING);
  });
});

describe('PETH results', () => {
  it('round-trips through the npz and counts dropped events', async () => {
    const { i, peth } = await runs();
    const rec = {
      analysis_id: peth.analysis,
      core_version: peth.coreVersion,
      rng_version: peth.rngVersion,
      fs_hz: peth.fsHz,
      n_events_given: peth.nEventsGiven,
      n_outside: peth.nOutside,
      n_edge: peth.nEdge,
      n_overlap: peth.nOverlap,
      n_short: peth.nShort,
      enough_events: peth.enoughEvents,
      min_shift_frames: peth.minShiftFrames,
      min_shift_s: peth.minShiftS,
      min_shift_note: peth.minShiftNote,
      n_shuffles: peth.nShuffles,
      plan_hash: peth.planHash,
      period_s: null,
      baseline_gap_s: peth.baselineGapS,
    };
    const back = readPethNpz(pethNpz(peth, i.activity.cellIds).slice().buffer, rec);
    expect(Array.from(back.results.curve)).toEqual(Array.from(peth.curve));
    expect(Array.from(back.results.latencyS).map(String)).toEqual(
      Array.from(peth.latencyS).map(String),
    );
    const c = eventCounts(peth);
    expect(c.kept + c.outside + c.edge + c.overlap + c.short).toBeGreaterThanOrEqual(0);
    expect(c.kept).toBe(peth.eventFrames.length);
  });

  it('counts before the run the events the run keeps', async () => {
    const { i, prepared, peth } = await runs();
    const spec = { source: 'epoch_onsets' as const, set: 'zone_annotations', value: 'center' };
    const [plan] = handle({
      type: 'pethEvents',
      id: 3,
      neuralT: i.activity.frameTimes.slice(),
      events: [eventsInput(spec, prepared)],
      params: JSON.stringify({ ...i.params, peth: { ...i.params.peth, ...PETH_WINDOWS } }),
    });
    expect(Array.from(plan.kept)).toEqual(Array.from(peth.eventFrames));
    expect([plan.given, plan.short, plan.outside, plan.edge, plan.overlap]).toEqual([
      peth.nEventsGiven,
      peth.nShort,
      peth.nOutside,
      peth.nEdge,
      peth.nOverlap,
    ]);
    expect(plan.enoughEvents).toBe(peth.enoughEvents);
  });

  it('orders cells with untested ones last and builds one trial row per event', async () => {
    const { i, peth } = await runs();
    const order = pethCellOrder(peth, 'response');
    expect(new Set(order).size).toBe(peth.response.length);
    const t = eventTrials(peth, i.activity.values.subarray(0, i.activity.frames), 3);
    expect(t.length).toBe(peth.eventFrames.length * peth.nBins);
  });

  it('words the warnings', async () => {
    const { peth } = await runs();
    const base = { ...peth, baselineGapS: 1.5, periodS: Number.NaN };
    expect(pethWarnings(base, 900, 600, 'cadecon', -1)).toEqual([baselineGapWarning(1.5)]);
    expect(pethWarnings({ ...base, baselineGapS: 0 }, 900, 600, 'cala:traces', -0.5)).toEqual([
      TRACE_PETH_WARNING,
      baselineNearOnsetWarning(-0.5),
    ]);
  });
});
