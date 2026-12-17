/**
 * The open animal project, the session on screen and what was read for it: the resolved inputs of
 * every session, the session's activity and behavior, and the behavior prepared on its neural
 * frames. Nothing here writes to the project (`behavior-import.ts` and `project-write.ts` do).
 *
 * A project is opened from a folder handle, from the files of a file-input pick (read-only), or as
 * a built-in example generated into a folder in memory: writes then go to memory and are lost with
 * the page unless the copy is saved (`project-write.saveExampleCopy`).
 *
 * A folder of CaBaNA sessions (`cabana-folder.ts`) opens before a cala project is looked for: its
 * sessions read the CaBaNA files, and each session's config is the settings layer of a loaded file.
 */
import { batch, createEffect, createMemo, createRoot, createSignal, on } from 'solid-js';
import { errMsg } from '@calab/core';
import {
  MemoryDir,
  openProject,
  type Behavior,
  type OpenedProject,
  type PickedFile,
  type ProjectFolder,
  type ReadDirLike,
} from '@calab/project';
import { notifyIfWaiting } from './tutorial-actions.ts';
import { goTo } from './nav-store.ts';
import { ACTION_OPEN_SESSION } from '../tutorials/place-cells.ts';
import { cabanaClient } from './cabana-client.ts';
import { params, useFolderConfig, useProjectDefaults } from './settings-store.ts';
import { resolveSessions, type LooseActivity, type ResolvedSession } from './resolve-inputs.ts';
import {
  describeLoose,
  readActivity,
  readBehavior,
  type NeuralSignal,
  type SessionActivity,
} from './session-data.ts';
import type { CabanaSession } from './cabana-folder.ts';
import { cabanaProject, findFolderSessions } from './cabana-project.ts';
import {
  readCabanaActivity,
  readCabanaBehavior,
  readCabanaConfigs,
  type SourceFile,
} from './cabana-folder-data.ts';
import { prepareBehavior, type PreparedBehavior } from './prepare-behavior.ts';
import { exampleScenario, type ExampleId, type ExampleScenario } from './examples/scenarios.ts';
import { generateExample } from './examples/generate.ts';

const [opened, setOpened] = createSignal<OpenedProject | null>(null);
const [openError, setOpenError] = createSignal<string | null>(null);
const [busy, setBusy] = createSignal<string | null>(null);
const [selected, setSelected] = createSignal<string | null>(null);
const [streamChoice, setStreamChoice] = createSignal<ReadonlyMap<string, string>>(new Map());
const [loose, setLoose] = createSignal<
  ReadonlyMap<
    string,
    LooseActivity & { file: File; fs: number | null; signal: NeuralSignal | null }
  >
>(new Map());
/** Behavior imported in this page and not yet saved into the project (session id → artifact). */
const [unsaved, setUnsaved] = createSignal<ReadonlyMap<string, Behavior>>(new Map());
/** The built-in example that is open (its folder is in memory), or null for a real folder. */
const [example, setExample] = createSignal<ExampleScenario | null>(null);
/** The sessions of an open CaBaNA folder by id; empty for a cala project. */
const [folderSessions, setFolderSessions] = createSignal<ReadonlyMap<string, CabanaSession>>(
  new Map(),
);
/** The CaBaNA files each session was read from (session id → files), for the run record. */
const [sourceFiles, setSourceFiles] = createSignal<ReadonlyMap<string, SourceFile[]>>(new Map());

export { opened, openError, busy, selected, unsaved, example, folderSessions, sourceFiles };

/** Whether the open project is a folder of CaBaNA sessions. */
export const isCabanaFolder = (): boolean => folderSessions().size > 0;

/** The resolved inputs of every session of the open project. */
export const sessions = createMemo<ResolvedSession[]>(() => {
  const p = opened();
  if (!p) return [];
  return resolveSessions(p.project, p.index, {
    streamChoice: streamChoice(),
    loose: loose(),
    cabana: folderSessions(),
  });
});

/** The selected session's resolved inputs, or null. */
export const session = createMemo<ResolvedSession | null>(
  () => sessions().find((s) => s.session === selected()) ?? null,
);

/** What was read for the selected session. */
export type SessionLoad =
  | { state: 'idle' }
  | { state: 'loading' }
  | {
      state: 'ready';
      activity: SessionActivity | null;
      activityError: string | null;
      behavior: Behavior | null;
      behaviorError: string | null;
    };

const [load, setLoad] = createSignal<SessionLoad>({ state: 'idle' });
const [prepared, setPrepared] = createSignal<PreparedBehavior | null>(null);
const [preparing, setPreparing] = createSignal(false);
export { load, prepared, preparing };

/** The selected session's activity once read, else null. */
export const sessionActivity = createMemo<SessionActivity | null>(() => {
  const l = load();
  return l.state === 'ready' ? l.activity : null;
});

type PickerWindow = {
  showDirectoryPicker?: (o: { mode: 'read' | 'readwrite' }) => Promise<ReadDirLike>;
};

/** Whether this browser opens folders through the File System Access API. */
export function supportsFolderHandle(): boolean {
  return typeof (window as PickerWindow).showDirectoryPicker === 'function';
}

/** Ask for a folder through the directory picker; null when cancelled or unsupported. */
export async function pickDirectory(mode: 'read' | 'readwrite'): Promise<ReadDirLike | null> {
  const show = (window as PickerWindow).showDirectoryPicker;
  if (!show) return null;
  try {
    return await show.call(window, { mode });
  } catch (e) {
    if ((e as { name?: string }).name === 'AbortError') return null;
    throw e;
  }
}

async function openFolder(
  folder: ProjectFolder,
  scenario: ExampleScenario | null = null,
): Promise<void> {
  setOpenError(null);
  setBusy('Reading the project...');
  try {
    const now = new Date();
    const found = scenario ? [] : await findFolderSessions(folder);
    const p =
      found.length > 0 ? await cabanaProject(folder, found, now) : await openProject(folder, now);
    batch(() => {
      setFolderSessions(new Map(found.map((s) => [s.id, s])));
      setSourceFiles(new Map());
      setOpened(p);
      setExample(scenario);
      setSelected(null);
      goTo('project');
      setStreamChoice(new Map());
      setLoose(new Map());
      setUnsaved(new Map());
      useProjectDefaults(p.project);
    });
  } catch (e) {
    setOpened(null);
    setExample(null);
    setFolderSessions(new Map());
    setOpenError(errMsg(e));
  } finally {
    setBusy(null);
  }
}

/** Open an animal folder through the directory picker. Resolves when cancelled. */
export async function pickProjectFolder(): Promise<void> {
  let handle: ReadDirLike | null;
  try {
    handle = await pickDirectory('read');
  } catch (e) {
    setOpenError(`Could not open the folder: ${errMsg(e)}`);
    return;
  }
  if (handle) await openFolder({ rootName: handle.name, handle, entries: [] });
}

/** Generate the built-in example `id` and open it from a folder in memory. */
export async function openExample(id: ExampleId): Promise<void> {
  const s = exampleScenario(id);
  setOpenError(null);
  setBusy(`Generating the example "${s.title}"...`);
  let files: Map<string, Uint8Array<ArrayBuffer>>;
  try {
    files = await generateExample(s.options);
  } catch (e) {
    setBusy(null);
    setOpenError(`Could not generate the example: ${errMsg(e)}`);
    return;
  }
  await openFolder(
    { rootName: s.folder, handle: MemoryDir.fromFiles(s.folder, files), entries: [] },
    s,
  );
}

/**
 * The open example now lives in the folder `folder` (a copy of it was saved there): read and write
 * it there from now on. Its contents are the copy's, so the project and the session on screen stay
 * as they are (the session's inputs are read again, from the folder).
 */
export function adoptSavedCopy(folder: ProjectFolder): void {
  const p = opened();
  if (!p) return;
  batch(() => {
    setOpened({ ...p, folder });
    setExample(null);
  });
}

/** Open an animal folder from the files of a `webkitdirectory` input (read-only). */
export async function openProjectFiles(files: readonly File[]): Promise<void> {
  const entries: PickedFile[] = files.map((file) => ({
    file,
    relPath: file.webkitRelativePath || file.name,
  }));
  const rootName = entries[0]?.relPath.split('/')[0] ?? '';
  await openFolder({ rootName, handle: null, entries });
}

/** Close the project. */
export function closeProject(): void {
  batch(() => {
    setOpened(null);
    setFolderSessions(new Map());
    setExample(null);
    setSelected(null);
    setOpenError(null);
    useProjectDefaults(null);
  });
}

/** Replace the open project's files after a write (the index and the project file). */
export function updateOpened(next: OpenedProject): void {
  setOpened(next);
}

/** Choose the Miniscope stream of a session that has several. */
export function chooseStream(sessionId: string, ref: string): void {
  setStreamChoice((m) => new Map(m).set(sessionId, ref));
}

/**
 * Attach a file as a session's activity: a CaDecon file, a cala export, or a `.npy` at `fs` Hz
 * holding `signal` (asked of the user: a `.npy` cannot say whether it is events or traces).
 */
export async function attachActivity(
  sessionId: string,
  file: File,
  fs: number | null,
  signal: NeuralSignal | null = null,
): Promise<void> {
  const info = await describeLoose(file);
  setLoose((m) => new Map(m).set(sessionId, { ...info, file, fs, signal }));
}

/** Keep behavior imported in this page, so the views use it before it is saved. */
export function keepImported(sessionId: string, behavior: Behavior): void {
  setUnsaved((m) => new Map(m).set(sessionId, behavior));
}

/** Select a session and show its Data setup (null: back to the Project page). */
export function selectSession(id: string | null): void {
  const first = selected() === null;
  setSelected(id);
  if (id === null) goTo('project');
  else if (first) goTo('setup');
  if (id !== null) notifyIfWaiting(ACTION_OPEN_SESSION);
}

let loadToken = 0;

createRoot(() => {
  // Read the selected session's activity and behavior when it is selected or its inputs change.
  createEffect(
    on(
      () => {
        const s = session();
        // Re-read only when what is read changes, not on every unrelated project update.
        return s
          ? JSON.stringify([
              s.session,
              s.activity.result?.path ?? null,
              s.activity.loose?.sha256 ?? null,
              s.behavior.result?.path ?? null,
              unsaved().has(s.session),
            ])
          : null;
      },
      () => {
        const s = session();
        const p = opened();
        const token = ++loadToken;
        setPrepared(null);
        if (!s || !p) {
          setLoad({ state: 'idle' });
          return;
        }
        setLoad({ state: 'loading' });
        void (async () => {
          let activity: SessionActivity | null = null;
          let activityError: string | null = null;
          let behavior: Behavior | null = null;
          let behaviorError: string | null = null;
          const sources: SourceFile[] = [];
          let neuralFrames: { frames: number[]; t_s: number[] } | null = null;
          try {
            const l = loose().get(s.session);
            if (s.folder) {
              sources.push(...(await readCabanaConfigs(p.folder, s.folder)));
              const a = await readCabanaActivity(p.folder, s.folder);
              sources.push(...a.sources);
              neuralFrames = { frames: a.frameNumbers, t_s: Array.from(a.frameTimes) };
              activity = a;
            } else
              activity = await readActivity(
                p.folder,
                s,
                l ? { file: l.file, fs: l.fs, signal: l.signal } : undefined,
              );
          } catch (e) {
            activityError = errMsg(e);
          }
          const kept = unsaved().get(s.session);
          if (kept) behavior = kept;
          else if (s.folder && s.behavior.status === 'ok') {
            try {
              behavior = (await readCabanaBehavior(p.folder, s.folder, new Date(), neuralFrames))
                .behavior;
              sources.push(
                ...behavior.doc.sources.map((f) => ({
                  ...f,
                  bytes: f.bytes ?? 0,
                  sha256: f.sha256 ?? '',
                })),
              );
            } catch (e) {
              behaviorError = errMsg(e);
            }
          } else if (s.behavior.status === 'ok') {
            try {
              behavior = await readBehavior(p.folder, s);
            } catch (e) {
              behaviorError = errMsg(e);
            }
          }
          if (token !== loadToken) return;
          if (s.folder) setSourceFiles((m) => new Map(m).set(s.session, sources));
          setLoad({ state: 'ready', activity, activityError, behavior, behaviorError });
        })();
      },
    ),
  );
  // A CaBaNA session's config is the settings layer of a loaded file while the session is open.
  createEffect(
    on(
      () => session()?.folder ?? null,
      (f) => {
        if (f) useFolderConfig(f.config, f.settings);
      },
    ),
  );
  // Preprocess and check the behavior on the neural frames when it or the settings change.
  createEffect(() => {
    const l = load();
    const prm = params();
    if (l.state !== 'ready' || !l.behavior || !l.activity) {
      setPrepared(null);
      return;
    }
    const token = ++prepToken;
    setPreparing(true);
    void prepareBehavior(cabanaClient(), l.behavior, l.activity.frameTimes, prm)
      .then((r) => {
        if (token === prepToken) setPrepared(r);
      })
      .catch((e: unknown) => {
        if (token === prepToken)
          setPrepared({
            series: null,
            positionClock: null,
            pre: null,
            preError: errMsg(e),
            qc: null,
            qcError: errMsg(e),
            timing: null,
            timingError: errMsg(e),
            qcSpans: [],
            behaviorQc: null,
            behaviorQcError: errMsg(e),
            epochs: [],
            annotatedEpochs: [],
            boutCleanup: { merged: 0, removed: 0 },
            markers: [],
            frameLabels: null,
          });
      })
      .finally(() => {
        if (token === prepToken) setPreparing(false);
      });
  });
});

let prepToken = 0;
