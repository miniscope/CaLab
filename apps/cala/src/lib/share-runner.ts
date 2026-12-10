/**
 * Sharing a recording, end to end (docs/data-sharing.md), without the DOM:
 *
 *   1. limits: `getShareLimits` up front; a recording that cannot fit (per
 *      share, open shares, the sharer's storage, the bucket) is refused before
 *      anything is encoded;
 *   2. encode: the share worker turns the recording into CALARAW1 chunks;
 *      each is stored locally (OPFS) before the worker may run further ahead;
 *   3. hash: SHA-256 of every file (`sha256File`);
 *   4. create: with every file's exact size and hash known, register the share
 *      (`createShare`, app `cala`, kind `raw-imaging`; the edge function
 *      checks every limit again);
 *   5. upload: each file with `uploadShareFile` (one PUT, or multipart with
 *      resume), in order;
 *   6. finish: the edge function checks the files (`finishShare`); the local
 *      copies go.
 *
 * Encoding comes first because a share declares its files, their exact sizes
 * and hashes up front, and a chunk's size is only known once it is compressed.
 *
 * Everything outside is injected (the worker, the share API, the local store),
 * so the tests drive it with fakes. Cancel aborts the step under way and
 * deletes a share already created. A failed hash, create, upload or finish
 * keeps the local files and can be resumed (`resume`) or dropped (`discard`).
 */
import type {
  NewShare,
  ShareLimits,
  ShareStatus,
  Sha256FileOptions,
  UploadShareFileOptions,
} from '@calab/community';
import { newPoolError } from '@calab/community';
import { calarawChunkName } from '@calab/io';
import type { FrameSourceInfo } from './frame-source.ts';
import type {
  ShareEncodeInput,
  ShareWorkerEvent,
  ShareWorkerRequest,
} from '../workers/share-types.ts';

/** Expected lossless compression ratio of miniscope video (docs/data-sharing.md, Codec). */
export const EXPECTED_COMPRESSION = 1.65;

/** Expected compressed size of a recording, bytes. */
export function estimateShareBytes(
  frames: number,
  width: number,
  height: number,
  bytesPerPixel: number,
): number {
  return Math.ceil((frames * width * height * bytesPerPixel) / EXPECTED_COMPRESSION);
}

// ---------------------------------------------------------------------------
// Injected parts
// ---------------------------------------------------------------------------

/** The share worker as the runner uses it (a `Worker`, or a fake). */
export interface WorkerLike {
  postMessage(msg: ShareWorkerRequest, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ShareWorkerEvent>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate(): void;
}

/** The `@calab/community` share calls the runner needs. */
export interface ShareRunnerApi {
  getShareLimits(): Promise<ShareLimits>;
  sha256File(blob: Blob, opts?: Sha256FileOptions): Promise<string>;
  createShare(share: NewShare): Promise<string>;
  uploadShareFile(
    shareId: string,
    file: Blob & { name: string },
    opts?: UploadShareFileOptions,
  ): Promise<void>;
  finishShare(shareId: string): Promise<ShareStatus>;
  deleteShare(shareId: string): Promise<void>;
}

/** Where the encoded files wait for the upload (OPFS in the app). */
export interface ShareFileStore {
  write(name: string, bytes: Uint8Array): Promise<void>;
  /** A stored file, read lazily (only the slices asked for are loaded). */
  file(name: string): Promise<Blob>;
  /** Delete one file; a missing file is fine. */
  remove(name: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export type SharePhase =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'encoding'; frames: number; totalFrames: number; chunks: number; bytes: number }
  | {
      kind: 'hashing';
      /** 0-based index of the file being hashed, of `count`. */
      index: number;
      count: number;
      name: string;
      /** Bytes hashed so far over every file, of `totalBytes`. */
      doneBytes: number;
      totalBytes: number;
      /** Bytes hashed so far of this file, of `fileBytes`. */
      fileDone: number;
      fileBytes: number;
    }
  | { kind: 'creating'; files: number; bytes: number }
  | {
      kind: 'uploading';
      shareId: string;
      /** 0-based index of the file being sent, of `count`. */
      index: number;
      count: number;
      name: string;
      /** Bytes stored so far over every file, of `totalBytes` (may go down: a part is retried). */
      sentBytes: number;
      totalBytes: number;
      /** Bytes stored so far of this file, of `fileBytes`. */
      fileDone: number;
      fileBytes: number;
    }
  | { kind: 'finishing'; shareId: string }
  | { kind: 'done'; shareId: string; bytes: number }
  | { kind: 'cancelled' }
  /** `resumable`: the encoded files are kept, `resume` continues where it failed. */
  | { kind: 'error'; message: string; resumable: boolean };

/** The biology and optics fields of a cala share (its `meta`), with the recording's facts. */
export type RecordingMeta = {
  indicator: string;
  species: string;
  brain_region: string;
  scope: string;
  expression: string | null;
  preparation: string | null;
  behavior: string | null;
  depth_um: number | null;
  led_power: string | null;
  fps: number;
  width: number;
  height: number;
  n_frames: number;
  bytes_per_pixel: 1 | 2;
  cala_version: string;
  dataset_hash: string | null;
};

/** What `create` gets besides the files; app and kinds are always `cala` / `raw-imaging`. */
/** `benchmark_ok` is not asked: the use disclaimer covers it, so the runner always sends true. */
/** `terms_version`: the sharing terms the sharer agreed to with the terms box (`SHARE_TERMS_VERSION`). */
export type ShareRequest = Omit<NewShare, 'app' | 'kinds' | 'files' | 'meta' | 'benchmark_ok'> & {
  meta: RecordingMeta;
};

/** What to share. */
export interface ShareJob {
  /** The sharer's answers (consent included), with the recording's facts in `meta`. */
  share: ShareRequest;
  /** The worker's input: the recording and its expected geometry. */
  encode: ShareEncodeInput;
  /** The contents of `timeStamps.csv`, if the recording has one (uploaded as is). */
  timestamps?: Uint8Array;
  /** `meta.json` (see `buildMetaJson`). */
  metaJson: Uint8Array;
}

/** Thrown for a share the runner refuses before anything is uploaded. */
export class ShareRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShareRefused';
  }
}

class Cancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

function messageOf(err: unknown): string {
  if (err instanceof DOMException && err.name === 'QuotaExceededError') {
    return 'Not enough browser storage for the encoded recording. Free disk space (or storage for this site) and try again.';
  }
  return err instanceof Error ? err.message : String(err);
}

/** Checks that need nothing but the job: consent, the required fields, the recording's facts. */
export function checkJob(job: ShareJob): void {
  const s = job.share;
  const m = s.meta;
  const e = job.encode.expect;
  if (!s.terms_accepted || !s.rights_attested || !s.protocol_attested) {
    throw new ShareRefused(
      'Agree to the sharing terms, and confirm that you may share the data and that it was recorded under an approved protocol.',
    );
  }
  if (!s.title.trim()) throw new ShareRefused('The share needs a title.');
  if (!s.credit_name?.trim() || !s.credit_lab?.trim()) {
    throw new ShareRefused('Your name and lab are required, for credit.');
  }
  if (!m.indicator.trim() || !m.species.trim() || !m.brain_region.trim() || !m.scope.trim()) {
    throw new ShareRefused('Indicator, species, brain region and scope are required.');
  }
  const bpp = e.bitDepth === 16 ? 2 : 1;
  if (
    m.width !== e.width ||
    m.height !== e.height ||
    m.n_frames !== e.frameCount ||
    m.bytes_per_pixel !== bpp
  ) {
    throw new ShareRefused('The metadata does not match the recording.');
  }
  if (!(Number.isFinite(job.encode.fps) && job.encode.fps > 0) || m.fps !== job.encode.fps) {
    throw new ShareRefused('The frame rate must be a positive number.');
  }
}

/**
 * Why a share of `bytes` cannot be created now, or null if it fits every limit.
 * `about`: `bytes` is an estimate (the message says "about").
 */
export function limitsError(limits: ShareLimits, bytes: number, about = false): string | null {
  const size = `${about ? 'about ' : ''}${formatBytes(bytes)}`;
  if (bytes > limits.max_share_bytes) {
    return `This recording is ${size} compressed, above the ${formatBytes(limits.max_share_bytes)} limit per share.`;
  }
  if (limits.open_used >= limits.open_max) {
    return `You already have ${limits.open_used} shares uploading or awaiting review, the most allowed at a time. Wait for the review, or delete one on the Storage page.`;
  }
  const { used, limit } = limits.user;
  if (used + bytes > limit) {
    return `This recording (${size}) does not fit your storage: ${formatBytes(used)} of ${formatBytes(limit)} used.`;
  }
  if (bytes > limits.global_free) {
    return 'CaLab storage is nearly full; please contact the CaLab team.';
  }
  return newPoolError(limits, bytes);
}

/** "1.2 TB", "1.2 GB", "340 MB", "12 kB" (binary units). */
export function formatBytes(n: number): string {
  if (n >= 1024 ** 4) return `${(n / 1024 ** 4).toFixed(1)} TB`;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} kB`;
}

// ---------------------------------------------------------------------------
// meta.json
// ---------------------------------------------------------------------------

/** The last path segment: no folders ever leave the machine. */
export function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

/**
 * `meta.json`: cala version, the source files' base names and the frame source's
 * facts. `format` is the file format's id, kept as is for every reader.
 */
export function buildMetaJson(info: FrameSourceInfo, calaVersion: string, fps: number): Uint8Array {
  const doc = {
    format: 'cala-donation-meta',
    version: 1,
    cala_version: calaVersion,
    source_files: info.files.map((f) => ({ name: baseName(f.name), frames: f.frames })),
    frame_source: {
      width: info.width,
      height: info.height,
      bitDepth: info.bitDepth,
      fps,
      fpsSource: info.fpsSource,
      fpsFromMetadata: info.fpsFromMetadata,
      fpsFromTimestamps: info.fpsFromTimestamps,
      frameCount: info.frameCount,
      fourcc: info.fourcc,
      bottomUp: info.bottomUp,
      timestampCount: info.timestampCount,
      device: info.device ?? null,
      // Where each session starts (names left out: they are folder paths).
      sessions: info.sessions?.map((s) => ({ startFrame: s.startFrame, frameCount: s.frameCount })),
    },
  };
  return new TextEncoder().encode(JSON.stringify(doc, null, 2));
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export interface ShareRunnerDeps {
  /** A fresh share worker (one per share). */
  worker: () => WorkerLike;
  api: ShareRunnerApi;
  store: ShareFileStore;
  onState?: (s: SharePhase) => void;
}

/** One file of the share as kept locally: its hash once computed. */
interface LocalFile {
  name: string;
  bytes: number;
  sha256: string | null;
}

interface Stored {
  files: LocalFile[];
  /** Files in memory (timestamps, meta.json): not written to the store. */
  inline: Map<string, Uint8Array>;
}

export class ShareRunner {
  private readonly deps: ShareRunnerDeps;
  private state: SharePhase = { kind: 'idle' };
  private worker: WorkerLike | null = null;
  private abort: AbortController | null = null;
  private cancelled = false;
  private running = false;
  private job: ShareJob | null = null;
  private limits: ShareLimits | null = null;
  private stored: Stored | null = null;
  private shareId: string | null = null;
  /** Files uploaded so far, in order. */
  private sent = 0;

  constructor(deps: ShareRunnerDeps) {
    this.deps = deps;
  }

  phase(): SharePhase {
    return this.state;
  }

  /** True while a run or resume is under way. */
  busy(): boolean {
    return this.running;
  }

  private set(s: SharePhase): void {
    this.state = s;
    this.deps.onState?.(s);
  }

  /** Check the limits, encode, hash, create, upload and finish. Resolves with the final phase (never rejects). */
  async run(job: ShareJob): Promise<SharePhase> {
    if (this.running) throw new Error('A share is already running.');
    this.job = job;
    this.limits = null;
    this.stored = null;
    this.shareId = null;
    this.sent = 0;
    this.cancelled = false;
    this.running = true;
    try {
      checkJob(job);
      this.set({ kind: 'checking' });
      this.limits = await this.deps.api.getShareLimits();
      this.checkCancel();
      const e = job.encode.expect;
      const bpp = e.bitDepth === 16 ? 2 : 1;
      const estimate = estimateShareBytes(e.frameCount, e.width, e.height, bpp);
      const refused = limitsError(this.limits, estimate, true);
      if (refused) throw new ShareRefused(refused);
      this.stored = await this.encode(job, this.limits);
    } catch (err) {
      this.running = false;
      await this.dropLocal();
      if (err instanceof Cancelled || this.cancelled) this.set({ kind: 'cancelled' });
      else this.set({ kind: 'error', message: messageOf(err), resumable: false });
      return this.state;
    }
    this.running = false;
    return this.resume();
  }

  /** After an error with `resumable`: hash what is left, create (if not yet), upload what is left, finish. */
  async resume(): Promise<SharePhase> {
    const job = this.job;
    const stored = this.stored;
    if (this.running || !job || !stored) return this.state;
    this.running = true;
    this.cancelled = false;
    this.abort = new AbortController();
    try {
      await this.upload(job, stored, this.abort.signal);
      this.running = false;
      const bytes = stored.files.reduce((a, f) => a + f.bytes, 0);
      const id = this.shareId!;
      await this.dropLocal();
      this.set({ kind: 'done', shareId: id, bytes });
    } catch (err) {
      this.running = false;
      if (err instanceof Cancelled || this.cancelled) {
        await this.discard();
        this.set({ kind: 'cancelled' });
      } else if (err instanceof ShareRefused) {
        await this.dropLocal();
        this.set({ kind: 'error', message: err.message, resumable: false });
      } else {
        this.set({ kind: 'error', message: messageOf(err), resumable: true });
      }
    } finally {
      this.abort = null;
    }
    return this.state;
  }

  /** Stop the step under way; a share already created is deleted. */
  cancel(): void {
    this.cancelled = true;
    this.worker?.postMessage({ type: 'cancel' });
    this.abort?.abort(new Cancelled());
  }

  /** Drop a failed share: delete it if created, delete the local files. */
  async discard(): Promise<void> {
    const id = this.shareId;
    this.shareId = null;
    if (id) {
      try {
        await this.deps.api.deleteShare(id);
      } catch {
        // It stays in "My shared recordings" and on the Storage page, where it can be deleted.
      }
    }
    await this.dropLocal();
    if (this.state.kind === 'error') this.set({ kind: 'idle' });
  }

  private async dropLocal(): Promise<void> {
    const stored = this.stored;
    this.stored = null;
    if (!stored) return;
    for (const f of stored.files) {
      if (stored.inline.has(f.name)) continue;
      try {
        await this.deps.store.remove(f.name);
      } catch {
        // best effort; the app sweeps unowned OPFS files later
      }
    }
  }

  // ---- encode ----

  private encode(job: ShareJob, limits: ShareLimits): Promise<Stored> {
    const total = job.encode.expect.frameCount;
    const files: LocalFile[] = [];
    // Partly written chunks are tracked here so a failure can delete them.
    this.stored = { files, inline: new Map() };
    let bytes = 0;
    let frames = 0;
    this.set({ kind: 'encoding', frames: 0, totalFrames: total, chunks: 0, bytes: 0 });
    return new Promise<Stored>((resolve, reject) => {
      const worker = this.deps.worker();
      this.worker = worker;
      let writes: Promise<void> = Promise.resolve();
      let settled = false;
      const finish = (err: unknown, value?: Stored): void => {
        if (settled) return;
        settled = true;
        this.worker = null;
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
        if (!err) resolve(value!);
        // A failure waits for the write under way, so the cleanup that follows sees every file.
        else
          void writes.then(
            () => reject(err),
            () => reject(err),
          );
      };
      const fail = (err: unknown): void => {
        worker.postMessage({ type: 'cancel' });
        finish(err);
      };
      const progress = (): void =>
        this.set({ kind: 'encoding', frames, totalFrames: total, chunks: files.length, bytes });
      worker.onerror = (e) => finish(new Error(e.message || 'The sharing worker failed.'));
      worker.onmessage = (e) => {
        const msg = e.data;
        switch (msg.type) {
          case 'progress':
            frames = msg.frames;
            progress();
            return;
          case 'chunk': {
            const name = calarawChunkName(msg.index);
            const size = msg.bytes.length;
            bytes += size;
            if (bytes > limits.max_share_bytes) {
              fail(
                new ShareRefused(
                  `The compressed recording is larger than the ${formatBytes(limits.max_share_bytes)} limit per share.`,
                ),
              );
              return;
            }
            const index = msg.index;
            writes = writes.then(async () => {
              if (settled) return;
              files.push({ name, bytes: size, sha256: null });
              await this.deps.store.write(name, msg.bytes);
              worker.postMessage({ type: 'ack', index });
              progress();
            });
            writes.catch((err: unknown) => fail(err));
            return;
          }
          case 'done':
            void writes.then(
              () => {
                if (this.cancelled) return fail(new Cancelled());
                if (files.length !== msg.chunks) {
                  return fail(
                    new Error(`Got ${files.length} chunks, the encoder made ${msg.chunks}.`),
                  );
                }
                const inline = new Map<string, Uint8Array>();
                if (job.timestamps) inline.set('timestamps.csv', job.timestamps);
                inline.set('meta.json', job.metaJson);
                for (const [name, b] of inline) files.push({ name, bytes: b.length, sha256: null });
                finish(null, { files, inline });
              },
              (err: unknown) => fail(err),
            );
            return;
          case 'cancelled':
            finish(new Cancelled());
            return;
          case 'error':
            finish(new Error(msg.message));
            return;
        }
      };
      worker.postMessage({ type: 'start', input: job.encode });
      if (this.cancelled) worker.postMessage({ type: 'cancel' });
    });
  }

  // ---- hash, create, upload, finish ----

  /** A local file as a named Blob, checked against the size it was encoded with. */
  private async fileOf(stored: Stored, file: LocalFile): Promise<File> {
    const inline = stored.inline.get(file.name);
    const blob = inline ? new Blob([inline as BlobPart]) : await this.deps.store.file(file.name);
    if (blob.size !== file.bytes) {
      throw new ShareRefused(`${file.name} changed size since it was encoded.`);
    }
    // Wrapping a Blob in a File references its bytes; nothing is read here.
    return new File([blob], file.name);
  }

  private async upload(job: ShareJob, stored: Stored, signal: AbortSignal): Promise<void> {
    const { api } = this.deps;
    const totalBytes = stored.files.reduce((a, f) => a + f.bytes, 0);
    const count = stored.files.length;
    if (this.limits && totalBytes > this.limits.max_share_bytes) {
      throw new ShareRefused(
        `The shared recording is ${formatBytes(totalBytes)}, above the ${formatBytes(this.limits.max_share_bytes)} limit per share.`,
      );
    }

    let hashed = 0;
    for (let i = 0; i < count; i++) {
      const f = stored.files[i];
      if (f.sha256 === null) {
        this.checkCancel();
        const before = hashed;
        const progress = (done: number): void =>
          this.set({
            kind: 'hashing',
            index: i,
            count,
            name: f.name,
            doneBytes: before + done,
            totalBytes,
            fileDone: done,
            fileBytes: f.bytes,
          });
        progress(0);
        f.sha256 = await api.sha256File(await this.fileOf(stored, f), {
          signal,
          onProgress: progress,
        });
      }
      hashed += f.bytes;
    }

    if (!this.shareId) {
      this.set({ kind: 'creating', files: count, bytes: totalBytes });
      this.checkCancel();
      const s = job.share;
      this.shareId = await api.createShare({
        app: 'cala',
        kinds: ['raw-imaging'],
        title: s.title.trim(),
        notes: s.notes ?? null,
        meta: s.meta,
        files: stored.files.map((f) => ({
          name: f.name,
          bytes: f.bytes,
          sha256: f.sha256!,
          kind: 'raw-imaging' as const,
        })),
        benchmark_ok: true,
        terms_accepted: s.terms_accepted,
        rights_attested: s.rights_attested,
        protocol_attested: s.protocol_attested,
        terms_version: s.terms_version,
        credit_name: s.credit_name.trim(),
        credit_lab: s.credit_lab.trim(),
        contact_ok: s.contact_ok,
      });
      this.sent = 0;
    }
    const id = this.shareId;
    for (; this.sent < count; this.sent++) {
      const f = stored.files[this.sent];
      const index = this.sent;
      const before = stored.files.slice(0, index).reduce((a, x) => a + x.bytes, 0);
      const progress = (sent: number): void =>
        this.set({
          kind: 'uploading',
          shareId: id,
          index,
          count,
          name: f.name,
          sentBytes: before + sent,
          totalBytes,
          fileDone: sent,
          fileBytes: f.bytes,
        });
      this.checkCancel();
      progress(0);
      await api.uploadShareFile(id, await this.fileOf(stored, f), {
        signal,
        onProgress: progress,
      });
    }
    this.checkCancel();
    this.set({ kind: 'finishing', shareId: id });
    await api.finishShare(id);
  }

  private checkCancel(): void {
    if (this.cancelled) throw new Cancelled();
  }
}
