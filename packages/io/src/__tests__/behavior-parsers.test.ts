import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BEHAVIOR_FORMATS,
  BEHAVIOR_ROLES,
  detectBehaviorFormat,
  parseEpochsCsv,
  parseFrameLabels,
  parseHeadOrientation,
  parseMarkersCsv,
  parseMiniscopeTimestamps,
  parsePositionCsv,
  sha256Hex,
  type BehaviorFormat,
  type PositionTable,
} from '../index.ts';

/** A behaviour fixture: real rows of the lab's example sessions (`__fixtures__/behavior`). */
const fixture = (name: string) =>
  readFileSync(join(__dirname, '..', '__fixtures__', 'behavior', name), 'utf8');

/** The reader each fixture is for; every file must load with its reader and be detected by header. */
const FILES: [string, BehaviorFormat][] = [
  ['camera_timestamps.csv', 'miniscope-timestamps'],
  ['neural_timestamps.csv', 'miniscope-timestamps'],
  ['drift_camera_timestamps.csv', 'miniscope-timestamps'],
  ['frame_labels_camera_timestamps.csv', 'miniscope-timestamps'],
  ['head_orientation.csv', 'miniscope-head-orientation'],
  ['position.csv', 'position-csv'],
  ['drift_position.csv', 'position-csv'],
  ['zones.csv', 'epochs-csv'],
  ['investigation.csv', 'epochs-csv'],
  ['social.csv', 'epochs-csv'],
  ['fear.csv', 'epochs-csv'],
  ['markers.csv', 'markers-csv'],
  ['frame_labels.csv', 'frame-labels-csv'],
];

const READERS = {
  'miniscope-timestamps': parseMiniscopeTimestamps,
  'miniscope-head-orientation': parseHeadOrientation,
  'position-csv': parsePositionCsv,
  'epochs-csv': parseEpochsCsv,
  'markers-csv': parseMarkersCsv,
  'frame-labels-csv': parseFrameLabels,
} satisfies Record<BehaviorFormat, (text: string) => unknown>;

describe('every example file loads', () => {
  it.each(FILES)('%s is detected by its header and read by its reader', (name, format) => {
    const text = fixture(name);
    expect(detectBehaviorFormat(text)).toBe(format);
    expect(() => READERS[format](text)).not.toThrow();
  });

  it('knows a role for every reader', () => {
    expect(Object.keys(BEHAVIOR_ROLES).sort()).toEqual([...BEHAVIOR_FORMATS].sort());
  });

  it('is not fooled by a file name: the header decides', () => {
    expect(detectBehaviorFormat('label,time_s\ntone,1\n')).toBe('markers-csv');
    expect(detectBehaviorFormat('a,b\n1,2\n')).toBeNull();
    expect(detectBehaviorFormat('')).toBeNull();
    expect(detectBehaviorFormat('time_s,x,y\n1,2,3\n')).toBe('position-csv');
    expect(detectBehaviorFormat('frame,x,y,rear\n1,2,3,0\n')).toBe('frame-labels-csv');
  });
});

describe('Miniscope time stamps', () => {
  it('are seconds on the DAQ clock, not shifted, with their frame numbers', () => {
    const t = parseMiniscopeTimestamps(fixture('camera_timestamps.csv'));
    expect(t.frames.slice(0, 3)).toEqual([0, 1, 2]);
    expect(t.t_s.slice(0, 3)).toEqual([-0.017, 0.002, 0.021]);
    expect(t.frames).toHaveLength(400);
  });

  it('accept the columns in another order and refuse a clock that runs backwards', () => {
    const t = parseMiniscopeTimestamps(
      'Time Stamp (ms),Buffer Index,Frame Number\n10,0,7\n43,0,8\n',
    );
    expect(t).toEqual({ frames: [7, 8], t_s: [0.01, 0.043] });
    expect(() => parseMiniscopeTimestamps('Frame Number,Time Stamp (ms)\n0,5\n1,4\n')).toThrow(
      /line 3.*increase/,
    );
  });
});

describe('head orientation', () => {
  it('is a quaternion per sample on the miniscope clock', () => {
    const h = parseHeadOrientation(fixture('head_orientation.csv'));
    expect(h.t_s.slice(0, 2)).toEqual([-0.022, 0.011]);
    expect(h.qw[0]).toBe(0.999943);
    expect(h.qz[1]).toBe(0.00342);
    for (let i = 0; i < h.t_s.length; i++) {
      const n = Math.hypot(h.qw[i], h.qx[i], h.qy[i], h.qz[i]);
      expect(n).toBeCloseTo(1, 4);
    }
  });
});

describe('position', () => {
  it('reads the lab marker for a lost frame as missing', () => {
    const p = parsePositionCsv(fixture('position.csv'));
    expect(p.frames?.slice(0, 5)).toEqual([0, 1, 2, 3, 4]);
    expect(p.x[0]).toBe(30.0007);
    expect(p.x[2]).toBeNull();
    expect(p.y[2]).toBeNull();
    expect(p.n_lost).toBeGreaterThan(0);
    expect(p.x.filter((v) => v === null)).toHaveLength(p.n_lost);
  });

  /** The file text of a table, with the lab's marker for lost rows. */
  const toCsv = (p: PositionTable) =>
    `frame,x,y\n${(p.frames ?? []).map((f, i) => `${f},${p.x[i] ?? -1},${p.y[i] ?? -1}`).join('\n')}\n`;

  it('round-trips through text', () => {
    for (const name of ['position.csv', 'drift_position.csv']) {
      const p = parsePositionCsv(fixture(name));
      expect(parsePositionCsv(toCsv(p))).toEqual(p);
    }
  });
});

describe('epochs and markers', () => {
  it('keep the planted problems of the examples: overlap, a 20 ms epoch, one past the session', () => {
    const social = parseEpochsCsv(fixture('social.csv'));
    expect(social.length).toBe(58);
    expect(social.some((e) => e.stop_s - e.start_s < 0.05)).toBe(true);
    expect(Math.max(...social.map((e) => e.stop_s))).toBeGreaterThan(600);
    const byLabel = social.filter((e) => e.label === 'sniff_face');
    expect(byLabel.length).toBeGreaterThan(1);
  });

  it('round-trip through text', () => {
    const e = parseEpochsCsv(fixture('zones.csv'));
    const text = `label,start_s,stop_s\n${e.map((r) => `${r.label},${r.start_s},${r.stop_s}`).join('\n')}\n`;
    expect(parseEpochsCsv(text)).toEqual(e);
    const m = parseMarkersCsv(fixture('markers.csv'));
    expect(m.map((x) => x.label)).toContain('shock');
    const mtext = `label,time_s\n${m.map((r) => `${r.label},${r.time_s}`).join('\n')}\n`;
    expect(parseMarkersCsv(mtext)).toEqual(m);
  });
});

describe('frame labels', () => {
  it('leave absent frames unscored and blank values missing', () => {
    const l = parseFrameLabels(fixture('frame_labels.csv'));
    expect(l.frames).not.toContain(472);
    expect(l.frames).toContain(471);
    expect(l.frames).toContain(473);
    const by = Object.fromEntries(l.columns.map((c) => [c.name, c]));
    expect(by.grooming.kind).toBe('binary');
    expect(by.rearing.values.every((v) => v === null || v === 0 || v === 1)).toBe(true);
    expect(by.behavior.kind).toBe('categorical');
    expect(by.behavior.values[0]).toBeNull();
    expect(l.columns.map((c) => c.name)).toEqual(['grooming', 'rearing', 'behavior']);
  });
});

describe('sha256Hex', () => {
  it('matches the known digest of "abc"', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
