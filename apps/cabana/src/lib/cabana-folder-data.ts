/**
 * Reading a CaBaNA session (`cabana-folder.ts`) into what the app analyses: the neural matrix on
 * its frame times, and the behavior imported in the page by the same importer as a cala project's
 * files, with the answers the session config gives (position units; epochs and markers on the
 * neural clock, CaBaNA's session clock). Each file read is described for the run record.
 */
import { errMsg } from '@calab/core';
import { parseMiniscopeTimestamps, parseNpy, sha256Hex } from '@calab/io';
import {
  dataFile,
  importBehavior,
  type Behavior,
  type BehaviorFileInput,
  type ProjectFolder,
} from '@calab/project';
import { cleanBouts, type CabanaSession } from './cabana-folder.ts';
import { negativeSamples, SessionInputError, type SessionActivity } from './session-data.ts';

/** A file a session was read from, as a run's `inputs` keep it. */
export interface SourceFile {
  /** Relative to the opened folder. */
  path: string;
  /** `neural-activity`, `neural-timestamps`, or the behavior importer's `behavior-` role. */
  role: string;
  bytes: number;
  sha256: string;
}

async function readBytes(folder: ProjectFolder, path: string): Promise<ArrayBuffer> {
  try {
    return await (await dataFile(folder, path)).arrayBuffer();
  } catch {
    throw new SessionInputError(`${path} could not be read: open the folder again.`);
  }
}

const describe = async (path: string, role: string, buf: ArrayBuffer): Promise<SourceFile> => ({
  path,
  role,
  bytes: buf.byteLength,
  sha256: await sha256Hex(buf),
});

/**
 * The session's neural matrix, cells x frames, with cell ids the row numbers and frame times from
 * the neural time stamps (else frame / `fs`), and the frame numbers the time stamps count (else
 * 0, 1, ...), which place frame-numbered behavior when there are no behavior time stamps. Throws `SessionInputError` when it cannot be read or
 * its frames do not match the time stamps.
 */
export async function readCabanaActivity(
  folder: ProjectFolder,
  s: CabanaSession,
): Promise<SessionActivity & { sources: SourceFile[]; frameNumbers: number[] }> {
  const n = s.neural;
  if (!n) throw new SessionInputError(s.notes.join(' ') || 'The session has no neural file.');
  const buf = await readBytes(folder, n.path);
  let a;
  try {
    a = parseNpy(buf);
  } catch (e) {
    throw new SessionInputError(`${n.path} is not a .npy file the app reads (${errMsg(e)}).`);
  }
  if (a.shape.length !== 2) throw new SessionInputError(`${n.path} is not a 2-D array.`);
  const byFrames = n.orientation === 'frames_x_cells';
  const [cells, frames] = byFrames ? [a.shape[1], a.shape[0]] : [a.shape[0], a.shape[1]];
  const src = a.data as ArrayLike<number>;
  const values = new Float32Array(cells * frames);
  if (byFrames)
    for (let f = 0; f < frames; f++)
      for (let c = 0; c < cells; c++) values[c * frames + f] = src[f * cells + c];
  else values.set(src);
  const sources = [await describe(n.path, 'neural-activity', buf)];
  let frameTimes: Float64Array;
  let frameNumbers = Array.from({ length: frames }, (_, i) => i);
  let fs: number;
  const notes = [`${n.kind} values from ${n.path}; cell ids are row numbers.`];
  if (n.timestamps) {
    const tbuf = await readBytes(folder, n.timestamps);
    sources.push(await describe(n.timestamps, 'neural-timestamps', tbuf));
    let t: number[];
    try {
      const parsed = parseMiniscopeTimestamps(new TextDecoder().decode(tbuf));
      t = parsed.t_s;
      frameNumbers = parsed.frames;
    } catch (e) {
      throw new SessionInputError(`${n.timestamps}: ${errMsg(e)}`);
    }
    if (t.length !== frames)
      throw new SessionInputError(
        `${n.path} has ${frames} frames but ${n.timestamps} has ${t.length}: check neural.orientation in the config.`,
      );
    frameTimes = Float64Array.from(t);
    fs = frames > 1 ? (frames - 1) / (frameTimes[frames - 1] - frameTimes[0]) : 0;
    notes.push(`Frame times from ${n.timestamps}.`);
  } else {
    fs = n.fs as number;
    frameTimes = Float64Array.from({ length: frames }, (_, i) => i / fs);
    notes.push(`Frame times are frame / ${fs} Hz (neural.fs).`);
  }
  return {
    kind: 'CaBaNA file',
    // Only deconvolved values are events; denoised and other values are traces.
    signal: n.kind === 'deconvolved' ? 'events' : 'traces',
    negative: negativeSamples(values, frames),
    values,
    cellIds: Uint32Array.from({ length: cells }, (_, i) => i),
    frames,
    fs,
    frameTimes,
    notes,
    sources,
    frameNumbers,
  };
}

/**
 * The session's behavior, imported from its files in the page: epochs and markers named as in
 * the config and on the neural clock, epochs cleaned as the config asks. Without behavior time
 * stamps, frame-numbered position and frame labels count the neural frames (`neuralFrames`, from
 * `readCabanaActivity`), as CaBaNA's loader reads them. Throws `SessionInputError` when a file
 * cannot be read or imported.
 */
export async function readCabanaBehavior(
  folder: ProjectFolder,
  s: CabanaSession,
  created: Date,
  neuralFrames: { frames: number[]; t_s: number[] } | null = null,
): Promise<{ behavior: Behavior; warnings: string[] }> {
  const b = s.behavior;
  const paths = [
    b.timestamps,
    b.position?.path,
    b.frameLabels,
    ...b.epochs.map((e) => e.path),
    ...b.markers.map((m) => m.path),
  ].filter((p): p is string => !!p);
  const files: BehaviorFileInput[] = [];
  for (const path of new Set(paths)) {
    const buf = await readBytes(folder, path);
    files.push({
      path,
      text: new TextDecoder().decode(buf),
      bytes: buf.byteLength,
      sha256: await sha256Hex(buf),
    });
  }
  if (files.length === 0) throw new SessionInputError('The session has no behavior files.');
  const stemOf = (p: string) => (p.split('/').pop() as string).replace(/\.[^.]+$/, '');
  let imported;
  try {
    imported = await importBehavior(files, {
      session: s.id,
      stream: null,
      created,
      positionUnits: b.position?.units ?? 'cm',
      positionLostValue: b.position ? b.position.lostValue : undefined,
      neuralFrames,
      eventClock: 'neural',
      exclusiveEpochs: b.epochs.filter((e) => e.exclusive).map((e) => stemOf(e.path)),
    });
  } catch (e) {
    throw new SessionInputError(errMsg(e));
  }
  const { doc } = imported.behavior;
  const epochs = doc.epochs.map((e) => {
    const cfg = b.epochs.find((x) => x.path === e.source);
    return cfg
      ? { ...e, name: cfg.name, bouts: cleanBouts(e.bouts, cfg.mergeGapS, cfg.minDurationS) }
      : e;
  });
  const markers = doc.markers.map((m) => {
    const cfg = b.markers.find((x) => x.path === m.source);
    return cfg ? { ...m, name: cfg.name } : m;
  });
  return {
    behavior: { ...imported.behavior, doc: { ...doc, epochs, markers } },
    warnings: imported.warnings,
  };
}

/**
 * The YAML files that chose a session's data and its epoch cleanup: the session config and, in a
 * project folder, `project.yaml`. Described for the run record; a file that cannot be read is
 * left out (the session was found from it moments before).
 */
export async function readCabanaConfigs(
  folder: ProjectFolder,
  s: CabanaSession,
): Promise<SourceFile[]> {
  const paths = [
    s.config,
    s.project ? (s.id === '.' ? 'project.yaml' : `${s.id}/project.yaml`) : null,
  ];
  const out: SourceFile[] = [];
  for (const path of paths) {
    if (!path) continue;
    try {
      out.push(await describe(path, 'cabana-config', await readBytes(folder, path)));
    } catch {
      // Not readable now: the run records the data files it did read.
    }
  }
  return out;
}
