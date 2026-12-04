/**
 * Reading an animal project for CaDecon: the project file, the run files (the index is rebuilt
 * from them), each stream's current cala result and CaDecon result, and the traces of a stream's
 * cala result through `openCalaExport`. Through the animal folder's handle, or read-only from the
 * files of a folder picked through a file input. Nothing here writes; see `project-run.ts`.
 */
import {
  CALA_EXPORT_FORMAT,
  DEFAULT_MAX_DECOMPRESSED_BYTES,
  openCalaExport,
  qcPassRows,
  type CalaExport,
  type CalaTraceKind,
} from '@calab/io';
import {
  currentResult,
  idSpaceGroups,
  idSpaceOf,
  projectFile,
  staleLinks,
  streamRef,
  type OpenedProject,
  type StreamResult,
} from '@calab/project';
import { CADECON_APP } from './cadecon-params.ts';
import { spikesPerFrameCap } from './max-firing-rate.ts';

/** The open-project readers, shared by every app (`@calab/project`). */
export {
  openProject,
  projectDirOf,
  projectFile,
  type OpenedProject,
  type ProjectFolder,
} from '@calab/project';

/** The app id of cala's entries in project files. */
export const CALA_APP = 'cala';

/** One stream of the project, as CaDecon lists it. */
export interface StreamRow {
  session: string;
  sessionLabel: string | null;
  ref: string;
  role: string;
  /** cala's current result for the stream: what CaDecon reads. */
  cala: StreamResult | null;
  /** CaDecon's current result for the stream. */
  cadecon: StreamResult | null;
  /** The CaDecon result was made from a cala result that is no longer cala's current one. */
  stale: boolean;
}

/** Which cells of a cala export a stream load took, as a run file records it. */
export interface CellSelection {
  /** Only the cells that pass cala's QC were asked for (false: every cell). */
  pass_qc_only: boolean;
  /** cala's QC judged at least one cell (else every cell is loaded whatever was asked). */
  qc_judged: boolean;
  /** Cells in the cala export. */
  in_export: number;
  /** Cells loaded: `ids.length`. */
  loaded: number;
}

/** The traces of a stream's cala result, cell after cell, with what a run file's link names. */
export interface StreamTraces {
  ref: string;
  /** The cala run whose result was read. */
  calaRun: string;
  /** The cala result's id space (the cell ids' origin); CaDecon's result keeps it. */
  idSpace: string;
  /** The matrix read: `traces_signed` when the export has it, else `traces`. */
  array: Extract<CalaTraceKind, 'traces' | 'traces_signed'>;
  /** cala cell ids of the loaded cells (a subset of the export's, in its order): the row order of `traces`. */
  ids: Uint32Array;
  /** Which of the export's cells `ids` holds. */
  selection: CellSelection;
  /** Frames per cell (T). */
  frames: number;
  /** Frames per second from the export, Hz; 0 when the export does not know it. */
  fps: number;
  /** Per-frame times, seconds (NaN when unknown). */
  frameTimes: Float64Array;
  /** `ids.length * frames` values, cell after cell. */
  traces: Float32Array;
}

/** Whether CaDecon run `run`'s traces link for stream `ref` points at a cala result no longer current. */
export function isStale(
  p: Pick<OpenedProject, 'index' | 'project'>,
  run: string,
  ref: string,
): boolean {
  return staleLinks(p.index, p.project.current, run).some(
    (l) => l.role === 'traces' && l.stream === ref,
  );
}

/** Every stream of the project in session order, with its current cala and CaDecon results. */
export function streamRows(p: Pick<OpenedProject, 'index' | 'project'>): StreamRow[] {
  return p.project.sessions.flatMap((s) =>
    s.streams.map((x) => {
      const ref = streamRef(s.id, x.id);
      const cadecon = currentResult(p.index, p.project.current, CADECON_APP, ref);
      return {
        session: s.id,
        sessionLabel: s.label,
        ref,
        role: x.role,
        cala: currentResult(p.index, p.project.current, CALA_APP, ref),
        cadecon,
        stale: cadecon !== null && isStale(p, cadecon.run, ref),
      };
    }),
  );
}

/**
 * The traces of stream `ref`'s current cala result: with `passQcOnly` (the default) only the
 * cells that pass cala's QC, the rule of cala's own CaDecon hand-off (`qcPassRows`: every cell
 * when QC judged none). Throws when the stream has none, its export cannot be read (another
 * format version included), or QC judged cells and none passes.
 */
export async function readStreamTraces(
  p: OpenedProject,
  ref: string,
  passQcOnly = true,
): Promise<StreamTraces> {
  const cur = currentResult(p.index, p.project.current, CALA_APP, ref);
  if (!cur) throw new Error(`${ref} has no cala result.`);
  if (cur.artifact !== CALA_EXPORT_FORMAT)
    throw new Error(`${ref}'s cala result is a ${cur.artifact}, not a ${CALA_EXPORT_FORMAT}.`);
  const x = await openCalaExport(await projectFile(p.folder, cur.path), ref);
  const array = x.traceKinds.includes('traces_signed') ? 'traces_signed' : 'traces';
  const { rows, judged } = qcPassRows(x.qc.pass, passQcOnly);
  if (rows.length === 0 && x.ids.length > 0)
    throw new Error(
      `No cell of ${ref} passes cala's QC. Load all cells to deconvolve them anyway.`,
    );
  const all = await x.readCellMajor(array);
  const whole = rows.length === x.ids.length;
  const traces = whole ? all : new Float32Array(rows.length * x.frames);
  if (!whole)
    rows.forEach((r, i) =>
      traces.set(all.subarray(r * x.frames, (r + 1) * x.frames), i * x.frames),
    );
  return {
    ref,
    calaRun: cur.run,
    idSpace: cur.id_space ?? idSpaceOf(CALA_APP, cur.run),
    array,
    ids: whole ? x.ids : Uint32Array.from(rows, (r) => x.ids[r]),
    selection: {
      pass_qc_only: passQcOnly,
      qc_judged: judged,
      in_export: x.ids.length,
      loaded: rows.length,
    },
    frames: x.frames,
    fps: x.fps,
    frameTimes: x.frameTimes.seconds,
    traces,
  };
}

/** One session of a project load: a stream's cala export, as a block of the loaded matrix. */
export interface SessionSource {
  ref: string;
  /** The session's start, ISO time; null when the project does not know it. */
  startTime: string | null;
  /** Frames of the session (its block's width). */
  frames: number;
  /** Frames per second from the export, Hz; 0 when the export does not know it. */
  fps: number;
  /** Per-frame times of the session, seconds (NaN when unknown). */
  frameTimes: Float64Array;
  /** The session's QC selection: `loaded` counts the loaded cells that pass in this session. */
  selection: CellSelection;
  /**
   * Per loaded row, 1 when the cell passes cala's QC in this session, else 0; null when every
   * loaded row counts as passing (QC ignored, or not judged in this session).
   */
  qcPass: Uint8Array | null;
}

/**
 * Traces of a project load: one stream, or several sessions of one cala Joint run (one id
 * space), as one matrix of the loaded cells by every session's frames one after another.
 */
export interface ProjectTraces {
  /** `single`: one stream; `joint`: several sessions of one cala Joint run. */
  mode: 'single' | 'joint';
  /** The cala run whose results were read. */
  calaRun: string;
  /** The id space of the cell ids (shared by every session). */
  idSpace: string;
  /** The matrix read from every export. */
  array: Extract<CalaTraceKind, 'traces' | 'traces_signed'>;
  /** cala cell ids of the loaded rows, in export order. */
  ids: Uint32Array;
  /** Which cells were loaded: in a Joint load, those passing QC in at least one session. */
  selection: CellSelection;
  /** The sessions in recording order; their frames sum to `frames`. */
  sessions: SessionSource[];
  /** Frames per row over all sessions. */
  frames: number;
  /** `ids.length * frames` values, row after row. */
  traces: Float32Array;
}

/** The project traces of one stream's load. */
export function streamSource(s: StreamTraces, startTime: string | null): ProjectTraces {
  return {
    mode: 'single',
    calaRun: s.calaRun,
    idSpace: s.idSpace,
    array: s.array,
    ids: s.ids,
    selection: s.selection,
    sessions: [
      {
        ref: s.ref,
        startTime,
        frames: s.frames,
        fps: s.fps,
        frameTimes: s.frameTimes,
        selection: s.selection,
        qcPass: null,
      },
    ],
    frames: s.frames,
    traces: s.traces,
  };
}

/** The start time of stream `ref`'s session, from the project file. */
export function sessionStart(p: Pick<OpenedProject, 'project'>, ref: string): string | null {
  const s = p.project.sessions.find((x) => x.streams.some((st) => streamRef(x.id, st.id) === ref));
  return s?.start ?? null;
}

/** A cala Joint run as CaDecon offers it: streams whose current cala results share its run. */
export interface JointGroup {
  calaRun: string;
  idSpace: string;
  /** The streams, in recording order. */
  rows: StreamRow[];
}

/**
 * The cala Joint runs of the project: groups of two or more streams whose current cala results
 * share one id space (`idSpaceGroups`) and one run, in the project's session order.
 */
export function jointGroups(p: Pick<OpenedProject, 'index' | 'project'>): JointGroup[] {
  const groups = idSpaceGroups(p.index, p.project.current, CALA_APP);
  const out = new Map<string, JointGroup>();
  for (const r of streamRows(p)) {
    const g = groups.get(r.ref);
    if (!r.cala || !g || g.streams.length < 2) continue;
    const key = JSON.stringify([g.space, r.cala.run]);
    const j = out.get(key) ?? { calaRun: r.cala.run, idSpace: g.space, rows: [] };
    j.rows.push(r);
    out.set(key, j);
  }
  return [...out.values()].filter((j) => j.rows.length > 1);
}

/** Largest relative frame-rate difference between sessions loaded together. */
export const JOINT_FPS_TOLERANCE = 0.01;

/** What a Joint load checks before reading traces: each session's export header. */
export interface JointHeader {
  ref: string;
  fps: number;
  frames: number;
  ids: Uint32Array;
  array: Extract<CalaTraceKind, 'traces' | 'traces_signed'>;
}

/**
 * Why sessions cannot be loaded together, or null when they can: their exports hold other cell
 * ids or another trace array, a frame rate is unknown, the rates differ by more than
 * `JOINT_FPS_TOLERANCE`, they give different spikes-per-frame caps at `maxFiringRate` (one
 * spike size per cell assumes one frame duration), or `rows` x their frames exceeds
 * `byteLimit` as float32.
 */
export function jointRefusal(
  headers: readonly JointHeader[],
  rows: number,
  maxFiringRate: number,
  byteLimit = DEFAULT_MAX_DECOMPRESSED_BYTES,
): string | null {
  const [first] = headers;
  if (!first) return 'No session was picked.';
  for (const h of headers.slice(1)) {
    if (h.ids.length !== first.ids.length || h.ids.some((id, i) => id !== first.ids[i]))
      return `${h.ref} holds other cell ids than ${first.ref}; the sessions of a cala Joint run hold the same cells.`;
    if (h.array !== first.array)
      return `${h.ref} has ${h.array} where ${first.ref} has ${first.array}.`;
  }
  const unknown = headers.find((h) => !(h.fps > 0));
  if (unknown) return `${unknown.ref}'s export does not know its frame rate.`;
  const rates = headers.map((h) => h.fps);
  const lo = Math.min(...rates);
  const hi = Math.max(...rates);
  if ((hi - lo) / lo > JOINT_FPS_TOLERANCE)
    return `The frame rates differ by more than ${JOINT_FPS_TOLERANCE * 100} % (${lo.toFixed(3)} to ${hi.toFixed(3)} Hz).`;
  const caps = rates.map((r) => spikesPerFrameCap(maxFiringRate, r));
  if (caps.some((c) => c !== caps[0]))
    return `At ${maxFiringRate} spikes/s the sessions get different spikes-per-frame caps (${caps.join(', ')}).`;
  const frames = headers.reduce((a, h) => a + h.frames, 0);
  const bytes = rows * frames * 4;
  if (bytes > byteLimit)
    return `${rows} cells x ${frames} frames is ${(bytes / 2 ** 30).toFixed(2)} GiB of traces, above the ${(byteLimit / 2 ** 30).toFixed(0)} GiB limit; load fewer sessions together.`;
  return null;
}

/**
 * The rows a Joint load keeps: with `passQcOnly`, the cells that pass cala's QC in at least one
 * session (a session whose QC judged no cell counts every cell as passing), else every cell.
 * Also, per session, which kept rows pass there (null: all of them), and whether its QC judged.
 */
export function jointRows(
  qc: readonly ArrayLike<number>[],
  passQcOnly: boolean,
): { rows: number[]; perSession: (Uint8Array | null)[]; judged: boolean[] } {
  const n = qc[0]?.length ?? 0;
  const each = qc.map((pass) => qcPassRows(pass, passQcOnly));
  const keep = new Uint8Array(n);
  for (const e of each) for (const r of e.rows) keep[r] = 1;
  const rows = Array.from({ length: n }, (_, i) => i).filter((i) => keep[i] === 1);
  const perSession = each.map((e) => {
    if (e.rows.length === n) return null;
    const pass = new Uint8Array(n);
    for (const r of e.rows) pass[r] = 1;
    return Uint8Array.from(rows, (r) => pass[r]);
  });
  return { rows, perSession, judged: each.map((e) => e.judged) };
}

/**
 * The traces of several sessions of one cala Joint run, loaded together: the rows `jointRows`
 * keeps, by every session's frames in the order of `refs`. Refused (thrown) as `jointRefusal`
 * says, checked from the export headers before any trace is read; sessions are read one at a
 * time.
 */
export async function readJointTraces(
  p: OpenedProject,
  refs: readonly string[],
  passQcOnly: boolean,
  maxFiringRate: number,
): Promise<ProjectTraces> {
  if (refs.length < 2) throw new Error('A Joint load needs two or more sessions.');
  const results = refs.map((ref) => {
    const cur = currentResult(p.index, p.project.current, CALA_APP, ref);
    if (!cur) throw new Error(`${ref} has no cala result.`);
    if (cur.artifact !== CALA_EXPORT_FORMAT)
      throw new Error(`${ref}'s cala result is a ${cur.artifact}, not a ${CALA_EXPORT_FORMAT}.`);
    return cur;
  });
  if (new Set(results.map((r) => JSON.stringify([r.run, r.id_space]))).size !== 1)
    throw new Error('The sessions are not of one cala run and id space.');
  const exports: CalaExport[] = [];
  for (let i = 0; i < refs.length; i++)
    exports.push(await openCalaExport(await projectFile(p.folder, results[i].path), refs[i]));
  const headers: JointHeader[] = exports.map((x, i) => ({
    ref: refs[i],
    fps: x.fps,
    frames: x.frames,
    ids: x.ids,
    array: x.traceKinds.includes('traces_signed') ? 'traces_signed' : 'traces',
  }));
  const { rows, perSession, judged } = jointRows(
    exports.map((x) => x.qc.pass),
    passQcOnly,
  );
  if (rows.length === 0 && headers[0].ids.length > 0)
    throw new Error(
      "No cell passes cala's QC in any of these sessions. Load all cells to deconvolve them anyway.",
    );
  const refusal = jointRefusal(headers, rows.length, maxFiringRate);
  if (refusal) throw new Error(refusal);
  const array = headers[0].array;
  const total = headers.reduce((a, h) => a + h.frames, 0);
  const traces = new Float32Array(rows.length * total);
  let offset = 0;
  for (const x of exports) {
    const all = await x.readCellMajor(array);
    rows.forEach((r, i) =>
      traces.set(all.subarray(r * x.frames, (r + 1) * x.frames), i * total + offset),
    );
    offset += x.frames;
  }
  return {
    mode: 'joint',
    calaRun: results[0].run,
    idSpace: results[0].id_space ?? idSpaceOf(CALA_APP, results[0].run),
    array,
    ids: Uint32Array.from(rows, (r) => headers[0].ids[r]),
    selection: {
      pass_qc_only: passQcOnly,
      qc_judged: judged.some(Boolean),
      in_export: headers[0].ids.length,
      loaded: rows.length,
    },
    sessions: exports.map((x, i) => ({
      ref: refs[i],
      startTime: sessionStart(p, refs[i]),
      frames: x.frames,
      fps: x.fps,
      frameTimes: x.frameTimes.seconds,
      selection: {
        pass_qc_only: passQcOnly,
        qc_judged: judged[i],
        in_export: headers[0].ids.length,
        loaded: perSession[i]?.reduce((a, v) => a + v, 0) ?? rows.length,
      },
      qcPass: perSession[i],
    })),
    frames: total,
    traces,
  };
}
