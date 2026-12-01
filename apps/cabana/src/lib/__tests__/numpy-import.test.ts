import { describe, expect, it } from 'vitest';
import { writeNpy, zipFiles } from '@calab/io';
import { behaviorF64, behaviorText, readBehavior } from '@calab/project';
import {
  buildNumpyBehavior,
  emptyMapping,
  mappingProblems,
  readNumpyArrays,
  type NumpyArray,
  type NumpyMapping,
} from '../numpy-import.ts';

const npy = (data: Float64Array | Uint8Array | Int32Array, shape: number[]) =>
  new Uint8Array(writeNpy(data, shape));

/** A small session: 6 position samples at 10 Hz with one lost, a zone epoch set and tones. */
async function fixture(): Promise<Map<string, NumpyArray>> {
  const nan = Number.NaN;
  const npz = zipFiles({
    'x.npy': npy(Float64Array.from([1, 2, nan, 4, 5, 6]), [6]),
    'y.npy': npy(Float64Array.from([6, 5, nan, 3, 2, 1]), [6]),
    'xy.npy': npy(Float64Array.from([1, 6, 2, 5, nan, nan, 4, 3, 5, 2, 6, 1]), [6, 2]),
    't.npy': npy(Float64Array.from([0, 0.1, 0.2, 0.3, 0.4, 0.5]), [6]),
    'starts.npy': npy(Float64Array.from([0, 0.3]), [2]),
    'stops.npy': npy(Float64Array.from([0.2, 0.5]), [2]),
    'tones.npy': npy(Float64Array.from([0.15, 0.45]), [2]),
    'freezing.npy': npy(Uint8Array.from([0, 0, 1, 1, 0, 0]), [6]),
    'zone.npy': npy(Int32Array.from([1, 1, 2, 2, 1, 1]), [6]),
    'short.npy': npy(Float64Array.from([1, 2, 3]), [3]),
  });
  const arrays = await readNumpyArrays('s/behav.npz', new File([npz], 'behav.npz'));
  return new Map(arrays.map((a) => [a.ref, a]));
}

const ref = (n: string) => `s/behav.npz#${n}`;
const NOW = new Date('2026-12-03T00:00:00.000Z');
const opts = { session: 's', created: NOW, units: 'cm' as const, clock: 'camera' as const };

const full = (): NumpyMapping => ({
  position: { kind: 'xy', x: ref('x'), y: ref('y') },
  time: { kind: 'times', ref: ref('t') },
  labels: [
    { name: 'freezing', ref: ref('freezing'), kind: 'binary' },
    { name: 'zone', ref: ref('zone'), kind: 'categorical' },
  ],
  epochs: [{ name: 'zones', label: 'center', starts: ref('starts'), stops: ref('stops') }],
  markers: [{ name: 'tones', label: 'tone', times: ref('tones') }],
});

describe('NumPy behaviour import', () => {
  it('reads every array of an npz with its shape and dtype', async () => {
    const a = await fixture();
    expect(a.size).toBe(10);
    const xy = a.get(ref('xy')) as NumpyArray;
    expect(xy.shape).toEqual([6, 2]);
    expect(xy.dtype).toMatch(/f8/);
    expect(xy.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((a.get(ref('freezing')) as NumpyArray).shape).toEqual([6]);
  });

  it('reads a bare .npy as one array named by its file', async () => {
    const [a] = await readNumpyArrays(
      's/t.npy',
      new File([npy(Float64Array.of(1, 2), [2])], 't.npy'),
    );
    expect(a.ref).toBe('s/t.npy');
    expect(a.shape).toEqual([2]);
  });

  it('refuses a file that is not numpy, naming it', async () => {
    await expect(readNumpyArrays('s/bad.npy', new File(['nope'], 'bad.npy'))).rejects.toThrow(
      /bad\.npy/,
    );
  });

  it('normalises x, y, times, labels, epochs and markers into a valid artifact', async () => {
    const { behavior, warnings } = await buildNumpyBehavior(await fixture(), full(), opts);
    const { doc } = behavior;
    const p = doc.position!;
    expect([p.x_px, p.clock, p.provenance.method]).toEqual([null, 'camera', 'numpy-array']);
    expect(Array.from(behaviorF64(behavior, p.t_s))).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5]);
    expect(Array.from(behaviorF64(behavior, p.x_cm!))).toEqual([1, 2, NaN, 4, 5, 6]);
    expect(behaviorF64(behavior, p.y_cm!)[2]).toBeNaN();
    expect(doc.epochs[0].bouts).toEqual([
      { label: 'center', start_s: 0, stop_s: 0.2 },
      { label: 'center', start_s: 0.3, stop_s: 0.5 },
    ]);
    expect(doc.markers[0].events.map((e) => e.time_s)).toEqual([0.15, 0.45]);
    expect(doc.frame_labels?.frames).toEqual([0, 1, 2, 3, 4, 5]);
    expect(doc.frame_labels?.clock).toBe('camera');
    const neural = (await buildNumpyBehavior(await fixture(), full(), { ...opts, clock: 'neural' }))
      .behavior.doc;
    expect([neural.frame_labels?.clock, neural.clocks.map((c) => c.id)]).toEqual([
      'neural',
      ['neural'],
    ]);
    expect(doc.frame_labels?.columns[1].values).toEqual(['1', '1', '2', '2', '1', '1']);
    expect(warnings[0]).toMatch(/1 of 6/);
    expect(doc.sources.every((s) => s.format === 'numpy-array' && s.path === 's/behav.npz')).toBe(
      true,
    );
    expect(new Set(doc.sources.map((s) => s.role))).toEqual(
      new Set([
        'behavior-position',
        'behavior-frame-labels',
        'behavior-epochs',
        'behavior-markers',
      ]),
    );
    // The artifact survives its own writer and reader.
    expect((await readBehavior(behaviorText(behavior), async () => behavior.npz)).ok).toBe(true);
  });

  it('an N x 2 array and a sample rate give the same position as x, y and times', async () => {
    const a = await fixture();
    const byArrays = (
      await buildNumpyBehavior(
        a,
        { ...emptyMapping(), position: full().position, time: full().time },
        opts,
      )
    ).behavior;
    const byXy2 = await buildNumpyBehavior(
      a,
      {
        ...emptyMapping(),
        position: { kind: 'xy2', xy: ref('xy') },
        time: { kind: 'rate', hz: 10, t0_s: 0 },
      },
      opts,
    );
    const b = byXy2.behavior;
    const at = (x: typeof b, k: 'x_cm' | 'y_cm' | 't_s') =>
      Array.from(behaviorF64(x, x.doc.position![k]!));
    expect(at(b, 'x_cm')).toEqual(at(byArrays, 'x_cm'));
    expect(at(b, 'y_cm')).toEqual(at(byArrays, 'y_cm'));
    expect(at(b, 't_s').map((t) => Math.round(t * 1e6) / 1e6)).toEqual(at(byArrays, 't_s'));
  });

  it('checks lengths and shapes and says what differs', async () => {
    const a = await fixture();
    const bad = (m: Partial<NumpyMapping>) => mappingProblems(a, { ...full(), ...m }).join(' ');
    expect(bad({ time: { kind: 'times', ref: ref('short') } })).toMatch(
      /6 samples but the times array has 3/,
    );
    expect(bad({ position: { kind: 'xy', x: ref('x'), y: ref('short') } })).toMatch(
      /x has 6 samples but y has 3/,
    );
    expect(bad({ position: { kind: 'xy2', xy: ref('x') } })).toMatch(/N x 2/);
    expect(bad({ labels: [{ name: 'z', ref: ref('short'), kind: 'binary' }] })).toMatch(
      /3 frames but position has 6/,
    );
    expect(bad({ labels: [{ name: 'z', ref: ref('zone'), kind: 'binary' }] })).toMatch(
      /other than 0 and 1/,
    );
    expect(
      bad({ epochs: [{ name: 'e', label: 'l', starts: ref('starts'), stops: ref('short') }] }),
    ).toMatch(/2 starts but 3 stops/);
    expect(bad({ time: null })).toMatch(/needs its times/);
    expect(bad({ time: { kind: 'rate', hz: 0, t0_s: 0 } })).toMatch(/positive number of Hz/);
    expect(mappingProblems(a, emptyMapping())).toEqual(['Map at least one role.']);
  });

  it('refuses to import without the units, never defaulting them', async () => {
    const a = await fixture();
    await expect(buildNumpyBehavior(a, full(), { ...opts, units: undefined })).rejects.toThrow(
      /pixels \(px\) or centimetres/,
    );
  });

  it('refuses times that do not increase', async () => {
    const a = await fixture();
    const t = a.get(ref('t')) as NumpyArray;
    const back = { ...t, data: Float64Array.from([0, 0.2, 0.1, 0.3, 0.4, 0.5]) };
    await expect(buildNumpyBehavior(new Map(a).set(ref('t'), back), full(), opts)).rejects.toThrow(
      /times do not increase/,
    );
  });
});
