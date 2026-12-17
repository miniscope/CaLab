/**
 * Loads the open session's QC record into the review marks, and saves the record when a click
 * marks a box. The record comes from `calab-project/qc/<session>.json`, else from a CaBaNA
 * project's `processing.yaml` (read only). Without a writable folder the marks stay in this
 * browser (`review-marks.ts`) and nothing is written. Imported once by the app's entry.
 */
import { createEffect, createRoot, createSignal, on, untrack } from 'solid-js';
import { PROJECT_DIR, dataFile, writeTextFile } from '@calab/project';
import { onMarksChanged, setMarks } from './review-marks.ts';
import { opened, session } from './project-store.ts';
import { folderWritable, writableProjectDir } from './project-write.ts';
import {
  boxesOf,
  emptyRecord,
  parseRecord,
  recordPath,
  recordText,
  withBoxes,
  type QcRecord,
} from './qc-record.ts';

/** The records read or written this page, by project and session. */
const records = new Map<string, QcRecord>();
const [version, setVersion] = createSignal(0);
const key = (project: string, session: string) => `${project}/${session}`;

async function readSaved(sessionId: string): Promise<QcRecord | null> {
  const p = opened();
  if (!p) return null;
  try {
    const file = await dataFile(p.folder, `${PROJECT_DIR}/${recordPath(sessionId)}`);
    return parseRecord(JSON.parse(await file.text()));
  } catch {
    return null; // No record yet, or one that cannot be read.
  }
}

/** Write a session's record into the project folder, when it can be written. */
async function write(project: string, sessionId: string, record: QcRecord): Promise<void> {
  const p = opened();
  if (!p?.folder.handle || p.folder.rootName !== project || !folderWritable()) return;
  const dir = await writableProjectDir(p.folder.handle);
  if (!dir) return;
  const qcDir = await dir.getDirectoryHandle('qc', { create: true });
  await writeTextFile(qcDir, recordPath(sessionId).slice('qc/'.length), recordText(record));
}

/** A session's record as this page holds it (reactive); empty before anything is read or marked. */
export function recordOf(project: string, sessionId: string): QcRecord {
  version();
  return records.get(key(project, sessionId)) ?? emptyRecord();
}

/**
 * Change a session's record and save it. Call inside a click: writing the folder may ask for
 * permission. Without a writable folder the change lasts for this page.
 */
export function updateRecord(
  project: string,
  sessionId: string,
  change: (r: QcRecord) => QcRecord,
): void {
  const next = change(untrack(() => recordOf(project, sessionId)));
  records.set(key(project, sessionId), next);
  setVersion((v) => v + 1);
  write(project, sessionId, next).catch((e: unknown) => {
    console.warn('The QC record was not saved:', e);
  });
}

createRoot(() => {
  createEffect(
    on(
      () => session(),
      (s) => {
        const p = opened();
        if (!s || !p) return;
        const project = p.folder.rootName;
        void readSaved(s.session).then((saved) => {
          const record = saved ?? s.folder?.qc ?? null;
          if (!record || session()?.session !== s.session) return;
          records.set(key(project, s.session), record);
          setVersion((v) => v + 1);
          setMarks(project, s.session, boxesOf(record));
        });
      },
    ),
  );
});

onMarksChanged((project, sessionId, boxes) => {
  updateRecord(project, sessionId, (r) => withBoxes(r, boxes));
});
