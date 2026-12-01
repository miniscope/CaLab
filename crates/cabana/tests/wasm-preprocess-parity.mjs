/**
 * WASM half of the preprocessing parity cases: every output of
 * `tests/fixtures/preprocess.json` (written by the native code, checked by
 * `tests/preprocess_parity.rs`) must be reproduced bit for bit by the wasm32
 * build in `pkg/`. Run through `npm run test:wasm-parity` after
 * `npm run build:wasm`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { initSync } from '../pkg/calab_cabana.js';
import * as cabana from '../pkg/calab_cabana.js';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
initSync({ module: readFileSync(here('../pkg/calab_cabana_bg.wasm')) });
const fixture = JSON.parse(readFileSync(here('./fixtures/preprocess.json'), 'utf8'));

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
const series = (a) => Float64Array.from(a, (v) => (v === null ? NaN : v));

function assertBits(got, want, label) {
  assert.equal(got.length, want.length, label);
  got.forEach((v, i) => {
    if (isNanBits(want[i])) assert.ok(Number.isNaN(v), `${label}[${i}]`);
    else assert.equal(bitsOf(v), want[i], `${label}[${i}]`);
  });
}

for (const c of fixture.cases) {
  test(`preprocessing: ${c.name}`, () => {
    const r = cabana.preprocessBehavior(
      series(c.neural_t),
      series(c.camera_t),
      series(c.x),
      series(c.y),
      c.units,
      JSON.stringify(c.params),
    );
    assertBits(r.xCm(), c.out.x_cm, 'x_cm');
    assertBits(r.yCm(), c.out.y_cm, 'y_cm');
    assertBits(r.speedCmS(), c.out.speed_cm_s, 'speed_cm_s');
    assert.deepEqual(Array.from(r.bin()), c.out.bin);
    assert.deepEqual(Array.from(r.tracked()), c.out.tracked);
    assert.deepEqual(Array.from(r.moving()), c.out.moving);
    assert.equal(r.infoJson(), c.out.info);
    r.free();
  });
}

test('resolved parameters keep what is set and fill the rest', () => {
  const p = JSON.parse(cabana.resolvePreprocessParams('{"grid": {"bin_cm": 5}}'));
  assert.equal(p.grid.bin_cm, 5);
  assert.equal(p.tracking.max_gap_s, 0.5);
  assert.equal(p.arena.cm_per_px, null);
});

test('refusals are errors, not traps', () => {
  const t = series([0, 0.1, 0.2]);
  const v = series([1, 2, 3]);
  assert.throws(() => cabana.preprocessBehavior(t, t, v, v, 'px', '{}'), /cm_per_px/);
  assert.throws(() => cabana.preprocessBehavior(t, t, v, v, 'mm', '{}'), /units/);
  assert.throws(() => cabana.resolvePreprocessParams('{"clock": {"scale": 0}}'), /clock\.scale/);
  assert.throws(
    () => cabana.preprocessBehavior(t, series([0, 0, 0]), v, v, 'cm', '{}'),
    /increasing/,
  );
});
