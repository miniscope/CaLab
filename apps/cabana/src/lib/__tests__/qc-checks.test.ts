import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { initCabanaWasm, runBehaviorQc, runTiming } from '../cabana-core.ts';
import { behaviorQcRequest } from '../behavior-qc-request.ts';
import { behaviorRows, flaggedBouts } from '../behavior-checks.ts';
import { timingRows } from '../../components/qc/TimingChecks.tsx';

const wasm = resolve(import.meta.dirname, '../../../../../crates/cabana/pkg/calab_cabana_bg.wasm');
beforeAll(() => initCabanaWasm(readFileSync(wasm)));

/** Frame times at `hz` for `n` frames, with the frames in `drop` missing. */
const times = (n: number, hz: number, drop: number[] = []) =>
  Float64Array.from(
    Array.from({ length: n }, (_, i) => i / hz).filter((_, i) => !drop.includes(i)),
  );

describe('timing checks', () => {
  it('judges each clock and the camera cover, and lists them as check rows', () => {
    const neural = times(600, 20);
    const camera = times(900, 30, [100, 101, 102, 200, 201, 300, 301, 400, 401, 500]);
    const t = runTiming(neural, camera, camera);
    const rows = timingRows(t);
    expect(rows.map((r) => [r.id, r.result])).toEqual([
      ['neural', 'pass'],
      ['camera', 'warn'],
      ['coverage', 'pass'],
    ]);
    expect(rows[1].value).toMatch(/dropped, jitter .* · allow 1%/);
    expect(t.progress?.t.length).toBeGreaterThan(0);
  });

  it('reports a check that cannot run without hiding the others', () => {
    const t = runTiming(Float64Array.of(0), null, null);
    const rows = timingRows(t);
    expect(rows[0].result).toBeNull();
    expect(rows[1].value).toBe('no time stamps');
    expect(rows[2].value).toBe('no camera');
  });
});

describe('behavior checks', () => {
  it('flags epochs, markers outside, and a label in two files', () => {
    const set = {
      name: 'zones',
      exclusive: true,
      bouts: [
        { label: 'left', start_s: 10, stop_s: 20 },
        { label: 'left', start_s: 20.1, stop_s: 30 },
        { label: 'right', start_s: 50, stop_s: 40 },
      ],
    };
    const markers = [
      {
        name: 'cues',
        events: [
          { label: 'left', time_s: 5 },
          { label: 'tone', time_s: 60 },
        ],
      },
    ];
    const r = runBehaviorQc(behaviorQcRequest([10, 110], [set], markers, null));
    const qc = r.epochs[0].qc;
    if ('error' in qc) throw new Error(qc.error);
    expect([qc.times.count, qc.close.count]).toEqual([1, 1]);
    expect(r.markers[0].outside).toEqual([0]);
    if ('error' in r.labels) throw new Error(r.labels.error);
    expect(r.labels.filter((l) => l.blocked).map((l) => l.source)).toEqual(['epochs', 'markers']);
    const rows = behaviorRows(r);
    expect(rows.find((x) => x.id === 'names')?.result).toBe('block');
    expect(rows.find((x) => x.id === 'markers:0')?.value).toMatch(/^1 marker outside/);
    expect(flaggedBouts(set, qc, 'close').map((b) => b.index)).toEqual([0]);
    expect(flaggedBouts(set, qc, 'errors').map((b) => b.why)).toEqual(['stop not after start']);
  });
});
