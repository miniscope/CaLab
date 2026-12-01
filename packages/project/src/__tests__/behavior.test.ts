import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BEHAVIOR_SCHEMA,
  BehaviorImportError,
  behaviorF64,
  behaviorProblems,
  behaviorText,
  buildBehavior,
  clockToNeural,
  importBehavior,
  importedProvenance,
  isNeuralClock,
  readBehavior,
  registerBehaviorFiles,
  type Behavior,
  type BehaviorArray,
  type BehaviorFileInput,
} from '../behavior.ts';
import { validate } from '../json-schema.ts';
import { DAY1, T0, threeSessionProject } from './fixtures.ts';

const fixture = (name: string) =>
  readFileSync(join(__dirname, '../../../io/src/__fixtures__/behavior', name), 'utf8');
const input = (path: string, name: string): BehaviorFileInput => ({ path, text: fixture(name) });

/** The 3-chamber session's behaviour files, as an import is given them. */
const threeChamber = (): BehaviorFileInput[] => [
  input('2026_11_10/09_00_00/BehavCam_0/timeStamps.csv', 'camera_timestamps.csv'),
  input('2026_11_10/09_00_00/BehavCam_0/position.csv', 'position.csv'),
  input('2026_11_10/09_00_00/My_V4_Miniscope/headOrientation.csv', 'head_orientation.csv'),
  input('2026_11_10/09_00_00/annotations/zones.csv', 'zones.csv'),
  input('2026_11_10/09_00_00/annotations/investigation.csv', 'investigation.csv'),
  input('2026_11_10/09_00_00/annotations/markers.csv', 'markers.csv'),
];

const OPTIONS = {
  session: DAY1.split('/').slice(0, 2).join('/'),
  created: T0,
  positionUnits: 'cm' as const,
  eventClock: 'neural' as const,
};

const imp = importBehavior;
/** A copy of `b` whose document and arrays can be changed without touching `b`. */
const copy = (b: Behavior): Behavior => ({
  doc: structuredClone(b.doc),
  arrays: new Map(
    [...b.arrays].map(([k, a]): [string, BehaviorArray] => [
      k,
      { data: a.data.slice(), shape: [...a.shape] },
    ]),
  ),
  npz: b.npz,
});

describe('importing the example sessions', () => {
  it('normalises Miniscope files and the lab CSVs into one artifact', async () => {
    const { behavior, warnings } = await imp(threeChamber(), {
      ...OPTIONS,
      exclusiveEpochs: ['zones'],
    });
    const { doc } = behavior;
    expect(warnings).toEqual([]);
    expect(doc.format).toBe('calab-behavior');
    expect(doc.version).toBe(2);
    expect(doc.session).toBe('2026_11_10/09_00_00');
    expect(doc.individuals).toEqual(['animal']);
    expect(doc.clocks).toEqual([
      { id: 'camera', kind: 'camera', stream: null },
      { id: 'neural', kind: 'neural', stream: null },
    ]);
    // An import has no fit between the clocks: it declares none.
    expect(doc.sync).toEqual([]);
    expect(behavior.arrays.get(doc.camera!.frames)?.shape).toEqual([400]);
    const p = doc.position!;
    expect([p.x_px, p.y_px]).toEqual([null, null]);
    expect(p.clock).toBe('camera');
    expect(p.provenance).toEqual(importedProvenance('position-csv'));
    const x = behaviorF64(behavior, p.x_cm!);
    expect(x).toHaveLength(400);
    // The position rows are placed in time by the camera's frame numbers: frame 1 is 2 ms.
    expect(Array.from(behaviorF64(behavior, p.t_s).slice(0, 2))).toEqual([-0.017, 0.002]);
    expect(x[2]).toBeNaN();
    expect(doc.head_orientation?.clock).toBe('neural');
    expect(doc.epochs.map((e) => [e.name, e.exclusive, e.clock, e.origin])).toEqual([
      ['zones', true, 'neural', 'imported'],
      ['investigation', false, 'neural', 'imported'],
    ]);
    expect(doc.markers.map((m) => m.name)).toEqual(['markers']);
    expect(doc.sources.map((s) => s.role).sort()).toEqual([
      'behavior-epochs',
      'behavior-epochs',
      'behavior-head-orientation',
      'behavior-markers',
      'behavior-position',
      'behavior-timestamps',
    ]);
    expect(doc.arrays?.entries.map((e) => [e.name, e.dtype])).toContainEqual([
      'camera.frames',
      '<i4',
    ]);
    expect(behaviorProblems(behavior)).toEqual([]);
  });

  it('leaves a frame the labels file lacks unscored and takes the position from the same file', async () => {
    // The labels file has no row for frame 472; the camera still has its time stamp.
    const { behavior } = await imp(
      [
        input('s/cam.csv', 'frame_labels_camera_timestamps.csv'),
        input('s/labels.csv', 'frame_labels.csv'),
      ],
      OPTIONS,
    );
    const { doc } = behavior;
    expect(doc.frame_labels?.frames).not.toContain(472);
    expect(doc.frame_labels?.clock).toBe('camera');
    expect(doc.frame_labels?.columns.map((c) => c.name)).toEqual([
      'grooming',
      'rearing',
      'behavior',
    ]);
    // The labels file also gives the position, and is registered once for it.
    expect(Array.from(behavior.arrays.get(doc.position!.frames!)!.data)).toEqual(
      doc.frame_labels?.frames,
    );
    expect(doc.position?.provenance.method).toBe('frame-labels-csv');
    expect(doc.sources.filter((s) => s.path === 's/labels.csv').map((s) => s.role)).toEqual([
      'behavior-position',
      'behavior-frame-labels',
    ]);
  });

  it("applies a drifting camera as it is: the clock is the artifact's, not a correction", async () => {
    const { behavior } = await imp(
      [input('d/cam.csv', 'drift_camera_timestamps.csv'), input('d/pos.csv', 'drift_position.csv')],
      OPTIONS,
    );
    const { doc } = behavior;
    expect(doc.position?.clock).toBe('camera');
    expect(behaviorF64(behavior, doc.camera!.t_s)[0]).toBe(
      behaviorF64(behavior, doc.position!.t_s)[0],
    );
  });

  it('declares no neural clock for behaviour alone', async () => {
    const { behavior } = await imp(
      [input('p.csv', 'position.csv'), input('c.csv', 'camera_timestamps.csv')],
      OPTIONS,
    );
    expect(behavior.doc.clocks.map((c) => c.kind)).toEqual(['camera']);
    expect(clockToNeural(behavior.doc, 'camera')).toEqual({ kind: 'unsynced' });
  });
});

describe('import refusals say what to do', () => {
  it('asks which clock epochs and markers were scored on, and records the answer', async () => {
    const { eventClock: _omitted, ...withoutClock } = OPTIONS;
    await expect(imp(threeChamber(), withoutClock)).rejects.toThrow(
      /which clock the epochs and markers/,
    );
    const { doc } = (await imp(threeChamber(), { ...OPTIONS, eventClock: 'camera' })).behavior;
    expect(doc.epochs.every((e) => e.clock === 'camera')).toBe(true);
    expect(doc.markers.every((m) => m.clock === 'camera')).toBe(true);
    // Files with no events need no answer.
    await expect(
      imp([input('p.csv', 'position.csv'), input('c.csv', 'camera_timestamps.csv')], withoutClock),
    ).resolves.toBeDefined();
  });

  it('takes a position from a labels file only when it has x and y, and reports a bad value in them', async () => {
    const noXy = { path: 'l.csv', text: 'frame,rear\n0,1\n1,0\n' };
    expect((await imp([noXy], OPTIONS)).behavior.doc.position).toBeNull();
    const bad = { path: 'l.csv', text: 'frame,x,y,rear\n0,1,abc,1\n' };
    await expect(imp([bad, input('c.csv', 'camera_timestamps.csv')], OPTIONS)).rejects.toThrow(
      /l\.csv: line 2.*not a number/,
    );
  });

  it('asks for the position units, never assumes them', async () => {
    await expect(imp(threeChamber(), { session: 's', created: T0 })).rejects.toThrow(
      /pixels \(px\) or centimetres \(cm\)/,
    );
  });

  it("asks which time-stamp file is the camera's when several are given", async () => {
    const list = [
      input('n/neural.csv', 'neural_timestamps.csv'),
      input('n/camera.csv', 'camera_timestamps.csv'),
      input('n/pos.csv', 'position.csv'),
    ];
    await expect(imp(list, OPTIONS)).rejects.toThrow(/say which is the behaviour camera's/);
    const { behavior, warnings } = await imp(list, {
      ...OPTIONS,
      cameraTimestamps: 'n/camera.csv',
    });
    expect(behavior.doc.sources.find((s) => s.role === 'behavior-timestamps')?.path).toBe(
      'n/camera.csv',
    );
    expect(warnings[0]).toMatch(/n\/neural\.csv/);
  });

  it('refuses a position file without the camera that numbers its frames', async () => {
    await expect(imp([input('p.csv', 'position.csv')], OPTIONS)).rejects.toThrow(/time stamps/);
  });

  it('refuses time stamps from another recording', async () => {
    const list = [
      input('c.csv', 'frame_labels_camera_timestamps.csv'),
      input('p.csv', 'position.csv'),
    ];
    // The position file has frames 0..399, the camera 0..519: fine. Swap in a shorter camera.
    const short: BehaviorFileInput = {
      path: 'c.csv',
      text: list[0].text.split('\n').slice(0, 50).join('\n'),
    };
    await expect(imp([short, list[1]], OPTIONS)).rejects.toThrow(
      /no time stamp \(the first is frame 49\)/,
    );
  });

  it('names a file no reader matches', async () => {
    await expect(imp([{ path: 'notes.csv', text: 'a,b\n1,2\n' }], OPTIONS)).rejects.toThrow(
      /notes\.csv: not a behaviour file/,
    );
  });

  it('names the line of a broken row', async () => {
    const bad = { path: 'e.csv', text: 'label,start_s,stop_s\nA,2,1\n' };
    await expect(imp([bad], OPTIONS)).rejects.toThrow(/e\.csv: line 2/);
    await expect(imp([bad], OPTIONS)).rejects.toThrow(BehaviorImportError);
  });

  it('refuses two files of a kind that holds one', async () => {
    const list = [input('a/pos.csv', 'position.csv'), input('b/pos.csv', 'drift_position.csv')];
    await expect(imp(list, OPTIONS)).rejects.toThrow(/Two position files/);
  });
});

/** An artifact with every part: pose of two keypoints, an arena with a zone, a fitted sync. */
async function full(): Promise<Behavior> {
  const n = 4;
  const k = 2;
  const xy = Float64Array.from({ length: n * k * 2 }, (_, i) => i / 2);
  xy[0] = Number.NaN;
  xy[1] = Number.NaN;
  return buildBehavior({
    session: 's',
    created: T0,
    camera: { frames: [0, 1, 2, 3], t_s: [0, 0.1, 0.2, 0.3], method: 'miniscope-timestamps' },
    position: {
      table: { frames: [0, 1, 2, 3], t_s: null, x: [1, 2, null, 4], y: [1, 2, null, 4], n_lost: 1 },
      units: 'px',
      provenance: importedProvenance('position-csv'),
    },
    pose: {
      keypoints: ['nose', 'tail_base'],
      skeleton: [[0, 1]],
      units: 'px',
      clock: 'camera',
      t_s: [0, 0.1, 0.2, 0.3],
      xy,
      confidence: Float64Array.from({ length: n * k }, () => 0.9),
      model: { name: 'resnet50', sha256: null, source: null },
      provenance: { ...importedProvenance('sleap-analysis'), causal: true },
    },
    sync: { method: 'ttl', offset_s: 0.25, scale: 1.0001, residual_s: 0.002, n_points: 40 },
    arena: {
      calibration: {
        method: 'scale',
        image_width_px: 640,
        image_height_px: 480,
        cm_per_px: 0.1,
        homography: null,
      },
      outline_cm: [
        [0, 0],
        [40, 0],
        [40, 40],
        [0, 40],
      ],
      version: 1,
    },
    zones: [
      {
        id: 'obj1',
        name: 'Object 1',
        kind: 'object',
        shape: 'circle',
        points_cm: [[10, 10]],
        radius_cm: 3,
        exclusive_group: null,
      },
    ],
    epochs: [
      {
        name: 'freezing',
        clock: 'camera',
        origin: 'auto',
        bouts: [{ label: 'freezing', start_s: 0.1, stop_s: 0.3, emit_s: 0.2 }],
        provenance: { ...importedProvenance('freezing'), causal: true },
      },
    ],
  });
}

describe('the artifact', () => {
  const sample = async () =>
    (await imp(threeChamber(), { ...OPTIONS, exclusiveEpochs: ['zones'] })).behavior;

  it('round-trips through its two files with its lost samples', async () => {
    const b = await sample();
    const read = await readBehavior(behaviorText(b), async () => b.npz);
    expect(read).toEqual({ ok: true, value: b });
    expect(behaviorF64(b, b.doc.position!.x_cm!).some(Number.isNaN)).toBe(true);
  });

  it('writes the same npz bytes for the same arrays', async () => {
    const [a, b] = await Promise.all([sample(), sample()]);
    expect(a.npz).toEqual(b.npz);
    expect(a.doc.arrays?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('round-trips pose, arena, zones, a sync and emit times', async () => {
    const b = await full();
    const read = await readBehavior(behaviorText(b), async () => b.npz);
    expect(read.ok && read.value.doc).toEqual(b.doc);
    expect(b.arrays.get(b.doc.pose!.xy)?.shape).toEqual([4, 1, 2, 2]);
    expect(clockToNeural(b.doc, 'camera')).toEqual({ kind: 'sync', sync: b.doc.sync[0] });
    expect(clockToNeural(b.doc, 'neural')).toEqual({ kind: 'identity' });
    expect(isNeuralClock(b.doc, 'neural')).toBe(true);
    expect(isNeuralClock(b.doc, 'camera')).toBe(false);
  });

  it('is valid against its schema and the schema rejects what breaks it', async () => {
    const { doc } = await sample();
    expect(validate(BEHAVIOR_SCHEMA, doc)).toEqual([]);
    const broken = structuredClone(doc) as unknown as Record<string, unknown>;
    delete broken.session;
    expect(validate(BEHAVIOR_SCHEMA, broken).map((e) => e.pointer)).toContain('/session');
    const kind = structuredClone(doc);
    (kind.clocks[0] as { kind: string }).kind = 'sundial';
    expect(validate(BEHAVIOR_SCHEMA, kind)[0].pointer).toBe('/clocks/0/kind');
    const ref = structuredClone(doc);
    (ref.position as unknown as { t_s: number }).t_s = 3;
    expect(validate(BEHAVIOR_SCHEMA, ref)[0].pointer).toBe('/position/t_s');
    const none = structuredClone(doc);
    none.individuals = [];
    expect(validate(BEHAVIOR_SCHEMA, none)[0].pointer).toBe('/individuals');
  });

  it('refuses another format, version 1 (saying to re-import), a newer one and malformed JSON', async () => {
    const b = await sample();
    const read = (d: unknown) => readBehavior(JSON.stringify(d), async () => b.npz);
    expect(await readBehavior('{', async () => null)).toMatchObject({ ok: false, reason: 'json' });
    expect(await readBehavior('[]', async () => null)).toMatchObject({
      ok: false,
      reason: 'invalid',
    });
    expect(await read({ ...b.doc, format: 'calab-run' })).toMatchObject({
      ok: false,
      reason: 'other-format',
    });
    const v1 = await read({ ...b.doc, version: 1 });
    expect(v1).toMatchObject({ ok: false, reason: 'older' });
    expect(!v1.ok && v1.error).toMatch(/reads version 2 only\. Import the session's behaviour/);
    expect(await read({ ...b.doc, version: 3 })).toMatchObject({ ok: false, reason: 'newer' });
    expect(await read({ ...b.doc, session: 5 })).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('refuses a missing or foreign arrays file', async () => {
    const b = await sample();
    const text = behaviorText(b);
    const missing = await readBehavior(text, async () => null);
    expect(!missing.ok && missing.error).toMatch(/calab-behavior\.npz is missing/);
    const foreign = await readBehavior(text, async () => (await full()).npz);
    expect(!foreign.ok && foreign.error).toMatch(/hash differs/);
    const asked: string[] = [];
    await readBehavior(text, async (f) => (asked.push(f), b.npz));
    expect(asked).toEqual(['calab-behavior.npz']);
    const escape = structuredClone(b.doc);
    escape.arrays!.file = '../other/calab-behavior.npz';
    const refused = await readBehavior(JSON.stringify(escape), async () => b.npz);
    expect(!refused.ok && refused.error).toMatch(/not a plain file name/);
  });

  it('catches what a schema cannot: references, lengths, order, partial loss, geometry, events', async () => {
    const b = await full();
    const doc = b.doc;
    const shorten = (c: Behavior, ref: string) => {
      const a = c.arrays.get(ref)!;
      (c.arrays as Map<string, BehaviorArray>).set(ref, {
        data: a.data.slice(1),
        shape: [a.shape[0] - 1, ...a.shape.slice(1)],
      });
    };
    const cases: [string, (c: Behavior) => void, RegExp][] = [
      ['length', (c) => shorten(c, doc.position!.x_px!), /position: arrays differ in length/],
      [
        'order',
        (c) => {
          const t = c.arrays.get(doc.position!.t_s)!.data;
          t[2] = t[1];
        },
        /position: times do not increase/,
      ],
      [
        'loss',
        (c) => (c.arrays.get(doc.position!.x_px!)!.data[0] = Number.NaN),
        /x_px and y_px are not lost together/,
      ],
      ['pair', (c) => (c.doc.position!.y_px = null), /x_px and y_px are not given together/],
      ['clock', (c) => (c.doc.position!.clock = 'wall'), /clock "wall" is not in clocks/],
      ['sync end', (c) => (c.doc.sync[0].to = 'daq'), /names an unknown clock/],
      ['sync scale', (c) => (c.doc.sync[0].scale = 0), /scale above 0/],
      [
        'two neural',
        (c) => c.doc.clocks.push({ id: 'n2', kind: 'neural', stream: null }),
        /more than one is neural/,
      ],
      ['ref', (c) => (c.doc.pose!.t_s = 'nope'), /array "nope" is missing/],
      ['pose shape', (c) => c.doc.individuals.push('rival'), /pose: xy must have shape/],
      ['skeleton', (c) => (c.doc.pose!.skeleton = [[0, 5]]), /skeleton edge/],
      ['zone', (c) => (c.doc.zones[0].radius_cm = null), /zone "obj1"/],
      ['no arena', (c) => (c.doc.arena = null), /zones: given without an arena/],
      [
        'calibration',
        (c) => (c.doc.arena!.calibration.cm_per_px = null),
        /scale calibration needs cm_per_px/,
      ],
      ['emit', (c) => (c.doc.epochs[0].bouts[0].emit_s = 0), /emitted before its onset/],
      ['epoch', (c) => (c.doc.epochs[0].bouts[0].stop_s = 0), /stops before it starts/],
      [
        'names',
        (c) => c.doc.epochs.push(structuredClone(c.doc.epochs[0])),
        /epochs: two share a name/,
      ],
    ];
    for (const [name, mutate, message] of cases) {
      const c = copy(b);
      mutate(c);
      expect(behaviorProblems(c).join('; '), name).toMatch(message);
      expect(() => behaviorText(c), name).toThrow(/Refusing to write/);
    }
    const h = copy(await sample());
    shorten(h, h.doc.head_orientation!.qw);
    expect(behaviorProblems(h).join()).toMatch(/head_orientation: arrays differ/);
    const labels = (
      await imp(
        [input('c.csv', 'frame_labels_camera_timestamps.csv'), input('l.csv', 'frame_labels.csv')],
        OPTIONS,
      )
    ).behavior;
    labels.doc.frame_labels!.columns[0].values[0] = 7;
    expect(behaviorProblems(labels).join()).toMatch(
      /binary column holds a value other than 0 and 1/,
    );
  });

  it('catches duplicate or self-mapping syncs, absent or mistyped arrays and series that disagree', async () => {
    const b = await full();
    const doc = b.doc;
    const cases: [string, (c: Behavior) => void, RegExp][] = [
      ['self sync', (c) => (c.doc.sync[0].to = c.doc.sync[0].from), /maps a clock onto itself/],
      ['sync twice', (c) => c.doc.sync.push({ ...c.doc.sync[0] }), /given twice/],
      [
        'absent',
        (c) => (c.arrays as Map<string, BehaviorArray>).delete(doc.position!.t_s),
        /is not in the npz/,
      ],
      [
        'dtype',
        (c) =>
          (c.arrays as Map<string, BehaviorArray>).set(doc.position!.t_s, {
            data: new Int32Array(c.arrays.get(doc.position!.t_s)!.data.length),
            shape: c.arrays.get(doc.position!.t_s)!.shape,
          }),
        /must be <f8 with 1 axes/,
      ],
      ['individual', (c) => (c.doc.position!.individual = 9), /individual 9 is not in individuals/],
      [
        'camera order',
        (c) => {
          const t = c.arrays.get(c.doc.camera!.t_s)!.data;
          t[2] = t[1];
        },
        /camera: times do not increase/,
      ],
      [
        'pose order',
        (c) => {
          const t = c.arrays.get(c.doc.pose!.t_s)!.data;
          t[2] = t[1];
        },
        /pose: times do not increase/,
      ],
      [
        'homography',
        (c) => {
          const cal = c.doc.arena!.calibration;
          cal.method = 'homography';
          cal.homography = null;
        },
        /homography calibration needs the homography/,
      ],
    ];
    for (const [name, mutate, message] of cases) {
      const c = copy(b);
      mutate(c);
      expect(behaviorProblems(c).join('; '), name).toMatch(message);
    }
    const frames = copy(b);
    if (frames.doc.position!.frames !== null) {
      (frames.arrays as Map<string, BehaviorArray>).set(frames.doc.position!.frames, {
        data: new Int32Array(1),
        shape: [1],
      });
      expect(behaviorProblems(frames).join('; ')).toMatch(/position: arrays differ in length/);
    }
  });

  it('catches marker and frame-label disagreements and head-orientation times', async () => {
    const b = copy(await sample());
    const marker = copy(b);
    marker.doc.markers[0].events[0].emit_s = marker.doc.markers[0].events[0].time_s - 1;
    expect(behaviorProblems(marker).join()).toMatch(/a marker is emitted before its onset/);
    const t = copy(b).arrays.get(b.doc.head_orientation!.t_s)!.data;
    t[2] = t[1];
    const head = copy(b);
    (head.arrays as Map<string, BehaviorArray>).set(b.doc.head_orientation!.t_s, {
      data: t,
      shape: [t.length],
    });
    expect(behaviorProblems(head).join()).toMatch(/head_orientation: times do not increase/);
    const labels = (
      await imp(
        [input('c.csv', 'frame_labels_camera_timestamps.csv'), input('l.csv', 'frame_labels.csv')],
        OPTIONS,
      )
    ).behavior;
    const short = copy(labels);
    short.doc.frame_labels!.columns[0].values.pop();
    expect(behaviorProblems(short).join()).toMatch(/values for \d+ frames/);
    const unordered = copy(labels);
    unordered.doc.frame_labels!.frames.reverse();
    expect(behaviorProblems(unordered).join()).toMatch(/frame_labels: frames do not increase/);
  });

  it('refuses a file with no version, a broken arrays file and an inconsistent document', async () => {
    const b = await sample();
    const read = (d: unknown, npz = b.npz) => readBehavior(JSON.stringify(d), async () => npz);
    const { version: _version, ...noVersion } = b.doc;
    expect(await read(noVersion)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await read({ ...b.doc, version: 2.5 })).toMatchObject({
      ok: false,
      reason: 'invalid',
    });
    const junk = new Uint8Array(64).fill(7);
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', junk)))
      .map((x) => x.toString(16).padStart(2, '0'))
      .join('');
    const broken = await read({ ...b.doc, arrays: { ...b.doc.arrays, sha256: hash } }, junk);
    expect(broken).toMatchObject({ ok: false, reason: 'invalid' });
    expect(!broken.ok && broken.error).toMatch(/calab-behavior\.npz \(/);
    const clock = structuredClone(b.doc);
    clock.position!.clock = 'wall';
    const inconsistent = await read(clock);
    expect(!inconsistent.ok && inconsistent.error).toMatch(/clock "wall" is not in clocks/);
  });

  it('refuses to write a document its schema rejects', async () => {
    const b = copy(await sample());
    (b.doc as unknown as { session: number }).session = 5;
    expect(() => behaviorText(b)).toThrow(/Refusing to write/);
  });

  it('refuses position frames it cannot place in time and malformed CSV', async () => {
    const position = input('s/position.csv', 'position.csv');
    await expect(imp([position], OPTIONS)).rejects.toThrow(/time stamps/);
    const other = {
      path: 's/timeStamps.csv',
      text: 'Frame Number,Time Stamp (ms),Buffer Index\n0,0,0\n1,33,0\n',
    };
    await expect(imp([other, position], OPTIONS)).rejects.toThrow(/no time stamp/);
    await expect(
      imp([{ path: 's/position.csv', text: 'frame,x,y\n0,abc,1\n' }], OPTIONS),
    ).rejects.toThrow(BehaviorImportError);
  });

  it('refuses an npz array the manifest does not list', async () => {
    const b = copy(await full());
    (b.arrays as Map<string, BehaviorArray>).set('extra', {
      data: new Float64Array(1),
      shape: [1],
    });
    expect(behaviorProblems(b).join()).toMatch(/the npz and the manifest differ/);
  });

  it('builds with nothing: an empty artifact is valid and has no arrays file', async () => {
    const b = await buildBehavior({ session: 's', created: T0 });
    expect(b.doc).toMatchObject({
      camera: null,
      position: null,
      arrays: null,
      clocks: [],
      epochs: [],
      frame_labels: null,
    });
    expect(b.npz).toBeNull();
    expect((await readBehavior(behaviorText(b), async () => null)).ok).toBe(true);
  });
});

describe('registering the files on the session', () => {
  it('adds the sources, replaces the same path and role, and keeps the rest', async () => {
    const project = threeSessionProject();
    const session = project.sessions[0];
    const { doc } = (await importBehavior(threeChamber(), OPTIONS)).behavior;
    const once = registerBehaviorFiles(project, session.id, doc.sources, null, T0);
    const twice = registerBehaviorFiles(
      once,
      session.id,
      doc.sources,
      null,
      new Date(T0.getTime() + 5000),
    );
    const added = twice.sessions[0].files.filter((f) =>
      f.path.startsWith('2026_11_10/09_00_00/annotations'),
    );
    expect(added).toHaveLength(3);
    expect(twice.sessions[0].files).toHaveLength(session.files.length + doc.sources.length);
    // The earlier tracking file the project already had stays.
    expect(twice.sessions[0].files.some((f) => f.format === 'deeplabcut-csv')).toBe(true);
    expect(added.every((f) => f.added === '2026-11-28T09:10:07.000Z')).toBe(true);
    expect(twice.sessions[1]).toEqual(project.sessions[1]);
    expect(project.sessions[0].files).toHaveLength(session.files.length);
  });

  it('refuses an unknown session', () => {
    expect(() => registerBehaviorFiles(threeSessionProject(), 'nope', [], null, T0)).toThrow(
      /no session "nope"/,
    );
  });
});
