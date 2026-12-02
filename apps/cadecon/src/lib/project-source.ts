/**
 * Reading an animal project for CaDecon: the project file, the run files (the index is rebuilt
 * from them), each stream's current cala result and CaDecon result, and the traces of a stream's
 * cala result through `openCalaExport`. Through the animal folder's handle, or read-only from the
 * files of a folder picked through a file input. Nothing here writes; see `project-run.ts`.
 */
import { CALA_EXPORT_FORMAT, openCalaExport, qcPassRows, type CalaTraceKind } from '@calab/io';
import {
  currentResult,
  idSpaceOf,
  projectFile,
  staleLinks,
  streamRef,
  type OpenedProject,
  type StreamResult,
} from '@calab/project';
import { CADECON_APP } from './cadecon-params.ts';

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
