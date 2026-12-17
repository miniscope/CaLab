/**
 * WASM half of the auROC parity cases: every output of
 * `tests/fixtures/auroc.json` (written by the native code, checked by
 * `tests/auroc_parity.rs`) must be reproduced bit for bit by the wasm32 build
 * in `pkg/`. Run through `npm run test:wasm-parity` after `npm run build:wasm`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { initSync } from '../pkg/calab_cabana.js';
import * as cabana from '../pkg/calab_cabana.js';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
initSync({ module: readFileSync(here('../pkg/calab_cabana_bg.wasm')) });
const fixture = JSON.parse(readFileSync(here('./fixtures/auroc.json'), 'utf8'));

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
  got.forEach((v, i) => {
    if (isNanBits(want[i])) assert.ok(Number.isNaN(v), `${label}[${i}]`);
    else assert.equal(bitsOf(v), want[i], `${label}[${i}]`);
  });
}

/** FNV-1a (64 bit) over bytes, as a decimal string. */
function bytesHash(bytes) {
  let h = 0xcbf29ce484222325n;
  for (const b of bytes) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString();
}
const f64Hash = (v) => bytesHash(new Uint8Array(Float64Array.from(v).buffer));

/** The states a case asks for (see `tests/common/auroc.rs`). */
function statesOf(c, sim) {
  const st = c.states;
  const n = sim.state.length;
  const frameT = Float64Array.from({ length: n }, (_, i) => i / c.fs_hz);
  const params = JSON.stringify(c.params);
  switch (st.kind) {
    case 'sim':
      return sim.states;
    case 'bouts':
      return cabana.statesFromBouts(
        frameT,
        st.n_states,
        Uint32Array.from(st.state),
        Float64Array.from(st.start_s),
        Float64Array.from(st.stop_s),
        st.camera,
        params,
      );
    case 'labels':
      return cabana.statesFromLabels(
        frameT,
        st.n_states,
        Float64Array.from(st.sample_t),
        Int32Array.from(st.labels),
        st.camera,
        params,
      );
    default:
      throw new Error(`unknown states kind ${st.kind}`);
  }
}

for (const c of fixture.cases) {
  test(`auROC: ${c.name}`, () => {
    const sim = cabana.simulateStateSession(
      BigInt(c.seed),
      c.fs_hz,
      c.duration_s,
      Float64Array.from(c.speed_means),
      Uint32Array.from(c.groups.map((g) => g[0])),
      Float64Array.from(c.groups.map((g) => g[1])),
      Float64Array.from(c.groups.map((g) => g[2])),
      c.regime,
      c.activity,
    );
    const out = c.out;
    assert.deepEqual([f64Hash(sim.activity), f64Hash(sim.speedCmS)], out.sim_hash);
    const states = statesOf(c, sim);
    assert.deepEqual([bytesHash(states.member()), bytesHash(states.scored())], out.states_hash);
    const r = cabana.aurocCells(
      sim.activity,
      sim.nCells,
      sim.fsHz,
      states,
      c.state_names,
      sim.speedCmS,
      JSON.stringify(c.params),
      c.analysis,
    );
    assert.equal(c.analysis, cabana.aurocAnalysisId());
    // A progress callback is called and changes no number.
    const seen = [];
    const watched = cabana.aurocCells(
      sim.activity,
      sim.nCells,
      sim.fsHz,
      states,
      c.state_names,
      sim.speedCmS,
      JSON.stringify(c.params),
      c.analysis,
      (done, total) => {
        seen.push([done, total]);
      },
    );
    assert.ok(seen.length > 0);
    assert.deepEqual(seen[seen.length - 1][0], seen[seen.length - 1][1]);
    out.comparisons.forEach((want, j) =>
      assertBits(watched.p(j), want.p, `${want.name} p watched`),
    );
    watched.free();
    assert.equal(r.framesPerBin, out.frames_per_bin);
    assert.equal(r.nSamples, out.n_samples);
    assert.equal(r.nMixedDropped, out.n_mixed_dropped);
    assert.equal(r.minShiftSamples, out.min_shift_samples);
    assert.equal(r.nComparisons, out.comparisons.length);
    out.comparisons.forEach((want, j) => {
      assert.equal(r.name(j), want.name);
      assertBits(r.auroc(j), want.auroc, `${want.name} auroc`);
      assertBits(r.p(j), want.p, `${want.name} p`);
      assertBits(r.pAdj(j), want.p_adj, `${want.name} p_adj`);
      assert.deepEqual(Array.from(r.selective(j)), want.selective);
      assertBits(r.tiedPairs(j), want.tied_pairs, `${want.name} tied_pairs`);
      assertBits(r.nullMean(j), want.null_mean, `${want.name} null_mean`);
      assertBits(r.nullSd(j), want.null_sd, `${want.name} null_sd`);
      assertBits(r.correctedMagnitude(j), want.corrected_magnitude, `${want.name} magnitude`);
      assert.equal(r.planHash(j).toString(), want.plan_hash);
      assert.equal(r.infoJson(j), want.info);
    });
    r.free();
    sim.free();
  });
}

test('auROC refusals are errors, not traps', () => {
  const t = Float64Array.from([0, 0.1, 0.2, 0.3]);
  assert.throws(
    () =>
      cabana.statesFromBouts(
        t,
        1,
        Uint32Array.from([0]),
        Float64Array.from([1]),
        Float64Array.from([0]),
        false,
        '{}',
      ),
    /stop/,
  );
  assert.throws(
    () => cabana.statesFromLabels(t, 2, t, Int32Array.from([0, 5, 1, 1]), false, '{}'),
    /label 5/,
  );
  const states = cabana.statesFromLabels(t, 2, t, Int32Array.from([0, 1, 0, 1]), false, '{}');
  const act = Float64Array.from([1, 2, 3, 4]);
  assert.throws(
    () =>
      cabana.aurocCells(
        act,
        1,
        10,
        states,
        ['a', 'b'],
        undefined,
        '{"auroc": {"speed_strata": true}}',
        2,
      ),
    /speed/,
  );
  assert.throws(
    () =>
      cabana.aurocCells(
        act,
        1,
        10,
        states,
        ['a', 'b'],
        undefined,
        '{"auroc": {"pairs": [["a", "z"]]}}',
        2,
      ),
    /no behavior is named/,
  );
  assert.throws(
    () =>
      cabana.aurocCells(
        act,
        1,
        10,
        states,
        ['a', 'b'],
        undefined,
        '{"auroc": {"speed_confound_ks": 3}}',
        2,
      ),
    /speed_confound_ks/,
  );
});
