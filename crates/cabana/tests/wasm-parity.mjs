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
