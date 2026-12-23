/**
 * WASM half of the native-vs-WASM parity harness: every output of
 * `tests/fixtures/parity.json` (written by the native code, checked by
 * `tests/parity.rs`) must be reproduced bit for bit by the wasm32 build in
 * `pkg/`. Run through `npm run test:wasm-parity` after `npm run build:wasm`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { initSync } from '../pkg/calab_cabana.js';
import * as cabana from '../pkg/calab_cabana.js';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
initSync({ module: readFileSync(here('../pkg/calab_cabana_bg.wasm')) });
const fixture = JSON.parse(readFileSync(here('./fixtures/parity.json'), 'utf8'));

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

test('the stream layout version matches', () => {
  assert.equal(cabana.rngVersion(), fixture.rng_version);
});

test('stream draws', () => {
  for (const c of fixture.draws) {
    const v = cabana.shiftStreamDraw(BigInt(c.seed), c.analysis, c.surrogate, c.draw);
    assert.equal(v.toString(), c.value, JSON.stringify(c));
  }
});

test('keyed permutation positions', () => {
  for (const c of fixture.permute) {
    const got = c.positions.map((i) =>
      cabana.shiftStreamPermuteIndex(BigInt(c.seed), c.analysis, i, c.domain),
    );
    assert.deepEqual(got, c.indices, `domain ${c.domain}`);
  }
});

test('circular-shift plans and their hashes', () => {
  for (const c of fixture.plans) {
    const shifts = cabana.circularShiftPlan(
      BigInt(c.seed),
      c.analysis,
      c.n_frames,
      c.min_shift,
      c.n_shuffles,
    );
    assert.deepEqual(Array.from(shifts), c.shifts, JSON.stringify(c));
    assert.equal(cabana.planHash(shifts).toString(), c.hash);
  }
});

test('p-values', () => {
  for (const c of fixture.pvalues) {
    const p = cabana.pValue(c.ge, c.le, c.n_valid, c.tail);
    if (isNanBits(c.bits)) assert.ok(Number.isNaN(p), JSON.stringify(c));
    else assert.equal(bitsOf(p), c.bits, JSON.stringify(c));
  }
});

test('an inadmissible plan is an error, not a trap', () => {
  assert.throws(() => cabana.circularShiftPlan(0n, 0, 10, 6, 4), /no circular shift/);
});

/** FNV-1a (64 bit) over the bytes of a Float64Array (little-endian bits). */
const f64Hash = (arr) => {
  let h = 0xcbf29ce484222325n;
  for (const b of new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString();
};

/** True when two hex bit patterns are the same value (any NaN equals any NaN). */
const sameBits = (got, want) => (isNanBits(want) ? isNanBits(got) : got === want);

test('simulated sessions and place-cell results', () => {
  for (const c of fixture.place) {
    const s = cabana.simulatePlaceSession(
      BigInt(c.seed),
      c.fs_hz,
      c.duration_s,
      new Uint32Array(c.group_sizes),
      new Float64Array(c.group_gains),
      c.regime,
      c.activity,
    );
    const activity = s.activity;
    const [x, y, speed] = [s.xCm, s.yCm, s.speedCmS];
    assert.deepEqual([activity, x, y, speed].map(f64Hash), c.sim_hash, `case ${c.seed}`);
    const r = cabana.placeCells(
      activity,
      s.nCells,
      s.fsHz,
      x,
      y,
      s.moving,
      s.arena,
      c.params,
      c.analysis,
    );
    assert.equal(bitsOf(r.sigmaCm), c.sigma_cm[0]);
    assert.equal(r.planHash.toString(), c.plan_hash);
    assert.equal(r.minShiftFrames, c.min_shift_frames);
    for (const [key, got] of [
      ['information', r.information],
      ['information_p', r.informationP],
      ['information_p_adj', r.informationPAdj],
      ['stability', r.stability],
      ['stability_p', r.stabilityP],
      ['stability_p_adj', r.stabilityPAdj],
      ['information_bias_corrected', r.informationBiasCorrected],
      ['stability_bias_corrected', r.stabilityBiasCorrected],
    ]) {
      const g = Array.from(got, bitsOf);
      assert.equal(g.length, c[key].length, key);
      g.forEach((b, i) => assert.ok(sameBits(b, c[key][i]), `case ${c.seed} ${key}[${i}]`));
    }
    assert.deepEqual(Array.from(r.isPlace), c.is_place);
    assert.deepEqual(Array.from(r.nFields), c.n_fields);
    assert.equal(r.nFramesUsed, c.n_frames_used);
    assert.deepEqual(Array.from(r.nEventsUsed), c.n_events_used);
    r.free();
    s.free();
  }
});

test('a bad place-cell input is an error, not a trap', () => {
  assert.throws(
    () =>
      cabana.placeCells(
        new Float64Array(3),
        1,
        10,
        new Float64Array(2),
        new Float64Array(2),
        new Float64Array(2),
        new Float64Array([0, 1, 0, 1]),
        '{}',
        1,
      ),
    /placeCells/,
  );
});
