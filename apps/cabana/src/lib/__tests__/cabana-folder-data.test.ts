import { describe, expect, it } from 'vitest';
import { writeNpy } from '@calab/io';
import { MemoryDir, type ProjectFolder } from '@calab/project';
import { findCabanaSessions, type CabanaSession } from '../cabana-folder.ts';
import { readCabanaActivity, readCabanaBehavior } from '../cabana-folder-data.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const stamps = (ms: number[]) =>
  `Frame Number,Time Stamp (ms),Buffer Index\n${ms.map((t, i) => `${i},${t},0`).join('\n')}\n`;

/** A four-frame, three-cell CaBaNA session folder in memory, events stored frames x cells. */
const FILES: Record<string, Uint8Array> = {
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

async function tiny(): Promise<{ folder: ProjectFolder; session: CabanaSession }> {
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

  it('imports the behaviour with the config’s names, clock and epoch cleanup', async () => {
    const { folder, session } = await tiny();
    const { behavior } = await readCabanaBehavior(folder, session, new Date(0));
    const { doc } = behavior;
    expect(doc.position?.x_cm).not.toBeNull();
    expect(doc.epochs).toHaveLength(1);
    expect(doc.epochs[0]).toMatchObject({ name: 'zones', clock: 'neural', exclusive: true });
    expect(doc.epochs[0].bouts).toEqual([{ label: 'center', start_s: 0, stop_s: 0.06 }]);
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
});
