import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BehaviorFile } from '../generated/files';
import {
  BEHAVIOR_SCHEMA,
  BehaviorImportError,
  behaviorProblems,
  behaviorText,
  buildBehavior,
  importBehavior,
  readBehaviorText,
  registerBehaviorFiles,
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

describe('importing the example sessions', () => {
  it('normalises Miniscope files and the lab CSVs into one artifact', () => {
    const { doc, warnings } = importBehavior(threeChamber(), {
      ...OPTIONS,
      exclusiveEpochs: ['zones'],
    });
    expect(warnings).toEqual([]);
    expect(doc.format).toBe('calab-behavior');
    expect(doc.session).toBe('2026_11_10/09_00_00');
    expect(doc.camera?.frames).toHaveLength(400);
    expect(doc.position?.units).toBe('cm');
    expect(doc.position?.clock).toBe('camera');
    expect(doc.position?.x).toHaveLength(400);
    // The position rows are placed in time by the camera's frame numbers: frame 1 is 2 ms.
    expect(doc.position?.t_s.slice(0, 2)).toEqual([-0.017, 0.002]);
    expect(doc.position?.x[2]).toBeNull();
    expect(doc.head_orientation?.clock).toBe('neural');
    expect(doc.epochs.map((e) => [e.name, e.exclusive, e.clock])).toEqual([
      ['zones', true, 'neural'],
      ['investigation', false, 'neural'],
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
    expect(behaviorProblems(doc)).toEqual([]);
  });

  it('leaves a frame the labels file lacks unscored and takes the position from the same file', () => {
    // The labels file has no row for frame 472; the camera still has its time stamp.
    const { doc } = importBehavior(
      [
        input('s/cam.csv', 'frame_labels_camera_timestamps.csv'),
        input('s/labels.csv', 'frame_labels.csv'),
      ],
      OPTIONS,
    );
    expect(doc.frame_labels?.frames).not.toContain(472);
    expect(doc.frame_labels?.columns.map((c) => c.name)).toEqual([
      'grooming',
      'rearing',
      'behavior',
    ]);
    // The labels file also gives the position, and is registered once for it.
    expect(doc.position?.frames).toEqual(doc.frame_labels?.frames);
    expect(doc.sources.filter((s) => s.path === 's/labels.csv').map((s) => s.role)).toEqual([
      'behavior-position',
      'behavior-frame-labels',
    ]);
  });

  it("applies a drifting camera as it is: the clock is the artifact's, not a correction", () => {
    const { doc } = importBehavior(
      [input('d/cam.csv', 'drift_camera_timestamps.csv'), input('d/pos.csv', 'drift_position.csv')],
      OPTIONS,
    );
    expect(doc.position?.clock).toBe('camera');
    expect(doc.camera?.t_s[0]).toBe(doc.position?.t_s[0]);
  });
});

describe('import refusals say what to do', () => {
  it('asks which clock epochs and markers were scored on, and records the answer', () => {
    const { eventClock: _omitted, ...withoutClock } = OPTIONS;
    expect(() => importBehavior(threeChamber(), withoutClock)).toThrow(
      /which clock the epochs and markers/,
    );
    const { doc } = importBehavior(threeChamber(), { ...OPTIONS, eventClock: 'camera' });
    expect(doc.epochs.every((e) => e.clock === 'camera')).toBe(true);
    expect(doc.markers.every((m) => m.clock === 'camera')).toBe(true);
    // Files with no events need no answer.
    expect(() =>
      importBehavior(
        [input('p.csv', 'position.csv'), input('c.csv', 'camera_timestamps.csv')],
        withoutClock,
      ),
    ).not.toThrow();
  });

  it('takes a position from a labels file only when it has x and y, and reports a bad value in them', () => {
    const noXy = { path: 'l.csv', text: 'frame,rear\n0,1\n1,0\n' };
    expect(importBehavior([noXy], OPTIONS).doc.position).toBeNull();
    const bad = { path: 'l.csv', text: 'frame,x,y,rear\n0,1,abc,1\n' };
    expect(() => importBehavior([bad, input('c.csv', 'camera_timestamps.csv')], OPTIONS)).toThrow(
      /l\.csv: line 2.*not a number/,
    );
  });

  it('asks for the position units, never assumes them', () => {
    expect(() => importBehavior(threeChamber(), { session: 's', created: T0 })).toThrow(
      /pixels \(px\) or centimetres \(cm\)/,
    );
  });

  it("asks which time-stamp file is the camera's when several are given", () => {
    const files = [
      input('n/neural.csv', 'neural_timestamps.csv'),
      input('n/camera.csv', 'camera_timestamps.csv'),
      input('n/pos.csv', 'position.csv'),
    ];
    expect(() => importBehavior(files, OPTIONS)).toThrow(/say which is the behaviour camera's/);
    const { doc, warnings } = importBehavior(files, {
      ...OPTIONS,
      cameraTimestamps: 'n/camera.csv',
    });
    expect(doc.sources.find((s) => s.role === 'behavior-timestamps')?.path).toBe('n/camera.csv');
    expect(warnings[0]).toMatch(/n\/neural\.csv/);
  });

  it('refuses a position file without the camera that numbers its frames', () => {
    expect(() => importBehavior([input('p.csv', 'position.csv')], OPTIONS)).toThrow(/time stamps/);
  });

  it('refuses time stamps from another recording', () => {
    const files = [
      input('c.csv', 'frame_labels_camera_timestamps.csv'),
      input('p.csv', 'position.csv'),
    ];
    // The position file has frames 0..399, the camera 0..519: fine. Swap in a shorter camera.
    const short: BehaviorFileInput = {
      path: 'c.csv',
      text: files[0].text.split('\n').slice(0, 50).join('\n'),
    };
    expect(() => importBehavior([short, files[1]], OPTIONS)).toThrow(
      /no time stamp \(the first is frame 49\)/,
    );
  });

  it('names a file no reader matches', () => {
    expect(() => importBehavior([{ path: 'notes.csv', text: 'a,b\n1,2\n' }], OPTIONS)).toThrow(
      /notes\.csv: not a behaviour file/,
    );
  });

  it('names the line of a broken row', () => {
    const bad = { path: 'e.csv', text: 'label,start_s,stop_s\nA,2,1\n' };
    expect(() => importBehavior([bad], OPTIONS)).toThrow(/e\.csv: line 2/);
    expect(() => importBehavior([bad], OPTIONS)).toThrow(BehaviorImportError);
  });

  it('refuses two files of a kind that holds one', () => {
    const files = [input('a/pos.csv', 'position.csv'), input('b/pos.csv', 'drift_position.csv')];
    expect(() => importBehavior(files, OPTIONS)).toThrow(/Two position files/);
  });
});

describe('the artifact', () => {
  const sample = (): BehaviorFile =>
    importBehavior(threeChamber(), { ...OPTIONS, exclusiveEpochs: ['zones'] }).doc;

  it('round-trips through text with its lost samples', () => {
    const doc = sample();
    const read = readBehaviorText(behaviorText(doc));
    expect(read).toEqual({ ok: true, value: doc });
    expect(doc.position?.x.includes(null)).toBe(true);
  });

  it('is valid against its schema and the schema rejects what breaks it', () => {
    const doc = sample();
    expect(validate(BEHAVIOR_SCHEMA, doc)).toEqual([]);
    const broken = structuredClone(doc) as unknown as Record<string, unknown>;
    delete broken.session;
    expect(validate(BEHAVIOR_SCHEMA, broken).map((e) => e.pointer)).toContain('/session');
    const units = structuredClone(doc);
    (units.position as { units: string }).units = 'mm';
    expect(validate(BEHAVIOR_SCHEMA, units)[0].pointer).toBe('/position/units');
    const clock = structuredClone(doc);
    clock.epochs[0].clock = 'wall' as never;
    expect(validate(BEHAVIOR_SCHEMA, clock)[0].pointer).toBe('/epochs/0/clock');
    const text = structuredClone(doc);
    (text.position!.t_s as unknown[])[3] = 'x';
    expect(validate(BEHAVIOR_SCHEMA, text)[0].pointer).toBe('/position/t_s/3');
  });

  it('refuses another format, another version and malformed JSON, naming why', () => {
    const doc = sample();
    expect(readBehaviorText('{')).toMatchObject({ ok: false, reason: 'json' });
    expect(readBehaviorText('[]')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(readBehaviorText(JSON.stringify({ ...doc, format: 'calab-run' }))).toMatchObject({
      ok: false,
      reason: 'other-format',
    });
    expect(readBehaviorText(JSON.stringify({ ...doc, version: 0 }))).toMatchObject({
      ok: false,
      reason: 'older',
    });
    expect(readBehaviorText(JSON.stringify({ ...doc, version: 2 }))).toMatchObject({
      ok: false,
      reason: 'newer',
    });
    expect(readBehaviorText(JSON.stringify({ ...doc, session: 5 }))).toMatchObject({
      ok: false,
      reason: 'invalid',
    });
  });

  it('catches what a schema cannot: lengths, order, partial loss, epochs, binary values', () => {
    const doc = sample();
    const cases: [string, (d: BehaviorFile) => void, RegExp][] = [
      ['length', (d) => d.position!.x.pop(), /position: arrays differ in length/],
      [
        'order',
        (d) => (d.position!.t_s[5] = d.position!.t_s[4]),
        /position: times do not increase/,
      ],
      ['loss', (d) => (d.position!.x[0] = null), /x and y are not lost together/],
      [
        'epoch',
        (d) => (d.epochs[0].bouts[0].stop_s = d.epochs[0].bouts[0].start_s - 1),
        /stops before it starts/,
      ],
      ['names', (d) => (d.epochs[1].name = d.epochs[0].name), /two sets share a name/],
      ['head', (d) => d.head_orientation!.qw.pop(), /head_orientation: arrays differ/],
    ];
    for (const [, mutate, message] of cases) {
      const d = structuredClone(doc);
      mutate(d);
      expect(behaviorProblems(d).join('; ')).toMatch(message);
      expect(readBehaviorText(JSON.stringify(d))).toMatchObject({ ok: false, reason: 'invalid' });
      expect(() => behaviorText(d)).toThrow(/Refusing to write/);
    }
    const labels = importBehavior(
      [input('c.csv', 'frame_labels_camera_timestamps.csv'), input('l.csv', 'frame_labels.csv')],
      OPTIONS,
    ).doc;
    labels.frame_labels!.columns[0].values[0] = 7;
    expect(behaviorProblems(labels).join()).toMatch(
      /binary column holds a value other than 0 and 1/,
    );
  });

  it('builds with nothing: an empty artifact is valid', () => {
    const doc = buildBehavior({ session: 's', created: T0 });
    expect(doc).toMatchObject({ camera: null, position: null, epochs: [], frame_labels: null });
    expect(readBehaviorText(behaviorText(doc)).ok).toBe(true);
  });
});

describe('registering the files on the session', () => {
  it('adds the sources, replaces the same path and role, and keeps the rest', () => {
    const project = threeSessionProject();
    const session = project.sessions[0];
    const { doc } = importBehavior(threeChamber(), OPTIONS);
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
