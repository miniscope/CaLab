/**
 * WASM half of the behavior checks: every in-scope case and example session of
 * `tests/fixtures/qc_behavior/` (CaBaNA's GUI outputs, checked natively by
 * `tests/qc_behavior.rs`) must give the same verdicts, counts and flags from the
 * wasm32 build in `pkg/`. Left out because they test CaBaNA's file parsing: the
 * frame-label cases `duplicateFrames` and `notBinary`, the marker cases
 * `badRows` and `noTimeColumn`. Run through `npm run test:wasm-parity` after
 * `npm run build:wasm`.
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
const { limits, cases, sessions } = loadTree(here('./fixtures/qc_behavior'));

const check = (checks, id) => checks.find((c) => c.id === id);
const leadingCount = (c) => Number(/^\d+/.exec(c.value ?? '')?.[0] ?? 0);
/** JavaScript's Number(cell): a blank cell is 0. */
const toNumber = (s) => (s.trim() === '' ? 0 : Number(s));
/** A finite number, else NaN (a blank cell). */
const blankIsNaN = (s) => (s.trim() !== '' && Number.isFinite(Number(s)) ? Number(s) : NaN);
const FLAGS = {
  stop_not_after_start: 'stop is not after start',
  outside_session: 'outside the session',
};
const PAIR_KINDS = { no_start: 'no-start', no_stop: 'no-stop', reversed: 'reversed', zero: 'zero' };

const columns = (table) => {
  const at = (part) => table.columns.findIndex((c) => c.toLowerCase().includes(part));
  const [li, si, ei] = [at('label'), at('start'), at('stop')];
  return {
    labels: table.rows.map((r) => r[li]),
    cells: [table.rows.map((r) => r[si]), table.rows.map((r) => r[ei])],
  };
};
const epochsOf = (want) => ({
  labels: want.map((e) => e.label),
  starts: want.map((e) => e.start),
  stops: want.map((e) => e.stop),
});
const asEpochs = (r) => r.epochs.map((e) => ({ label: e.label, start: e.start_s, stop: e.stop_s }));

function checkAnnotations(want, input) {
  const { labels, cells } = columns(input.table);
  const [starts, stops] = cells.map((col) => Float64Array.from(col, toNumber));
  const lim = JSON.stringify({
    max_error_pct: limits.annotPct,
    min_bout_s: limits.minBoutS,
    merge_gap_s: limits.mergeGapS,
  });
  const q = JSON.parse(cabana.annotationQc(labels, starts, stops, input.durationS, lim));
  const total = check(want.checks, 'ann-total');
  assert.deepEqual([q.total.verdict, q.total.count], [total.status, leadingCount(total)]);
  for (const [id, got] of [
    ['ann-times', q.times],
    ['ann-range', q.range],
    ['ann-merge', q.close],
    ['ann-short', q.short],
  ]) {
    const c = check(want.checks, id);
    assert.deepEqual([got.verdict, got.count], [c.status, leadingCount(c)], id);
  }
  const few = check(want.checks, 'ann-few');
  const listed = /^Fewer than 5 epochs: (.*)\. That/.exec(few.detail)?.[1] ?? '';
  assert.deepEqual([q.few_verdict, q.few_labels.join(', ')], [few.status, listed]);

  q.epochs.forEach((got, k) => {
    const w = want.epochs[k];
    assert.deepEqual(
      got.flags.map((f) => FLAGS[f]),
      w.flags,
      `epoch ${k} flags`,
    );
    assert.equal(
      got.short,
      w.notes.some((n) => n.startsWith('under')),
      `epoch ${k} short`,
    );
    const overlap = w.notes.some((n) => n.startsWith('overlaps'));
    const only = w.notes.find((n) => n.startsWith('only '));
    if (overlap) assert.ok(got.gap_to_next_s < 0, `epoch ${k} overlap`);
    else if (only) {
      // CaBaNA prints the gap with two decimals
      const shown = Number(only.split(' ')[1]);
      assert.ok(got.gap_to_next_s >= 0 && Math.abs(got.gap_to_next_s - shown) <= 0.005 + 1e-9);
    } else assert.equal(got.gap_to_next_s, null, `epoch ${k} gap`);
  });

  const pairs = JSON.parse(
    cabana.pairCheck(
      labels,
      Float64Array.from(cells[0], blankIsNaN),
      Float64Array.from(cells[1], blankIsNaN),
    ),
  );
  const pc = check(want.checks, 'ann-pairs');
  assert.deepEqual([pairs.verdict, pairs.issues.length], [pc.status, leadingCount(pc)]);
  assert.deepEqual(
    pairs.issues.map((i) => ({ ...i, kind: PAIR_KINDS[i.kind] })),
    want.pairs,
  );

  const merged = JSON.parse(cabana.mergeBouts(labels, starts, stops, limits.mergeGapS));
  assert.equal(merged.merged, want.merge.merged);
  assert.deepEqual(
    asEpochs(merged),
    want.merge.epochs.map(({ label, start, stop }) => ({ label, start, stop })),
  );
  const kept = JSON.parse(cabana.dropShortBouts(labels, starts, stops, limits.minBoutS));
  assert.equal(kept.removed, want.drop.removed);
  assert.deepEqual(
    asEpochs(kept),
    want.drop.epochs.map(({ label, start, stop }) => ({ label, start, stop })),
  );
}

for (const [name, c] of Object.entries(cases.annotations))
  test(`annotations: ${name}`, () => checkAnnotations(c, c.input));
for (const [session, s] of Object.entries(sessions))
  for (const [file, want] of Object.entries(s.annotations))
    test(`annotations: ${session}/${file}`, () =>
      checkAnnotations(want, s.derived.annotations[file]));

function checkFrameLabels(want, d) {
  const frames = Int32Array.from(d.frames);
  const j = JSON.parse(cabana.joinCounts(frames, Int32Array.from(d.cameraFrames)));
  assert.deepEqual(j, { unscored: want.unscored, not_in_camera: want.notInCamera });
  const a = JSON.parse(
    cabana.frameAgreement(
      frames,
      JSON.stringify(d.binary),
      JSON.stringify(d.categorical.map(([, values]) => values)),
    ),
  );
  assert.deepEqual(
    a,
    want.agreement.map((g) => ({
      label: g.label,
      conflicts: g.conflicts,
      first_frames: g.firstFrames,
      one_source_only: g.oneSourceOnly,
    })),
  );
}

for (const [name, c] of Object.entries(cases.frameLabels))
  if (c.derived) test(`frame labels: ${name}`, () => checkFrameLabels(c, c.derived));
for (const [session, s] of Object.entries(sessions))
  if (s.frameLabels)
    test(`frame labels: ${session}`, () => checkFrameLabels(s.frameLabels, s.derived.frameLabels));

function checkMarkers(want, markers, span) {
  assert.equal(markers.length, want.count);
  const times = Float64Array.from(markers, ([, t]) => t);
  const outside = JSON.parse(cabana.markersOutside(times, span[0], span[1]));
  assert.deepEqual(
    outside.map((i) => ({ label: markers[i][0], timeS: markers[i][1] })),
    want.outside,
  );
}

for (const name of ['inside', 'outside'])
  test(`markers: ${name}`, () => {
    const c = cases.markers[name];
    checkMarkers(c, c.derived.markers, c.derived.span);
  });
test('markers: simulated_tone_ttl', () => {
  const s = sessions.simulated_tone_ttl;
  checkMarkers(s.markers, s.derived.markers, s.derived.span);
});

for (const [name, c] of Object.entries(cases.registry))
  test(`label registry: ${name}`, () => {
    const agreements = c.input.agreements.map((g) => ({
      label: g.label,
      conflicts: g.conflicts,
      first_frames: g.firstFrames,
      one_source_only: g.oneSourceOnly,
    }));
    const got = JSON.parse(
      cabana.labelRegistry(JSON.stringify(c.input.inputs), JSON.stringify(agreements)),
    );
    assert.equal(got.length, c.entries.length);
    got.forEach((g, i) => {
      const w = c.entries[i];
      assert.deepEqual(
        [g.name, g.source, g.file, g.slot, g.count, g.blocked],
        [w.name, w.source, w.file, w.slot, w.count, w.blocked],
      );
      // CaBaNA's sentences, rebuilt from the structure
      const problems = [
        ...g.duplicate_in.map(
          (d) =>
            `Duplicate label: also in ${d.file} (${d.source.replace('_', ' ')}). Rename one or unload a file.`,
        ),
        ...g.disagreements.map(
          (d) =>
            `Binary column and category disagree on ${d.conflicts} frame(s), first: ${d.first_frames.join(', ')}.`,
        ),
      ];
      assert.deepEqual(problems, w.problems, g.name);
    });
  });

test('errors instead of trapping', () => {
  const none = new Float64Array();
  assert.throws(() => cabana.pairCheck(['a'], none, none), /pairCheck/);
  assert.throws(
    () => cabana.annotationQc([], none, none, 10, '{"min_bout_s": "x"}'),
    /annotationQc: limits/,
  );
  assert.throws(
    () => cabana.frameAgreement(Int32Array.of(0), '[["a",[2]]]', '[["a"]]'),
    /frameAgreement: binary column a/,
  );
  assert.throws(() => cabana.labelRegistry('[]', 'nope'), /labelRegistry: agreements/);
});
