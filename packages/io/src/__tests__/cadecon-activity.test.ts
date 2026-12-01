import { describe, expect, it } from 'vitest';
import {
  CADECON_ACTIVITY_FORMAT_VERSION,
  openCadeconActivity,
  writeCadeconActivity,
  type CadeconActivityInput,
} from '../cadecon-activity.ts';
import { memorySink } from '../memory-sink.ts';
import { writeNpy } from '../npy-writer.ts';
import { ZipStreamWriter } from '../zip-stream.ts';
import { bytesSource } from '../__fixtures__/cala-export-fixture.ts';

function input(): CadeconActivityInput {
  return {
    activity: Float32Array.of(0, 1, 0, 2, NaN, NaN, NaN, NaN),
    frames: 4,
    cellIds: Uint32Array.of(17, 4),
    alpha: Float32Array.of(1.5, NaN),
    baseline: Float32Array.of(0.25, NaN),
    pve: Float32Array.of(0.8, NaN),
    samplingRateHz: 20,
    frameTimes: Float64Array.of(0, 0.05, 0.1, 0.15),
    meta: {
      app_version: 'test',
      skipped_reason: [null, 'non_finite_samples'],
      source: { run: 'r1_cala', stream: 's/My_V4_Miniscope', id_space: 'cala:r1_cala' },
    },
  };
}

async function written(i: CadeconActivityInput): Promise<Uint8Array> {
  const sink = memorySink();
  await writeCadeconActivity(sink, i);
  return new Uint8Array(sink.toArrayBuffer());
}

describe('cadecon-activity', () => {
  it('round-trips ids, per-cell values, times and meta', async () => {
    const a = await openCadeconActivity(bytesSource(await written(input())));
    expect(a.formatVersion).toBe(CADECON_ACTIVITY_FORMAT_VERSION);
    expect([a.cells, a.frames]).toEqual([2, 4]);
    expect(Array.from(a.cellIds)).toEqual([17, 4]);
    expect(Array.from(a.activity.subarray(0, 4))).toEqual([0, 1, 0, 2]);
    expect(a.activity.subarray(4).every(Number.isNaN)).toBe(true);
    expect(a.alpha[0]).toBe(1.5);
    expect(a.baseline[0]).toBe(0.25);
    expect(a.pve[0]).toBeCloseTo(0.8, 6);
    expect(Number.isNaN(a.pve[1])).toBe(true);
    expect(a.samplingRateHz).toBe(20);
    expect(Array.from(a.frameTimes)).toEqual([0, 0.05, 0.1, 0.15]);
    expect(a.skippedReason).toEqual([null, 'non_finite_samples']);
    expect(a.meta.format).toBe('cadecon-activity');
    expect((a.meta.source as { run: string }).run).toBe('r1_cala');
  });

  it('refuses inconsistent input', async () => {
    await expect(written({ ...input(), frames: 3 })).rejects.toThrow(/activity has 8 values/);
    await expect(written({ ...input(), samplingRateHz: 0 })).rejects.toThrow(/sampling rate/);
    await expect(written({ ...input(), pve: Float32Array.of(1) })).rejects.toThrow(/pve/);
  });

  it('refuses another format version and other files', async () => {
    const meta = new TextEncoder().encode(
      JSON.stringify({ format: 'cadecon-activity', format_version: 2 }),
    );
    const sink = memorySink();
    const zip = new ZipStreamWriter(sink);
    await zip.addFile('meta_json.npy', new Uint8Array(writeNpy(meta, [meta.length])));
    await zip.finish();
    await expect(
      openCadeconActivity(bytesSource(new Uint8Array(sink.toArrayBuffer()))),
    ).rejects.toThrow(/format version 2; this build reads version 1 only/);
    await expect(openCadeconActivity(bytesSource(new Uint8Array(64)))).rejects.toThrow(
      /not an \.npz/,
    );
  });
});
