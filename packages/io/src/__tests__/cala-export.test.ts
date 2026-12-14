import { describe, expect, it } from 'vitest';
import { openCalaExport, qcPassRows } from '../cala-export.ts';
import { buildCalaExport, bytesSource, rampTraces } from '../__fixtures__/cala-export-fixture.ts';

describe('openCalaExport on the fixture export', () => {
  it('reads ids, fps, times and both trace matrices cell after cell', async () => {
    const traces = rampTraces(3, 5);
    const signed = traces.map((v) => v - 1);
    const x = await openCalaExport(
      bytesSource(await buildCalaExport({ ids: [7, 2, 40], frames: 5, fps: 20, traces, signed })),
    );
    expect(Array.from(x.ids)).toEqual([7, 2, 40]);
    expect(x.fps).toBe(20);
    expect(x.frameTimes.seconds[4]).toBeCloseTo(0.2, 9);
    expect(x.traceKinds).toEqual(['traces', 'traces_signed']);
    expect(Array.from(await x.readCellMajor('traces'))).toEqual(Array.from(traces));
    expect(Array.from(await x.readCellMajor('traces_signed'))).toEqual(Array.from(signed));
  });

  it('reads keep_mask when present and null without it', async () => {
    const base = {
      ids: [1],
      frames: 2,
      fps: 20,
      traces: rampTraces(1, 2),
      fov: [2, 3] as [number, number],
    };
    const keepMask = Uint8Array.of(0, 1, 1, 0, 1, 0);
    const withKeep = await openCalaExport(
      bytesSource(await buildCalaExport({ ...base, keepMask })),
    );
    expect(Array.from(withKeep.keepMask ?? [])).toEqual([0, 1, 1, 0, 1, 0]);
    const without = await openCalaExport(bytesSource(await buildCalaExport(base)));
    expect(without.keepMask).toBeNull();
  });

  it('refuses another format version', async () => {
    const bytes = await buildCalaExport({
      ids: [1],
      frames: 2,
      fps: 20,
      traces: rampTraces(1, 2),
      formatVersion: 9,
    });
    await expect(openCalaExport(bytesSource(bytes))).rejects.toThrow(/format version 9/);
  });
});

describe('qcPassRows', () => {
  it('keeps the passing rows, or every row when QC judged none or all rows are asked for', () => {
    expect(qcPassRows([1, 0, 1, -1], true)).toEqual({ rows: [0, 2], judged: true });
    expect(qcPassRows([1, 0, 1, -1], false)).toEqual({ rows: [0, 1, 2, 3], judged: true });
    expect(qcPassRows([-1, -1], true)).toEqual({ rows: [0, 1], judged: false });
    expect(qcPassRows([0, 0], true)).toEqual({ rows: [], judged: true });
    expect(qcPassRows([], true)).toEqual({ rows: [], judged: false });
  });

  it('reads the QC column of an export', async () => {
    const bytes = await buildCalaExport({
      ids: [5, 6, 7],
      frames: 2,
      fps: 20,
      traces: rampTraces(3, 2),
      qcPass: [0, 1, 1],
    });
    const x = await openCalaExport(bytesSource(bytes));
    expect(qcPassRows(x.qc.pass, true).rows).toEqual([1, 2]);
  });
});
