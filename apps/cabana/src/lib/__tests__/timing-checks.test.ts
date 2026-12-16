import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { initCabanaWasm, runTiming } from '../cabana-core.ts';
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
