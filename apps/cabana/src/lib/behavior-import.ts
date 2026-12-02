/**
 * Importing a session's behaviour files into a `calab-behavior` artifact and writing it into the
 * project: the candidate files below the session's folder, the choices the files leave open, and
 * the write (artifact, run file, project file with the files registered, index).
 *
 * The user answers the position units and the event clock every time: nothing here defaults them.
 */
import { detectBehaviorFormat, hasColumns, sha256Hex, type BehaviorFormat } from '@calab/io';
import {
  INDEX_FILE,
  PROJECT_FILE,
  behaviorText,
  fileText,
  importBehavior,
  listDataFiles,
  projectRunSink,
  projectZipSink,
  registerBehaviorFiles,
  runIdFor,
  withRun,
  writeProject,
  BehaviorImportError,
  RUN_FILE,
  type Behavior,
  type BehaviorFileInput,
  type BehaviorImport,
  type IndexFile,
  type OpenedRunFolder,
  type ProjectFile,
  type ProjectFolder,
  type RunFile,
  type WritableDirLike,
} from '@calab/project';
import { BEHAVIOR_APP } from './app-ids.ts';
import {
  behaviorArtifactPath,
  behaviorRunFile,
  type BehaviorImportChoices,
} from './behavior-run.ts';

/** A file below the session's folder that might hold behaviour. */
export interface Candidate extends BehaviorFileInput {
  /** The reader its header selects, or null when none does. */
  format: BehaviorFormat | null;
  bytes: number;
  sha256: string;
}

/** Candidates are text tables; larger files are not read. */
const MAX_CANDIDATE_BYTES = 64 * 1024 * 1024;

/** The CSV and text files below a session's folder, each read, hashed and recognised by its header. */
export async function findCandidates(folder: ProjectFolder, session: string): Promise<Candidate[]> {
  const found = await listDataFiles(folder, session, (n) => /\.(csv|tsv|txt)$/i.test(n));
  const out: Candidate[] = [];
  for (const { path, file } of found) {
    if (file.size > MAX_CANDIDATE_BYTES) continue;
    const buf = await file.arrayBuffer();
    const text = new TextDecoder().decode(buf);
    out.push({
      path,
      text,
      format: detectBehaviorFormat(text),
      bytes: buf.byteLength,
      sha256: await sha256Hex(buf),
    });
  }
  return out;
}

/** What the chosen files leave to the user. */
export interface OpenQuestions {
  /** A position file is chosen: ask its units. */
  positionUnits: boolean;
  /** Epochs or markers are chosen: ask the clock they were scored on. */
  eventClock: boolean;
  /** Paths of the time-stamp files when several are chosen: ask which is the behaviour camera's. */
  cameraTimestamps: string[] | null;
}

/** The questions the chosen files raise. */
export function openQuestions(chosen: readonly Candidate[]): OpenQuestions {
  const has = (f: BehaviorFormat) => chosen.some((c) => c.format === f);
  const stamps = chosen.filter((c) => c.format === 'miniscope-timestamps');
  return {
    positionUnits:
      has('position-csv') ||
      chosen.some((c) => c.format === 'frame-labels-csv' && hasColumns(c.text, 'x', 'y')),
    eventClock: has('epochs-csv') || has('markers-csv'),
    cameraTimestamps: stamps.length > 1 ? stamps.map((s) => s.path) : null,
  };
}

/** The user's answers; `null` is unanswered. */
export type Answers = BehaviorImportChoices;

/** The questions still unanswered, as sentences for the UI (empty: ready to import). */
export function unanswered(q: OpenQuestions, a: Answers): string[] {
  const out: string[] = [];
  if (q.positionUnits && !a.position_units) out.push('Say whether the positions are px or cm.');
  if (q.eventClock && !a.event_clock)
    out.push('Say which clock the epochs and markers were scored on.');
  if (q.cameraTimestamps && !a.camera_timestamps)
    out.push('Say which time-stamp file is the behaviour camera’s.');
  return out;
}

/** Import `chosen` with the user's `answers`; a refusal is returned as its message. */
export async function runImport(
  chosen: readonly Candidate[],
  answers: Answers,
  session: string,
  stream: string | null,
  now: Date,
): Promise<{ ok: true; value: BehaviorImport } | { ok: false; error: string }> {
  try {
    return {
      ok: true,
      value: await importBehavior(chosen, {
        session,
        stream,
        created: now,
        positionUnits: answers.position_units ?? undefined,
        eventClock: answers.event_clock ?? undefined,
        cameraTimestamps: answers.camera_timestamps ?? undefined,
      }),
    };
  } catch (e) {
    if (e instanceof BehaviorImportError) return { ok: false, error: e.message };
    throw e;
  }
}

/** One line on what an import holds: position samples and units, epoch, marker and label sets. */
export function importSummary(b: Behavior): string {
  const { doc } = b;
  const p = doc.position;
  const pos = p
    ? `${b.arrays.get(p.t_s)?.shape[0] ?? 0} position samples (${p.x_cm !== null ? 'cm' : 'px'}), `
    : '';
  const labels = doc.frame_labels ? `, ${doc.frame_labels.columns.length} label columns` : '';
  return `${pos}${doc.epochs.length} epoch sets, ${doc.markers.length} marker sets${labels}.`;
}

/** Where an import is written: the project folder (writable), or a zip handed to `deliver`. */
export type ImportTarget =
  | { kind: 'folder'; dir: WritableDirLike; label: string }
  | { kind: 'zip'; deliver: (name: string, blob: Blob) => void };

/** What a write takes. `project` and `index` must be read from the folder just before. */
export interface ImportWriteInput {
  project: ProjectFile;
  index: IndexFile;
  imported: BehaviorImport;
  choices: Answers;
  started: string;
  appVersion: string;
}

/** What a write produced. */
export interface ImportWritten {
  run: RunFile;
  project: ProjectFile;
  index: IndexFile;
  folder: string;
}

/**
 * Write the artifact and run file, then the project file (the files registered on the session) and
 * the index with the run. With a writable folder the files go in place; otherwise the same tree,
 * project file and index included, is one zip.
 */
export async function writeBehaviorImport(
  target: ImportTarget,
  input: ImportWriteInput,
  now: Date,
): Promise<ImportWritten> {
  const { behavior, warnings } = input.imported;
  const { doc } = behavior;
  const taken = new Set(input.index.runs.map((r) => r.id));
  const wanted = runIdFor(now, BEHAVIOR_APP, taken);
  const opened: OpenedRunFolder =
    target.kind === 'folder'
      ? await projectRunSink(target.dir, wanted, target.label)
      : projectZipSink(wanted, target.deliver);
  const run = behaviorRunFile(
    opened.id,
    {
      project: input.project.project.id,
      doc,
      choices: input.choices,
      warnings,
      started: input.started,
      appVersion: input.appVersion,
    },
    now,
  );
  const artifact = behaviorArtifactPath(doc.session);
  await opened.sink.writeText(artifact, behaviorText(behavior));
  const npz = behavior.npz;
  if (doc.arrays && npz) {
    const path = `${artifact.slice(0, artifact.lastIndexOf('/') + 1)}${doc.arrays.file}`;
    await opened.sink.writeFile(path, async (sink) => {
      await sink.write(npz);
    });
  }
  await opened.sink.writeText(RUN_FILE, fileText('run', run));
  const project = registerBehaviorFiles(input.project, doc.session, doc.sources, doc.stream, now);
  const index = withRun(input.index, run, opened.folder, now);
  if (opened.sink.writeProjectText) {
    await opened.sink.writeProjectText(PROJECT_FILE, fileText('project', project));
    await opened.sink.writeProjectText(INDEX_FILE, fileText('index', index));
  } else if (target.kind === 'folder') await writeProject(target.dir, project, index);
  await opened.sink.finish();
  return { run, project, index, folder: opened.folder };
}
