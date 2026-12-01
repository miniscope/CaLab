import { describe, expect, it } from 'vitest';
import { openCalaExport } from '../cala-export.ts';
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
