import { describe, expect, it } from 'vitest';
import {
  describeSettings,
  findCabanaSessions,
  matchSlot,
  settingsFromConfig,
} from '../cabana-folder.ts';

/** A folder as paths and the text of its YAML files. */
function folder(files: Record<string, string>) {
  const paths = Object.keys(files).map((path) => ({ path }));
  const readText = async (p: string) => {
    if (!(p in files)) throw new Error(`no ${p}`);
    return files[p];
  };
  return findCabanaSessions(paths, readText);
}

const OPEN_FIELD = `
neural:
  file: neural_deconvolved.npy
  kind: deconvolved
  timestamps: neural_timestamps.csv
  alternatives: {denoised: neural_denoised.npy}
behavior:
  timestamps: behavior_timestamps.csv
  position: {file: position.csv, units: cm}
  epochs:
    zones: {file: zone_annotations.csv, exclusive: true}
arena:
  size: [40, 40]
  units: cm
  zones:
    center: [10, 10, 30, 30]
`;

describe('CaBaNA session folders', () => {
  it('reads a session config and matches the files it leaves out by name', async () => {
    const [s, ...rest] = await folder({
      'config.yaml': OPEN_FIELD,
      'neural_deconvolved.npy': '',
      'neural_denoised.npy': '',
      'neural_timestamps.csv': '',
      'behavior_timestamps.csv': '',
      'position.csv': '',
      'zone_annotations.csv': '',
      'footprints.npy': '',
      'arena_video.mp4': '',
    });
    expect(rest).toEqual([]);
    expect(s).toMatchObject({
      id: '.',
      config: 'config.yaml',
      project: false,
      neural: {
        path: 'neural_deconvolved.npy',
        orientation: 'cells_x_frames',
        kind: 'deconvolved',
        timestamps: 'neural_timestamps.csv',
        fs: null,
      },
      footprints: 'footprints.npy',
      behavior: {
        timestamps: 'behavior_timestamps.csv',
        position: { path: 'position.csv', units: 'cm' },
        epochs: [{ name: 'zones', path: 'zone_annotations.csv', exclusive: true }],
        markers: [],
        frameLabels: null,
      },
      settings: { preprocess: { arena: { width_cm: 40, height_cm: 40 } } },
    });
    expect(s.notes.join(' ')).toMatch(/alternatives \(denoised\)/);
    expect(s.notes.join(' ')).toMatch(/zones and enclosures/);
  });

  it('prefers a real session config over a YAML of notes, with its name and bout settings', async () => {
    const [s] = await folder({
      'hipp/config.yaml': 'session: F1647\npx_per_cm: 12.1\n',
      'hipp/session.yaml': `name: F1647_T2
neural: {file: neural_deconvolved.npy, timestamps: neural_timestamps.csv, orientation: frames_x_cells}
behavior:
  timestamps: behavior_timestamps.csv
  head_orientation: {file: headOrientation.csv}
  epochs:
    investigation: {file: investigation_annotations.csv, exclusive: false, merge_gap_s: 0.5, min_duration_s: 0.5}
`,
      'hipp/neural_deconvolved.npy': '',
      'hipp/neural_deconvolved_filtered.npy': '',
      'hipp/neural_timestamps.csv': '',
      'hipp/behavior_timestamps.csv': '',
      'hipp/headOrientation.csv': '',
      'hipp/investigation_annotations.csv': '',
      'hipp/trials.csv': '',
    });
    expect(s).toMatchObject({
      id: 'hipp',
      label: 'F1647_T2',
      config: 'hipp/session.yaml',
      neural: { path: 'hipp/neural_deconvolved.npy', orientation: 'frames_x_cells' },
      behavior: {
        epochs: [{ name: 'investigation', exclusive: false }],
      },
      settings: { preprocess: { bouts: { merge_gap_s: 0.5, min_bout_s: 0.5 } } },
    });
    expect(s.notes.join(' ')).toMatch(/behavior.head_orientation is not read/);
  });

  it('notes epoch files that set different bout cleanup', async () => {
    const [s] = await folder({
      'x/config.yaml': `neural: {file: neural_deconvolved.npy, fs: 30}
behavior:
  epochs:
    a: {file: a.csv, merge_gap_s: 0.5}
    b: {file: b.csv, merge_gap_s: 1}
`,
      'x/neural_deconvolved.npy': '',
      'x/a.csv': '',
      'x/b.csv': '',
    });
    expect(s.settings).toEqual({});
    expect(s.notes.join(' ')).toMatch(/set different merge_gap_s or min_duration_s/);
  });

  it('takes time markers by name and a frame-label file named as position for both', async () => {
    const sessions = await folder({
      'tone/config.yaml': `neural: {file: neural_deconvolved.npy, timestamps: neural_timestamps.csv}
behavior:
  timestamps: behavior_timestamps.csv
  epochs:
    behavior: {file: behavior_annotations.csv}
`,
      'tone/neural_deconvolved.npy': '',
      'tone/neural_timestamps.csv': '',
      'tone/behavior_timestamps.csv': '',
      'tone/behavior_annotations.csv': '',
      'tone/time_markers.csv': '',
      'labels/config.yaml': `neural: {file: neural_deconvolved.npy, timestamps: neural_timestamps.csv}
behavior:
  timestamps: behavior_timestamps.csv
  position: {file: frame_labels.csv, units: cm}
`,
      'labels/neural_deconvolved.npy': '',
      'labels/neural_timestamps.csv': '',
      'labels/behavior_timestamps.csv': '',
      'labels/frame_labels.csv': '',
    });
    const [labels, tone] = sessions;
    expect(tone.behavior.markers).toEqual([
      { name: 'time_markers', path: 'tone/time_markers.csv' },
    ]);
    expect(tone.behavior.epochs).toMatchObject([{ name: 'behavior', exclusive: false }]);
    expect(labels.behavior.position).toEqual({
      path: 'labels/frame_labels.csv',
      units: 'cm',
      lostValue: -1,
    });
    expect(labels.behavior.frameLabels).toBe('labels/frame_labels.csv');
  });

  it('matches a folder without a config by file names', async () => {
    const [s] = await folder({
      'a/neural_deconvolved.npy': '',
      'a/neural_timestamps.csv': '',
      'a/behavior_timestamps.csv': '',
      'a/position.csv': '',
      'a/zone_annotations.csv': '',
      'b/notes.txt': '',
    });
    expect(s).toMatchObject({
      id: 'a',
      config: null,
      behavior: {
        position: { path: 'a/position.csv', units: 'cm' },
        epochs: [{ name: 'zone_annotations', exclusive: true }],
      },
    });
    expect(s.notes.join(' ')).toMatch(/read as cm/);
  });

  it('finds nothing in a cala animal folder', async () => {
    expect(
      await folder({
        'calab-project/calab-project.json': '{}',
        'session1/timeStamps.csv': '',
        'session1/position.csv': '',
      }),
    ).toEqual([]);
  });

  it('says when the config names a file the folder does not hold', async () => {
    const [s] = await folder({ 'config.yaml': OPEN_FIELD, 'neural_timestamps.csv': '' });
    expect(s.neural).toBeNull();
    expect(s.notes.join(' ')).toMatch(/neural_deconvolved.npy is not in the folder/);
  });
});

describe('CaBaNA project folders', () => {
  it('reads the data project.yaml lists, and says what it does not read', async () => {
    const sessions = await folder({
      'proj/project.yaml': `id: p-1
name: Open field day 1
data:
  - {slot: neural_deconvolved, path: /Users/x/rec/neural_deconvolved.npy, copied: data/neural_deconvolved-neural_deconvolved.npy}
  - {slot: neural_timestamps, path: /Users/x/rec/neural_timestamps.csv}
  - {slot: behavior_timestamps, path: /Users/x/rec/behavior_timestamps.csv}
`,
      'proj/experiment.yaml': `neural: {file: neural_deconvolved.npy, timestamps: neural_timestamps.csv}
behavior: {timestamps: behavior_timestamps.csv, position: {max_gap_s: 0.3}}
`,
      'proj/processing.yaml': `qc:
  rejected_cells: [3]
  position_jumps: {exclude_frames: [120, 121], kept_frames: [400]}
  reviewed: [position, cells]
  continued_without_fixing: [annotations]
  limits: {lostPct: 5, jumpPct: 0.02, minBoutS: 0.25, max_speed_cm_s: 50}
`,
      'proj/analysis.yaml': '{}',
      'proj/data/neural_deconvolved-neural_deconvolved.npy': '',
      'proj/neural_timestamps.csv': '',
      'proj/runs/r1/run.yaml': '',
    });
    expect(sessions).toHaveLength(1);
    const [s] = sessions;
    expect(s).toMatchObject({
      id: 'proj',
      label: 'Open field day 1',
      project: true,
      config: 'proj/experiment.yaml',
      neural: {
        path: 'proj/data/neural_deconvolved-neural_deconvolved.npy',
        timestamps: 'proj/neural_timestamps.csv',
      },
      behavior: { timestamps: null },
    });
    const notes = s.notes.join(' ');
    expect(notes).toMatch(/behavior_timestamps.csv is outside the folder/);
    expect(notes).toMatch(/rejected cells are not applied/);
    expect(notes).toMatch(/limits not used here: minBoutS/);
    expect(s.settings).toEqual({
      preprocess: { tracking: { max_gap_s: 0.3, exclude_frames: [120, 121] } },
      qc: { max_lost_fraction: 0.05, max_jump_fraction: 0.0002, max_speed_cm_s: 50 },
    });
    expect(s.qc).toEqual({
      reviewed: ['position', 'cells'],
      continued_without_fixing: ['annotations'],
      position_jumps: { kept_frames: [400] },
    });
    expect(notes).toMatch(/runs\/ are not read/);
  });
});

describe('settings and names', () => {
  it('maps the camera clock, the gap limit and the arena', () => {
    expect(
      settingsFromConfig({
        behavior: { clock: { offset_s: 0.25, scale: 1.0004 }, position: { max_gap_s: 0.3 } },
        arena: { size: [77, 38], units: 'cm' },
        metadata: { y_increases: 'down' },
      }),
    ).toEqual({
      preprocess: {
        clock: { offset_s: 0.25, scale: 1.0004 },
        tracking: { max_gap_s: 0.3 },
        arena: { width_cm: 77, height_cm: 38, flip_y: true, offset_y_cm: 38 },
      },
    });
    expect(settingsFromConfig({ arena: { size: [40, 40], units: 'px' } })).toEqual({});
    expect(
      describeSettings({
        preprocess: {
          arena: { width_cm: 40, height_cm: 40 },
          clock: { offset_s: 0.35, scale: 1.0004 },
          tracking: { max_gap_s: 0.5 },
        },
      }),
    ).toBe('arena 40 × 40 cm, camera clock offset 0.35 s, scale 1.0004, longest gap bridged 0.5 s');
    expect(describeSettings({})).toBe('none');
    expect(
      describeSettings({ preprocess: { bouts: { merge_gap_s: 0.5, min_bout_s: 0.25 } } }),
    ).toBe('bouts merged closer than 0.5 s, removed shorter than 0.25 s');
  });

  it('takes bout settings only when every epoch file agrees', () => {
    const epochs = (a: object, b: object) => ({
      behavior: { epochs: { a: { file: 'a.csv', ...a }, b: { file: 'b.csv', ...b } } },
    });
    expect(settingsFromConfig(epochs({ merge_gap_s: 1 }, { merge_gap_s: 1 }))).toEqual({
      preprocess: { bouts: { merge_gap_s: 1, min_bout_s: 0 } },
    });
    expect(settingsFromConfig(epochs({ merge_gap_s: 1 }, { merge_gap_s: 2 }))).toEqual({});
    expect(settingsFromConfig(epochs({}, {}))).toEqual({});
  });

  it('matches file names as CaBaNA does', () => {
    expect(matchSlot('neural_deconvolved.npy')).toBe('neural_deconvolved');
    expect(matchSlot('neural_deconvolved_filtered.npy')).toBeNull();
    expect(matchSlot('zone_annotations.csv')).toBe('zone_annotations');
    expect(matchSlot('investigation_annotations.csv')).toBe('behavior_annotations');
    expect(matchSlot('tone_ttl.csv')).toBe('time_markers');
    expect(matchSlot('footprints.npy')).toBe('footprints');
    expect(matchSlot('footprints.csv')).toBeNull();
  });
});
