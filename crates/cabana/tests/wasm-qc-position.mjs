/**
 * WASM half of the position checks: every case of `tests/fixtures/qc_position/`
 * (CaBaNA's GUI outputs, checked natively by `tests/qc_position.rs`) must give the
 * same verdicts, counts, jumps and review segments from the wasm32 build in `pkg/`.
 * Run through `npm run test:wasm-parity` after `npm run build:wasm`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTree } from './fixture-tree.mjs';

import { initSync } from '../pkg/calab_cabana.js';
import * as cabana from '../pkg/calab_cabana.js';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
initSync({ module: readFileSync(here('../pkg/calab_cabana_bg.wasm')) });
const { cases } = loadTree(here('./fixtures/qc_position'));

const close = (got, want, label) =>
  assert.ok(
    Math.abs(got - want) <= 1e-12 * Math.max(Math.abs(want), 1),
    `${label}: ${got} vs ${want}`,
  );
const check = (checks, id) => checks.find((c) => c.id === id);

/**
 * Position rows joined to timestamp rows by frame number, (-1, -1) read as lost.
 * `null` when a position row has no timestamp: CaBaNA leaves that sample out of the
 * speed check, the port has no time for it, so the case is skipped.
 */
function series({ position, timestamps }) {
  const timeOf = new Map(timestamps.rows.map(([f, ms]) => [Number(f), Number(ms) / 1000]));
  const frames = [];
  const t = [];
  const x = [];
  const y = [];
  for (const [f, px, py] of position.rows) {
    if (!timeOf.has(Number(f))) return null;
    const lost = Number(px) === -1 && Number(py) === -1;
    frames.push(Number(f));
    t.push(timeOf.get(Number(f)));
    x.push(lost ? NaN : Number(px));
    y.push(lost ? NaN : Number(py));
  }
  return { frames, t: Float64Array.from(t), x: Float64Array.from(x), y: Float64Array.from(y) };
}

test('only the case with missing timestamps is skipped', () => {
  const skipped = Object.keys(cases.position).filter((n) => !series(cases.position[n].input));
  assert.deepEqual(skipped, ['missingTimestamps']);
});

for (const [name, c] of Object.entries(cases.position)) {
  const s = series(c.input);
  if (!s) continue;
  test(`position: ${name}`, () => {
    const scale = c.input.scale;
    const params = scale === 1 ? {} : { preprocess: { arena: { cm_per_px: 1 / scale } } };
    const q = cabana.positionQc(s.t, s.x, s.y, scale === 1 ? 'cm' : 'px', JSON.stringify(params));
    const { report: rep, events } = JSON.parse(q.reportJson());
    const flags = q.flags();

    assert.equal(rep.lost_verdict, check(c.checks, 'missing').status);
    assert.equal(rep.lost_stretch_verdict, check(c.checks, 'gap').status);
    assert.equal(rep.jump_verdict, check(c.checks, 'jumps').status);
    assert.equal(rep.n_steps, c.speedSamples);
    close(rep.fastest_cm_s, c.maxSpeed, 'fastest');
    const landed = [...flags].flatMap((f, i) => (f & 4 ? [s.frames[i]] : []));
    assert.deepEqual(landed, c.jumpFrames);
    assert.equal(rep.n_jumps, c.jumpFrames.length);

    // the review list: jumps and lost stretches over 1 s, by start
    const listed = events
      .filter(
        (e) =>
          e.kind === 'jump' ||
          ((e.kind === 'lost' || e.kind === 'gap') && e.value * rep.mean_interval_s > 1),
      )
      .sort((a, b) => a.start_s - b.start_s);
    assert.equal(listed.length, c.segments.length);
    listed.forEach((e, k) => {
      const w = c.segments[k];
      assert.equal(e.kind === 'jump' ? 'jump' : 'lost', w.kind);
      assert.deepEqual([e.first_sample, e.last_sample], [w.first, w.last]);
      assert.deepEqual(
        [s.frames[e.first_sample], s.frames[e.last_sample]],
        [w.firstFrame, w.lastFrame],
      );
      close(e.start_s, w.start, 'start');
      close(e.stop_s, w.stop, 'stop');
      if (w.kind === 'jump') {
        close(e.value, w.peak, 'peak');
        const rows = Array.from(
          { length: Math.max(0, e.last_sample - e.first_sample - 1) },
          (_, i) => e.first_sample + 1 + i,
        );
        assert.deepEqual(rows, w.jumpRows);
        assert.deepEqual(
          rows.map((i) => s.frames[i]),
          w.jumpRowFrames,
        );
      } else {
        assert.equal(e.value, w.n);
      }
    });
  });
}

test('old position limits are ignored; bad ones and a missing time are refused', () => {
  const t = Float64Array.from({ length: 10 }, (_, i) => i / 30);
  const x = Float64Array.from({ length: 10 }, (_, i) => i / 9);
  const old = JSON.stringify({ qc: { jump_speed_cm_s: 300, event_merge_s: 0.5 } });
  const { report } = JSON.parse(cabana.positionQc(t, x, x, 'cm', old).reportJson());
  assert.equal(report.n_jumps, 0);
  assert.throws(
    () => cabana.positionQc(t, x, x, 'cm', JSON.stringify({ qc: { max_jump_fraction: 2 } })),
    /qc\.max_jump_fraction/,
  );
  const gap = Float64Array.from(t);
  gap[3] = NaN;
  assert.throws(() => cabana.positionQc(gap, x, x, 'cm', '{}'), /positionQc/);
});
