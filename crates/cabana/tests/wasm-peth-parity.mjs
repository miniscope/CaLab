/**
 * WASM half of the PETH parity cases: every output of `tests/fixtures/peth.json`
 * (written by the native code, checked by `tests/peth_parity.rs`) must be
 * reproduced bit for bit by the wasm32 build in `pkg/`, from the simulation
 * through the event derivation to every statistic, band and p-value. Run
 * through `npm run test:wasm-parity` after `npm run build:wasm`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { initSync } from '../pkg/calab_cabana.js';
import * as cabana from '../pkg/calab_cabana.js';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
initSync({ module: readFileSync(here('../pkg/calab_cabana_bg.wasm')) });
const fixture = JSON.parse(readFileSync(here('./fixtures/peth.json'), 'utf8'));

const f64 = new Float64Array(1);
const u64Bits = new BigUint64Array(f64.buffer);
/** The IEEE bits of `x` as 16 hex digits. */
const bitsOf = (x) => {
  f64[0] = x;
  return u64Bits[0].toString(16).padStart(16, '0');
};
/** True when the hex bits are a NaN (any payload: engines may canonicalise). */
const isNanBits = (hex) => {
  const b = BigInt(`0x${hex}`);
  return ((b >> 52n) & 0x7ffn) === 0x7ffn && (b & 0xfffffffffffffn) !== 0n;
};

function assertBits(got, want, label) {
  assert.equal(got.length, want.length, label);
  Array.from(got).forEach((v, i) => {
    if (isNanBits(want[i])) assert.ok(Number.isNaN(v), `${label}[${i}]`);
    else assert.equal(bitsOf(v), want[i], `${label}[${i}]`);
  });
}

/** The case's event times, derived as `tests/common/peth.rs` derives them. */
function eventsOf(c, sim) {
  const ev = c.events;
  const minEpoch = ev.min_epoch_s ?? 0;
  if (ev.kind === 'markers') {
    return { times: cabana.cameraToNeural(sim.eventsS, JSON.stringify(c.params)), nShort: 0 };
  }
  if (ev.kind === 'epochs') {
    const starts = sim.eventsS;
    const stops = Float64Array.from(starts, (t, i) => t + (i % 2 === 0 ? ev.long_s : ev.short_s));
    const r = cabana.pethEpochEvents(starts, stops, ev.edge, minEpoch);
    const out = { times: r.times, nShort: r.nShort };
    r.free();
    return out;
  }
  if (ev.kind === 'periodic') {
    return {
      times: Float64Array.from({ length: ev.n_events }, (_, i) => ev.first_s + i * ev.period_s),
      nShort: 0,
    };
  }
  const t = sim.neuralT;
  const on = new Uint8Array(t.length);
  for (const [a, len] of c.out.label_runs) on.fill(1, a, a + len);
  const r = cabana.pethLabelEvents(on, t, ev.edge, minEpoch);
  const out = { times: r.times, nShort: r.nShort };
  r.free();
  return out;
}

for (const c of fixture.cases) {
  test(`peth: ${c.name}`, () => {
    const sim = cabana.simulateEventSession(
      BigInt(c.seed),
      c.fs_hz,
      c.duration_s,
      c.mean_iti_s,
      c.min_iti_s,
      new Uint32Array(c.group_sizes),
      new Float64Array(c.group_gains),
      c.latency_s,
      c.response_s,
      c.regime,
      c.activity,
    );
    const { times, nShort } = eventsOf(c, sim);
    assertBits(times, c.out.events_s, 'events_s');
    assert.equal(nShort, c.out.n_short);
    const r = cabana.peth(
      sim.activity,
      sim.nCells,
      sim.neuralT,
      times,
      JSON.stringify(c.params),
      c.analysis,
    );
    assert.equal(c.analysis, cabana.pethAnalysisId());
    // A progress callback is called and changes no number.
    const seen = [];
    const watched = cabana.peth(
      sim.activity,
      sim.nCells,
      sim.neuralT,
      times,
      JSON.stringify(c.params),
      c.analysis,
      (done, total) => {
        seen.push([done, total]);
      },
    );
    assert.ok(seen.length > 0);
    assertBits(watched.responseP, c.out.response_p, 'response_p watched');
    watched.free();
    assert.equal(r.planHash.toString(), c.out.plan_hash);
    assert.equal(r.nOutside, c.out.n_outside);
    assert.equal(r.nEdge, c.out.n_edge);
    assert.equal(r.nOverlap, c.out.n_overlap);
    assert.equal(r.enoughEvents, c.out.enough_events);
    assertBits([r.periodS], c.out.period_s, 'period_s');
    assertBits([r.baselineGapS], c.out.baseline_gap_s, 'baseline_gap_s');
    assert.deepEqual(Array.from(r.eventFrames), c.out.event_frames);
    assert.deepEqual(Array.from(r.responsive), c.out.responsive);
    assert.deepEqual(Array.from(r.latencySign), c.out.latency_sign);
    for (const [key, got] of [
      ['bin_times_s', r.binTimesS],
      ['response', r.response],
      ['response_t', r.responseT],
      ['response_p', r.responseP],
      ['response_p_adj', r.responsePAdj],
      ['response_null_mean', r.responseNullMean],
      ['response_null_sd', r.responseNullSd],
      ['modulation_index', r.modulationIndex],
      ['trial_diffs', r.trialDiffs],
      ['curve', r.curve],
      ['curve_sem', r.curveSem],
      ['null_mean', r.nullMean],
      ['band_lo', r.bandLo],
      ['band_hi', r.bandHi],
      ['sim_threshold', r.simThreshold],
      ['latency_s', r.latencyS],
    ]) {
      assertBits(got, c.out[key], key);
    }
    r.free();
    sim.free();
  });
}

test('a bad PETH input is an error, not a trap', () => {
  const t = Float64Array.from({ length: 100 }, (_, i) => i / 10);
  assert.throws(
    () => cabana.peth(new Float64Array(99), 1, t, new Float64Array([5]), '{}', 3),
    /peth: activity of length 99/,
  );
  assert.throws(
    () => cabana.pethEpochEvents(new Float64Array([2]), new Float64Array([1]), 0, 0),
    /does not end/,
  );
  assert.throws(() => cabana.pethLabelEvents(new Uint8Array(3), t, 2, 0), /unknown edge/);
});
