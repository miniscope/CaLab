/**
 * The factors inspector's Raw view on every frame: the frame re-read from the recording and
 * preprocessed by look-back's replay path (`LookbackReader.prepare`, in the replay-frame worker),
 * the same path the Final settle reads the file by. It applies the corrections as they stand at
 * the end of the run (the newest flat field, the recorded motion, each session's final back-half
 * state), not those in force when Discover first read the frame; `measureReplayGap` measures what
 * that changes against the compressor's kept input samples.
 *
 * When the run left nothing to replay from (`replayUnavailable`), or the recording cannot be
 * opened, the inspector falls back to the kept input samples (`keptInputFrames`).
 */
import type { FlatFieldMap } from './flat-field.ts';
import { replayGap, type FrameGap } from './factor-inspect.ts';
import { quantile } from './corr-distance.ts';
import type { RawFrames } from './factor-source.ts';
import type { RunSpan } from './run-record.ts';
import type { LookbackSource } from '../workers/lookback-types.ts';
import type { MainToReplay, ReplayOpen, ReplayToMain } from '../workers/replay-frame-types.ts';

/** What a finished Discover run left for replaying its frames (taken when its result is viewed). */
export interface ReplayInputs {
  /** The recording's files (null: a live stream, nothing to re-read). */
  source: LookbackSource | null;
  /** The run's resolved params (null: the run never resolved them). */
  params: string | null;
  /** Discover's record (`RunRecord.snapshot()`), and whether it has no gap. */
  record: RunSpan;
  complete: boolean;
  /** The run's newest flat-field map (null: none). */
  flat: FlatFieldMap | null;
  /** The newest back-half state of each session (empty: look-back was off, none was kept). */
  states: readonly { frame: number; state: Uint8Array }[];
}

/** What a Discover run leaves for replaying its frames, besides its files (`PipelineStore`). */
export type RunReplayInputs = Omit<ReplayInputs, 'source'>;

/** A session on the run's frame axis: frames `[start, start + frames)`. */
export interface ReplaySpan {
  start: number;
  frames: number;
}

/** Why the frames of `span` cannot be replayed from `inputs` (null: they can). */
export function replayUnavailable(inputs: ReplayInputs, span: ReplaySpan): string | null {
  const end = span.start + span.frames;
  if (!inputs.source) return 'This run read a live stream: there is no file to re-read.';
  if (inputs.params === null) return "The run's params were never resolved.";
  if (inputs.states.length === 0)
    return 'This run ran without look-back, so it kept no preprocessing state to replay from.';
  if (!inputs.complete) return 'Discover has a gap in its motion record.';
  if (inputs.record.dy.length < end)
    return `Discover's record stops at frame ${inputs.record.dy.length}, before the session's end.`;
  // A state after a batch of the session: `frame` is the stream frame after that batch.
  if (!inputs.states.some((s) => s.frame > span.start && s.frame <= end))
    return 'No preprocessing state was kept for this session.';
  return null;
}

/** Frames read ahead of the one asked for. */
export const READ_AHEAD = 4;
/** Frames before the one asked for that stay held (a step back is drawn at once). */
export const KEEP_BEHIND = 2;

/** The slice of a `Worker` the replay frames use (a fake in tests). */
export interface ReplayWorkerLike {
  postMessage(msg: MainToReplay, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ReplayToMain>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  terminate(): void;
}

/** A read the newest `read` call no longer needs, dropped from the worker's queue. */
export class ReadCancelled extends Error {
  constructor(frame: number) {
    super(`The read of frame ${frame} was cancelled.`);
  }
}

interface Entry {
  id: number;
  frame: number;
  promise: Promise<Float32Array>;
  /** Kept by `readOnce` only: never cancelled or trimmed by `read`. */
  once: boolean;
}

/**
 * Every frame of `span` as its replay frame (`RawFrames` with `everyFrame`), from a replay-frame
 * worker the caller opened (`openReplayFrames`). `read(f)` also asks for the `READ_AHEAD` frames
 * after `f` and cancels the queued reads outside `[f − KEEP_BEHIND, f + READ_AHEAD]`, so play
 * finds the next frames ready and a jump does not wait behind stale reads.
 */
export class ReplayFrames implements RawFrames {
  readonly everyFrame = true;
  private nextId = 0;
  private readonly entries = new Map<number, Entry>();
  private readonly pending = new Map<
    number,
    { resolve: (v: Float32Array) => void; reject: (e: Error) => void; frame: number }
  >();
  private closed = false;

  constructor(
    private readonly worker: ReplayWorkerLike,
    private readonly epoch: number,
    readonly span: ReplaySpan,
  ) {
    worker.onmessage = (e) => this.onMessage(e.data);
    // A crashed worker answers nothing more: every read waiting on it fails.
    worker.onerror = (e) => this.failAll(e.message || 'The replay-frame worker stopped.');
  }

  private failAll(message: string): void {
    for (const p of this.pending.values())
      p.reject(new Error(`Frame ${p.frame} could not be re-read: ${message}`));
    this.pending.clear();
    this.entries.clear();
  }

  private get end(): number {
    return this.span.start + this.span.frames;
  }

  has(frame: number): boolean {
    return Number.isInteger(frame) && frame >= this.span.start && frame < this.end;
  }

  nearest(frame: number, start: number, end: number): number | null {
    const lo = Math.max(start, this.span.start);
    const hi = Math.min(end, this.end) - 1;
    if (lo > hi) return null;
    return Math.max(lo, Math.min(hi, Math.round(frame)));
  }

  next(frame: number, end: number): number | null {
    const n = frame + 1;
    return n >= this.span.start && n < Math.min(end, this.end) ? n : null;
  }

  marks(): readonly number[] {
    return [];
  }

  read(frame: number): Promise<Float32Array | null> {
    if (!this.has(frame)) return Promise.resolve(null);
    const want = this.request(frame, false);
    for (let k = 1; k <= READ_AHEAD; k++) if (this.has(frame + k)) this.request(frame + k, false);
    this.trim(frame - KEEP_BEHIND, frame + READ_AHEAD);
    return want;
  }

  /** Frame `frame` alone, without read-ahead, never cancelled by `read` (the gap measurement). */
  readOnce(frame: number): Promise<Float32Array | null> {
    if (!this.has(frame)) return Promise.resolve(null);
    const held = this.entries.get(frame);
    if (held) return held.promise;
    const p = this.post(frame, true);
    // Not held once answered, unless a `read` asked for the same frame meanwhile.
    void p.then(
      () => {
        if (this.entries.get(frame)?.once) this.entries.delete(frame);
      },
      () => {},
    );
    return p;
  }

  /** Frames read or being read, ascending. */
  held(): number[] {
    return [...this.entries.keys()].sort((a, b) => a - b);
  }

  private request(frame: number, once: boolean): Promise<Float32Array> {
    const held = this.entries.get(frame);
    if (held) {
      held.once = held.once && once;
      return held.promise;
    }
    return this.post(frame, once);
  }

  private post(frame: number, once: boolean): Promise<Float32Array> {
    if (this.closed) return Promise.reject(new Error('The factors inspector was closed.'));
    const id = ++this.nextId;
    const promise = new Promise<Float32Array>((resolve, reject) =>
      this.pending.set(id, { resolve, reject, frame }),
    );
    // A cancelled or failed read is not kept: a later read asks again.
    promise.catch(() => {
      if (this.entries.get(frame)?.id === id) this.entries.delete(frame);
    });
    this.entries.set(frame, { id, frame, promise, once });
    this.worker.postMessage({ type: 'read', epoch: this.epoch, id, frame });
    return promise;
  }

  /** Cancels queued reads and drops held frames outside `[lo, hi]` (`readOnce` ones stay). */
  private trim(lo: number, hi: number): void {
    const cancel: number[] = [];
    for (const [f, e] of this.entries) {
      if (e.once || (f >= lo && f <= hi)) continue;
      this.entries.delete(f);
      if (this.pending.has(e.id)) cancel.push(e.id);
    }
    if (cancel.length > 0)
      this.worker.postMessage({ type: 'cancel', epoch: this.epoch, ids: cancel });
  }

  private onMessage(msg: ReplayToMain): void {
    if (msg.epoch !== this.epoch || msg.type === 'opened') return;
    if (msg.id === undefined) return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.type === 'frame') p.resolve(msg.pixels);
    else if (msg.type === 'cancelled') p.reject(new ReadCancelled(p.frame));
    else p.reject(new Error(`Frame ${p.frame} could not be re-read: ${msg.message}`));
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(new Error('The factors inspector was closed.'));
    this.pending.clear();
    this.entries.clear();
    this.worker.postMessage({ type: 'close', epoch: this.epoch });
    this.worker.terminate();
  }
}

let epochs = 0;

/** The `ReplayOpen` message of `inputs` (`replayUnavailable` must have passed). */
export function replayOpenOf(inputs: ReplayInputs): ReplayOpen {
  const r = inputs.record;
  return {
    source: inputs.source!,
    params: inputs.params!,
    rows: {
      dy: r.dy,
      dx: r.dx,
      flags: r.flags,
      flickerOffset: r.flickerOffset,
      flickerGain: r.flickerGain,
    },
    sessionTransforms: r.sessionTransforms ?? [],
    flat: inputs.flat,
    states: inputs.states.map((s) => ({ frame: s.frame, state: s.state })),
  };
}

/**
 * Open a replay-frame worker on `inputs` for the frames of `span`: resolves once the recording is
 * open, holds the span and the span's first frame was read (rejects with why not; the worker is
 * ended then).
 */
export function openReplayFrames(
  inputs: ReplayInputs,
  span: ReplaySpan,
  makeWorker: () => ReplayWorkerLike = () =>
    new Worker(new URL('../workers/replay-frame-worker.ts', import.meta.url), {
      type: 'module',
    }) as unknown as ReplayWorkerLike,
): Promise<ReplayFrames> {
  const why = replayUnavailable(inputs, span);
  if (why) return Promise.reject(new Error(why));
  const epoch = ++epochs;
  const worker = makeWorker();
  return new Promise<ReplayFrames>((resolve, reject) => {
    const fail = (message: string) => {
      worker.terminate();
      reject(new Error(message));
    };
    worker.onerror = (e) => fail(e.message || 'The replay-frame worker failed to start.');
    worker.onmessage = (e) => {
      const msg = e.data;
      if (msg.epoch !== epoch) return;
      if (msg.type === 'failed' && msg.id === undefined) fail(msg.message);
      else if (msg.type === 'opened') {
        if (msg.frameCount < span.start + span.frames)
          fail(
            `The recording holds ${msg.frameCount} frames; the session ends at ${span.start + span.frames}.`,
          );
        else {
          const frames = new ReplayFrames(worker, epoch, span);
          frames.readOnce(span.start).then(
            () => resolve(frames),
            (err: unknown) => {
              frames.dispose();
              reject(err instanceof Error ? err : new Error(String(err)));
            },
          );
        }
      }
    };
    worker.postMessage({ type: 'open', epoch, ...replayOpenOf(inputs) });
  });
}

/** Where the inspector's Raw view comes from. */
export type RawChoice =
  | { kind: 'replay'; frames: ReplayFrames }
  /** The kept input samples; `why`: why not the replay frames. */
  | { kind: 'samples'; frames: RawFrames; why: string };

/**
 * The Raw source of the inspector: the replay frames when the run left what they need and the
 * recording opens, else the kept input samples with the reason.
 */
export async function chooseRawFrames(o: {
  /** What the run left (null: `missing` says why there is nothing). */
  inputs: ReplayInputs | null;
  missing?: string;
  span: ReplaySpan;
  samples: RawFrames;
  open?: (inputs: ReplayInputs, span: ReplaySpan) => Promise<ReplayFrames>;
}): Promise<RawChoice> {
  const samples = (why: string): RawChoice => ({ kind: 'samples', frames: o.samples, why });
  if (!o.inputs) return samples(o.missing ?? 'The run left nothing to replay its frames from.');
  const why = replayUnavailable(o.inputs, o.span);
  if (why) return samples(why);
  try {
    return { kind: 'replay', frames: await (o.open ?? openReplayFrames)(o.inputs, o.span) };
  } catch (err) {
    return samples(
      `The recording could not be opened: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** The replay frames against the compressor's input at the kept samples (`measureReplayGap`). */
export interface ReplayGap {
  /** Per kept frame measured, ascending. */
  frames: ({ frame: number } & FrameGap)[];
  /** Medians over the frames of their median and p99 (NaN: no frame measured). */
  median: number;
  p99: number;
  /** Every measured frame was closest to its input unshifted. */
  aligned: boolean;
}

/** `ReplayGap` of per-frame gaps. */
export function summarizeGap(frames: ({ frame: number } & FrameGap)[]): ReplayGap {
  const sorted = (k: 'median' | 'p99') => frames.map((f) => f[k]).sort((a, b) => a - b);
  return {
    frames,
    median: quantile(sorted('median'), 0.5) ?? NaN,
    p99: quantile(sorted('p99'), 0.5) ?? NaN,
    aligned: frames.every((f) => f.shift[0] === 0 && f.shift[1] === 0),
  };
}

/**
 * The gap at each kept frame of `frames`, one frame at a time (`onFrame` after each, with the
 * summary so far). A frame whose replay or sample cannot be read is skipped. Stops early when
 * `stopped()` turns true.
 */
export async function measureReplayGap(o: {
  frames: readonly number[];
  replay: (frame: number) => Promise<Float32Array | null>;
  sample: (frame: number) => Promise<Float32Array | null>;
  sigma: Float32Array;
  width: number;
  height: number;
  onFrame?: (gap: ReplayGap) => void;
  stopped?: () => boolean;
}): Promise<ReplayGap> {
  const out: ({ frame: number } & FrameGap)[] = [];
  for (const frame of o.frames) {
    if (o.stopped?.()) break;
    const [replay, input] = await Promise.all([o.replay(frame).catch(() => null), o.sample(frame)]);
    if (!replay || !input) continue;
    const g = replayGap(replay, input, o.sigma, o.width, o.height);
    if (!g) continue;
    out.push({ frame, ...g });
    o.onFrame?.(summarizeGap(out));
  }
  return summarizeGap(out);
}
