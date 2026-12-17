import { describe, expect, it } from 'vitest';
import { sha256Hex, writeNpy } from '@calab/io';
import { MemoryDir, type ProjectFolder } from '@calab/project';
import { findCabanaSessions, type CabanaSession } from '../cabana-folder.ts';
import {
  readCabanaActivity,
  readCabanaBehavior,
  readCabanaConfigs,
} from '../cabana-folder-data.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const stamps = (ms: number[]) =>
  `Frame Number,Time Stamp (ms),Buffer Index\n${ms.map((t, i) => `${i},${t},0`).join('\n')}\n`;

/** A four-frame, three-cell CaBaNA session folder in memory, events stored frames x cells. */
const BASE: Record<string, Uint8Array> = {
  'config.yaml': enc(`name: tiny
neural: {file: neural_deconvolved.npy, timestamps: neural_timestamps.csv, orientation: frames_x_cells}
behavior:
  timestamps: behavior_timestamps.csv
  position: {file: position.csv, units: cm}
  epochs:
    zones: {file: zone_annotations.csv, exclusive: true, merge_gap_s: 0.5, min_duration_s: 0.05}
`),
  // Frame f, cell c holds 10 f + c.
  'neural_deconvolved.npy': new Uint8Array(
    writeNpy(
      Float32Array.from({ length: 12 }, (_, i) => 10 * Math.floor(i / 3) + (i % 3)),
      [4, 3],
    ),
  ),
  'neural_timestamps.csv': enc(stamps([-20, 13, 46, 80])),
  'behavior_timestamps.csv': enc(stamps([-10, 30, 70, 110])),
  'position.csv': enc('frame,x,y\n0,1,2\n1,-1,-1\n2,3,4\n3,5,6\n'),
  'zone_annotations.csv': enc(
    'label,start_s,stop_s\ncenter,0,0.02\ncenter,0.03,0.06\nwall,0.07,0.08\n',
  ),
  'time_markers.csv': enc('label,time_s\ntone,0.05\n'),
};

/** The tiny session, with files replaced (or removed, as `null`) by `change`. */
async function tiny(
  change: Record<string, Uint8Array | null> = {},
): Promise<{ folder: ProjectFolder; session: CabanaSession }> {
  const FILES = Object.fromEntries(
    Object.entries({ ...BASE, ...change }).filter((e): e is [string, Uint8Array] => e[1] !== null),
  );
  const files = Object.entries(FILES).map(
    ([p, b]) => [p, new Uint8Array(b)] as [string, Uint8Array<ArrayBuffer>],
  );
  const folder = { rootName: 'tiny', handle: MemoryDir.fromFiles('tiny', files), entries: [] };
  const [session] = await findCabanaSessions(
    Object.keys(FILES).map((path) => ({ path })),
    async (p) => new TextDecoder().decode(FILES[p]),
  );
  return { folder, session };
}

describe('reading a CaBaNA session', () => {
  it('turns frames x cells into cells x frames on the neural time stamps', async () => {
    const { folder, session } = await tiny();
    const a = await readCabanaActivity(folder, session);
    expect([a.cellIds.length, a.frames, a.kind]).toEqual([3, 4, 'CaBaNA file']);
    expect(Array.from(a.values.subarray(4, 8))).toEqual([1, 11, 21, 31]);
    expect(Array.from(a.frameTimes)).toEqual([-0.02, 0.013, 0.046, 0.08]);
    expect(a.fs).toBeCloseTo(3 / 0.1, 9);
    expect(a.sources.map((x) => [x.path, x.role])).toEqual([
      ['neural_deconvolved.npy', 'neural-activity'],
      ['neural_timestamps.csv', 'neural-timestamps'],
    ]);
  });

  it('refuses events whose frames do not match the time stamps', async () => {
    const { folder, session } = await tiny();
    const wrong = {
      ...session,
      neural: { ...session.neural!, orientation: 'cells_x_frames' as const },
    };
    await expect(readCabanaActivity(folder, wrong)).rejects.toThrow(/has 3 frames but/);
  });

  it('imports the behavior with the config’s names and clock, bouts as annotated', async () => {
    const { folder, session } = await tiny();
    const { behavior } = await readCabanaBehavior(folder, session, new Date(0));
    const { doc } = behavior;
    expect(doc.position?.x_cm).not.toBeNull();
    expect(doc.epochs).toHaveLength(1);
    expect(doc.epochs[0]).toMatchObject({ name: 'zones', clock: 'neural', exclusive: true });
    // merge_gap_s and min_duration_s become settings (preprocess.bouts), not a cleanup at load.
    expect(doc.epochs[0].bouts.map((b) => b.label)).toEqual(['center', 'center', 'wall']);
    expect(session.settings).toMatchObject({
      preprocess: { bouts: { merge_gap_s: 0.5, min_bout_s: 0.05 } },
    });
    expect(doc.markers.map((m) => [m.name, m.clock, m.events.length])).toEqual([
      ['time_markers', 'neural', 1],
    ]);
    expect(doc.sources.map((x) => x.path).sort()).toEqual([
      'behavior_timestamps.csv',
      'position.csv',
      'time_markers.csv',
      'zone_annotations.csv',
    ]);
  });

  it('places frame-numbered position on the neural frames when there are no behavior time stamps', async () => {
    const config = new TextDecoder()
      .decode(BASE['config.yaml'])
      .replace('  timestamps: behavior_timestamps.csv\n', '');
    const { folder, session } = await tiny({
      'config.yaml': enc(config),
      'behavior_timestamps.csv': null,
    });
    expect(session.behavior.timestamps).toBeNull();
    const a = await readCabanaActivity(folder, session);
    expect(a.frameNumbers).toEqual([0, 1, 2, 3]);
    const neuralFrames = { frames: a.frameNumbers, t_s: Array.from(a.frameTimes) };
    const { behavior } = await readCabanaBehavior(folder, session, new Date(0), neuralFrames);
    const { doc } = behavior;
    expect(doc.camera).toBeNull();
    expect(doc.position?.clock).toBe('neural');
    expect(Array.from(behavior.arrays.get(doc.position!.t_s)!.data)).toEqual([
      -0.02, 0.013, 0.046, 0.08,
    ]);
    expect(doc.epochs[0]).toMatchObject({ name: 'zones', clock: 'neural' });
    expect(doc.epochs[0].bouts).toHaveLength(3);
    // Without the neural frames there is nothing to place the position by.
    await expect(readCabanaBehavior(folder, session, new Date(0))).rejects.toThrow(
      /counts camera frames/,
    );
  });

  it('describes the session config for the run record, with a hash that follows its bytes', async () => {
    const { folder, session } = await tiny();
    const first = await readCabanaConfigs(folder, session);
    expect(first).toEqual([
      {
        path: 'config.yaml',
        role: 'cabana-config',
        bytes: BASE['config.yaml'].byteLength,
        sha256: await sha256Hex(BASE['config.yaml'].slice().buffer),
      },
    ]);
    const edited = await tiny({
      'config.yaml': enc(`# edited\n${new TextDecoder().decode(BASE['config.yaml'])}`),
    });
    const again = await readCabanaConfigs(edited.folder, edited.session);
    expect(again[0].sha256).not.toBe(first[0].sha256);
  });

  describe('lost position rows (behavior.position.missing_value)', () => {
    const configWith = (missing: string) =>
      enc(
        new TextDecoder().decode(BASE['config.yaml']).replace('units: cm}', `units: cm${missing}}`),
      );
    const xs = async (change: Record<string, Uint8Array | null>) => {
      const { folder, session } = await tiny(change);
      const { behavior } = await readCabanaBehavior(folder, session, new Date(0));
      return Array.from(behavior.arrays.get(behavior.doc.position!.x_cm!)!.data);
    };
    const pos = enc('frame,x,y\n0,0,0\n1,-1,-1\n2,3,4\n3,0,6\n');

    it('are rows of -1, -1 by default', async () => {
      expect(await xs({ 'position.csv': pos })).toEqual([0, Number.NaN, 3, 0]);
    });
    it('follow a custom value, and only when both coordinates hold it', async () => {
      const x = await xs({ 'position.csv': pos, 'config.yaml': configWith(', missing_value: 0') });
      expect(x).toEqual([Number.NaN, -1, 3, 0]);
    });
    it('are none when missing_value is null', async () => {
      const x = await xs({
        'position.csv': pos,
        'config.yaml': configWith(', missing_value: null'),
      });
      expect(x).toEqual([0, -1, 3, 0]);
    });
  });
});
