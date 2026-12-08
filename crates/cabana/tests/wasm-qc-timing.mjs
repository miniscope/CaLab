/**
 * WASM half of the timing checks: every case of `tests/fixtures/qc_timing.json`
 * (CaBaNA's GUI outputs, checked natively by `tests/qc_timing.rs`) must give the
 * same verdicts and counts from the wasm32 build in `pkg/`. Run through
 * `npm run test:wasm-parity` after `npm run build:wasm`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { initSync } from '../pkg/calab_cabana.js';
import * as cabana from '../pkg/calab_cabana.js';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
initSync({ module: readFileSync(here('../pkg/calab_cabana_bg.wasm')) });
const { cases } = JSON.parse(readFileSync(here('./fixtures/qc_timing.json'), 'utf8'));

const close = (got, want, label) =>
  assert.ok(
    Math.abs(got - want) <= 1e-12 * Math.max(Math.abs(want), 1),
    `${label}: ${got} vs ${want}`,
  );
const check = (checks, id) => checks.find((c) => c.id === id);
const leadingCount = (c) => Number(/^\d+/.exec(c.value)?.[0] ?? 0);

for (const [name, c] of Object.entries(cases.timing)) {
  test(`timing report: ${name}`, () => {
    const t = Float64Array.from(c.input.timeStampMs, (ms) => ms / 1000);
    const r = JSON.parse(cabana.timingReport(t));
    const want = c.report;
    assert.deepEqual(
      [r.n_frames, r.n_dropped, r.gap_frames],
      [want.nFrames, want.nDropped, want.gapFrames],
    );
    assert.deepEqual(r.gap_start_s, want.gapStart);
    close(r.fs_median_hz, want.fsMedian, 'fs median');
    close(r.fs_mean_hz, want.fsMean, 'fs mean');
    close(r.dropped_fraction, want.droppedFraction, 'dropped fraction');
    close(r.jitter_s, want.jitterS, 'jitter');
    assert.equal(r.verdict, c.checks[0].status);
  });
}

for (const [name, c] of Object.entries(cases.alignment)) {
  test(`alignment: ${name}`, () => {
    const { neuralT, frames, cameraT } = c.input;
    const fc = JSON.parse(
      cabana.frameCounts(
        neuralT.length,
        Uint32Array.from(frames, ([, n]) => n),
      ),
    );
    let want = check(c.checks, 'align-frames');
    assert.equal(fc.verdict, want.status);
    assert.equal(fc.mismatched.length, leadingCount(want));

    const cov = JSON.parse(
      cabana.cameraCoverage(Float64Array.from(neuralT), Float64Array.from(cameraT)),
    );
    want = check(c.checks, 'align-span');
    assert.deepEqual([cov.verdict, cov.n_outside], [want.status, leadingCount(want)]);
  });
}

test('clock progress', () => {
  const { input, output } = cases.clockProgress;
  const p = JSON.parse(
    cabana.clockProgress(Float64Array.from(input.a), Float64Array.from(input.b)),
  );
  assert.deepEqual(p.t, output[0]);
  [
    [p.a_pct, output[1]],
    [p.b_pct, output[2]],
  ].forEach(([got, want]) => {
    assert.deepEqual(
      got.map((v) => v === null),
      want.map((v) => v === null),
    );
    got.forEach((v, i) => v !== null && close(v, want[i], 'percent'));
  });
});

test('errors instead of trapping', () => {
  assert.throws(() => cabana.timingReport(new Float64Array([1])), /timingReport: time stamps/);
  assert.throws(
    () => cabana.cameraCoverage(new Float64Array([0]), new Float64Array()),
    /cameraCoverage/,
  );
});
