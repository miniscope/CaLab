// The upload of one new share: hash every file, create the share, upload each
// file straight to storage, then finish it (docs/superpowers/plans/
// 2026-12-08-calab-shares.md, "C: apps/storage").
//
// Pause aborts the requests in flight; Resume calls uploadShareFile again, and
// the server's list of parts already stored lets a large file pick up where it
// stopped. The share id and its file list are kept in localStorage, so after a
// reload the user picks the same files again and the upload resumes.

import { createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import {
  createRateTracker,
  PROGRESS_THROTTLE_MS,
  throttle,
  type NewShare,
  type ShareFile,
  type ShareKind,
} from '@calab/community';
import { api } from './api.ts';
import { stagedKinds, type IncomingFile, type StagedFile } from './staged.ts';

/** Everything of a new share except its files and kinds (those come from the staged files). */
export type ShareDraft = Omit<NewShare, 'files' | 'kinds'>;

export type JobPhase =
  'idle' | 'hashing' | 'creating' | 'uploading' | 'paused' | 'finishing' | 'done' | 'failed';

export type FileState = 'waiting' | 'hashing' | 'uploading' | 'done';

export interface FileProgress {
  name: string;
  bytes: number;
  /** Bytes hashed so far. */
  hashed: number;
  /** Bytes stored so far. */
  sent: number;
  state: FileState;
}

/** An unfinished share, kept in localStorage so the upload can resume after a reload. */
export interface UploadRecord {
  v: 1;
  user_id: string;
  share_id: string;
  title: string;
  files: (ShareFile & { path: string; last_modified: number })[];
  /** Names of the files already stored. */
  done: string[];
  created_at: string;
}

export const UPLOAD_RECORD_KEY = 'calab-storage-upload-v1';

function readRecord(storage: Storage | null): UploadRecord | null {
  try {
    const raw = storage?.getItem(UPLOAD_RECORD_KEY);
    if (!raw) return null;
    const r = JSON.parse(raw) as UploadRecord;
    return r && r.v === 1 && typeof r.share_id === 'string' && Array.isArray(r.files) ? r : null;
  } catch {
    return null;
  }
}

function writeRecord(storage: Storage | null, r: UploadRecord | null): void {
  try {
    if (r) storage?.setItem(UPLOAD_RECORD_KEY, JSON.stringify(r));
    else storage?.removeItem(UPLOAD_RECORD_KEY);
  } catch {
    // Storage full or blocked: the upload still runs, it only cannot resume after a reload.
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** `file` under its name in the share (a File wrapping the same bytes, nothing copied). */
function asNamed(file: File, name: string): File {
  return file.name === name
    ? file
    : new File([file], name, { type: file.type, lastModified: file.lastModified });
}

/**
 * Match files picked again after a reload to an unfinished share: by folder
 * path, else by name, and the size must agree. Returns the files in the
 * share's order, or the names still missing.
 */
export function matchRecordFiles(
  record: UploadRecord,
  picked: readonly IncomingFile[],
): { files: File[]; missing: string[] } {
  const files: File[] = [];
  const missing: string[] = [];
  for (const f of record.files) {
    const hit =
      picked.find((p) => p.path === f.path && p.file.size === f.bytes) ??
      picked.find((p) => p.file.name === f.name && p.file.size === f.bytes) ??
      picked.find(
        (p) =>
          (p.path.split('/').pop() ?? '') === (f.path.split('/').pop() ?? '') &&
          p.file.size === f.bytes,
      );
    if (hit) files.push(hit.file);
    else missing.push(f.name);
  }
  return { files, missing };
}

export interface UploadJobOptions {
  /** The signed-in user's id: a saved unfinished share belongs to one user. */
  userId: () => string | null;
  /** Called once a share is uploaded and finished (refresh the list). */
  onFinished?: (shareId: string) => void;
  /** Where the unfinished share is kept (default localStorage). */
  storage?: Storage | null;
  /** Clock for speed and time left, ms (tests pin it). Default `Date.now`. */
  now?: () => number;
  /** Least time between progress updates of the UI, ms (default ~4 per second). */
  throttleMs?: number;
}

export type UploadJob = ReturnType<typeof createUploadJob>;

export function createUploadJob(opts: UploadJobOptions) {
  const storage =
    opts.storage !== undefined
      ? opts.storage
      : typeof localStorage === 'undefined'
        ? null
        : localStorage;
  const [phase, setPhase] = createSignal<JobPhase>('idle');
  const [error, setError] = createSignal<string | null>(null);
  const [shareId, setShareId] = createSignal<string | null>(null);
  const [files, setFiles] = createStore<FileProgress[]>([]);
  const [record, setRecordSignal] = createSignal<UploadRecord | null>(readRecord(storage));

  /** The share's files, under their names in the share, while a job runs. */
  let blobs: File[] = [];
  let controller: AbortController | null = null;

  // Progress arrives per chunk (hashing) or per network event (upload); it is
  // kept here and reaches the store (and the UI) at most ~4 times a second.
  const now = opts.now ?? Date.now;
  const tracker = createRateTracker();
  const [rate, setRate] = createSignal<number | null>(null);
  let rawHashed: number[] = [];
  let rawSent: number[] = [];
  let measuring: 'hashed' | 'sent' = 'hashed';

  function writeProgress(): void {
    setFiles(
      produce((list) => {
        list.forEach((f, i) => {
          if (rawHashed[i] !== undefined) f.hashed = rawHashed[i];
          if (rawSent[i] !== undefined) f.sent = rawSent[i];
        });
      }),
    );
    const raw = measuring === 'hashed' ? rawHashed : rawSent;
    tracker.add(
      now(),
      raw.reduce((a, b) => a + b, 0),
    );
    setRate(tracker.rate());
  }
  const progressed = throttle(writeProgress, opts.throttleMs ?? PROGRESS_THROTTLE_MS, now);

  /** Start measuring a new phase (hashing, or an upload run). */
  function measure(what: 'hashed' | 'sent'): void {
    progressed.cancel();
    measuring = what;
    tracker.reset();
    setRate(null);
    rawHashed = files.map((f) => f.hashed);
    rawSent = files.map((f) => f.sent);
    tracker.add(
      now(),
      (what === 'hashed' ? rawHashed : rawSent).reduce((a, b) => a + b, 0),
    );
  }

  /** Write the latest progress now (before a file is marked done, or on stop). */
  function settleProgress(): void {
    progressed.cancel();
    writeProgress();
  }

  /** Seconds left at the current speed for `remainingBytes`, or null when unknown. */
  const etaFor = (remainingBytes: number): number | null => {
    const r = rate();
    return r === null || r <= 0 ? null : Math.max(0, remainingBytes) / r;
  };

  const setRecord = (r: UploadRecord | null) => {
    writeRecord(storage, r);
    setRecordSignal(r);
  };

  /** The saved unfinished share of the signed-in user (null when none, or while it runs). */
  const pending = (): UploadRecord | null => {
    const r = record();
    if (!r || r.user_id !== opts.userId()) return null;
    return phase() === 'idle' ? r : null;
  };

  const busy = () => ['hashing', 'creating', 'uploading', 'finishing'].includes(phase());
  /** True while leaving the page would stop or strand an upload. */
  const atRisk = () => busy() || phase() === 'paused';

  const totalBytes = () => files.reduce((s, f) => s + f.bytes, 0);
  const hashedFraction = () => {
    const t = totalBytes();
    return t === 0 ? 0 : files.reduce((s, f) => s + f.hashed, 0) / t;
  };
  const sentFraction = () => {
    const t = totalBytes();
    return t === 0 ? 0 : files.reduce((s, f) => s + f.sent, 0) / t;
  };

  function reset(): void {
    controller?.abort();
    controller = null;
    progressed.cancel();
    rawHashed = [];
    rawSent = [];
    tracker.reset();
    setRate(null);
    blobs = [];
    setFiles([]);
    setShareId(null);
    setError(null);
    setPhase('idle');
  }

  /** Hash, create and upload a new share. Resolves when it is done, paused or failed. */
  async function start(draft: ShareDraft, staged: readonly StagedFile[]) {
    if (busy()) return;
    const user = opts.userId();
    if (!user) {
      setError('Please sign in first.');
      setPhase('failed');
      return;
    }
    blobs = staged.map((s) => asNamed(s.file, s.name));
    setFiles(
      staged.map((s) => ({
        name: s.name,
        bytes: s.file.size,
        hashed: 0,
        sent: 0,
        state: 'waiting',
      })),
    );
    setError(null);
    setShareId(null);
    controller = new AbortController();
    const signal = controller.signal;

    // 1. Hash every file.
    setPhase('hashing');
    measure('hashed');
    const shareFiles: ShareFile[] = [];
    try {
      for (let i = 0; i < staged.length; i++) {
        setFiles(i, 'state', 'hashing');
        const sha256 = await api.sha256File(staged[i].file, {
          signal,
          onProgress: (done) => {
            rawHashed[i] = done;
            progressed();
          },
        });
        rawHashed[i] = staged[i].file.size;
        settleProgress();
        setFiles(i, { hashed: staged[i].file.size, state: 'waiting' });
        shareFiles.push({
          name: staged[i].name,
          bytes: staged[i].file.size,
          sha256,
          kind: staged[i].kind as ShareKind,
        });
      }
    } catch (err) {
      if (signal.aborted) reset();
      else fail(`Could not read a file: ${errorText(err)}`);
      return;
    }
    settleProgress();

    // 2. Create the share.
    setPhase('creating');
    let id: string;
    try {
      id = await api.createShare({ ...draft, kinds: stagedKinds(staged), files: shareFiles });
    } catch (err) {
      fail(errorText(err));
      return;
    }
    setShareId(id);
    setRecord({
      v: 1,
      user_id: user,
      share_id: id,
      title: draft.title,
      files: shareFiles.map((f, i) => ({
        ...f,
        path: staged[i].path,
        last_modified: staged[i].file.lastModified,
      })),
      done: [],
      created_at: new Date().toISOString(),
    });

    // 3. and 4. Upload, then finish.
    await runUploads();
  }

  function fail(message: string): void {
    controller = null;
    setError(message);
    setPhase('failed');
  }

  async function runUploads(): Promise<void> {
    const id = shareId();
    if (!id) return;
    controller = new AbortController();
    const signal = controller.signal;
    setError(null);
    setPhase('uploading');
    measure('sent');
    try {
      for (let i = 0; i < files.length; i++) {
        if (files[i].state === 'done') continue;
        rawSent[i] = 0;
        setFiles(i, { state: 'uploading', sent: 0 });
        await api.uploadShareFile(id, blobs[i], {
          signal,
          onProgress: (sent) => {
            rawSent[i] = sent;
            progressed();
          },
        });
        rawSent[i] = files[i].bytes;
        settleProgress();
        setFiles(i, { state: 'done', sent: files[i].bytes });
        const r = record();
        if (r && r.share_id === id) setRecord({ ...r, done: [...r.done, files[i].name] });
      }
      signal.throwIfAborted();
      setPhase('finishing');
      await api.finishShare(id);
    } catch (err) {
      settleProgress();
      setRate(null);
      if (signal.aborted) {
        setFiles(
          produce((list) => {
            for (const f of list) if (f.state === 'uploading') f.state = 'waiting';
          }),
        );
        setPhase('paused');
      } else {
        fail(errorText(err));
      }
      return;
    }
    controller = null;
    setRecord(null);
    setPhase('done');
    opts.onFinished?.(id);
  }

  /** Stop the upload; Resume continues it. */
  function pause(): void {
    if (phase() === 'uploading' || phase() === 'hashing') controller?.abort();
  }

  /** Continue a paused or failed upload of a created share. */
  async function resume(): Promise<void> {
    if (busy() || !shareId()) return;
    await runUploads();
  }

  /**
   * Resume the saved unfinished share with the files picked again. Returns the
   * names still missing (nothing starts then).
   */
  async function resumeSaved(picked: readonly IncomingFile[]): Promise<string[]> {
    const r = pending();
    if (!r) return [];
    const { files: matched, missing } = matchRecordFiles(r, picked);
    if (missing.length > 0) return missing;
    blobs = matched.map((f, i) => asNamed(f, r.files[i].name));
    setFiles(
      r.files.map((f) => {
        const done = r.done.includes(f.name);
        return {
          name: f.name,
          bytes: f.bytes,
          hashed: f.bytes,
          sent: done ? f.bytes : 0,
          state: done ? ('done' as const) : ('waiting' as const),
        };
      }),
    );
    setShareId(r.share_id);
    await runUploads();
    return [];
  }

  /** Delete the saved unfinished share (or the one that failed or is paused) and forget it. */
  async function discard(): Promise<void> {
    const id = shareId() ?? pending()?.share_id ?? null;
    controller?.abort();
    if (id) await api.deleteShare(id);
    setRecord(null);
    reset();
  }

  /** Forget the saved unfinished share without deleting it (it is removed after 48 hours). */
  function forget(): void {
    setRecord(null);
  }

  return {
    phase,
    error,
    shareId,
    files,
    busy,
    atRisk,
    pending,
    totalBytes,
    hashedFraction,
    sentFraction,
    /** Bytes per second over the last ~20 s of the running phase, or null (too early). */
    rate,
    etaFor,
    start,
    pause,
    resume,
    resumeSaved,
    discard,
    forget,
    reset,
  };
}
