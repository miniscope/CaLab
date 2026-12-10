/**
 * Frame worker: owns the wasm AVI parser and the `FrameSource` (so file
 * reads and decoding stay off the main thread) and answers random reads with
 * Transferables. During a run it is stage A of `pipeline-stages.ts` (read,
 * preprocess front half, flat-field apply), one job per `pipeline-step`
 * request, sent down to the motion worker over the `link` port; the trace
 * worker answers the request. In Extract a front helper worker (`link-front`) runs every
 * other process batch; this worker still sends every job down, in frame order.
 */
// First: relayed stage links (`?relay`) must reach their ports before `onmessage` sees anything.
import '../lib/relay-port.ts';
import { errMsg } from '../lib/errors.ts';
import { initCalaWasm } from '../lib/cala-wasm.ts';
import { FLAT_FIELD_MAX_QUEUE } from '../lib/flat-field.ts';
import type { FlatFieldBatch, FlatFieldSink, FlatFieldStart } from '../lib/flat-field-runner.ts';
import { PaceGate, PacedQueue } from '../lib/frame-pacer.ts';
import { FrameSource } from '../lib/frame-source.ts';
import { probeThumb, type ProbeThumb } from '../lib/probe-thumb.ts';
import { LiveSource, type SocketLike } from '../lib/live-source.ts';
import type { FrameReader } from '../lib/pipeline-types.ts';
import {
  FrontStage,
  jobTransferables,
  type FrontHelper,
  type FrontHelperBatch,
  type FrontHelperInit,
  type StageJob,
} from '../lib/pipeline-stages.ts';
import { FramePreviewSetting } from '../lib/frame-preview-setting.ts';
import { StagePool } from '../lib/stage-pool.ts';
import type {
  FrameRequest,
  FrameResponse,
  ProbeProgress,
  SessionProbeResult,
} from './frame-types.ts';
import type { FlatFieldDown, FlatFieldUp } from './flat-field-types.ts';
import type { FrontHelperSource, FrontToHelper, HelperToFront } from './front-helper-types.ts';
import type { StageFree, StageMsg, StageShifts } from './stage-types.ts';

let source: FrameSource | null = null;
/** How `source` was opened: what a front helper opens too. */
let sourceInput: FrontHelperSource | null = null;
/** A live source (the socket lives here): frames arrive while steps wait for them. */
let live: LiveSource | null = null;
let liveUrl: string | null = null;
/** Smooth pacing of a recording's Discover run, at the entry of the first stage (unpaced by default). */
const gate = new PaceGate();

/** The port to the motion worker (stage B), from `link`. */
let down: MessagePort | null = null;
let front: FrontStage | null = null;
/** The stage whose lost flat-field schedule was already reported (`repeatable-lost`). */
let flatLostSaid: FrontStage | null = null;
/** The view previewed for every frame (smooth playback); cleared at every run start. */
const framePreview = new FramePreviewSetting();
let frontPool: StagePool | null = null;
let epoch = 0;
/** Preprocessed-frame buffers between this stage and the motion stage. */
const FRONT_BUFFERS = 3;
/** With a front helper: one more, for the batch the helper holds. */
const HELPER_FRONT_BUFFERS = FRONT_BUFFERS + 1;

/** The port to the front helper worker (null: none linked; Extract runs every batch here). */
let helperPort: MessagePort | null = null;
let helper: PortFrontHelper | null = null;
/**
 * With a front helper: jobs leave for the motion worker in the order they were handed out, a
 * helper's batch once it answers. Bounded by the front pool (every job holds a buffer).
 */
let outChain: Promise<void> = Promise.resolve();
/** Counts pipeline stops: a chained job of a stopped run is not sent, nor its error reported. */
let runSeq = 0;

/** The front helper worker as stage A's `FrontHelper`, for one Extract run (`epoch`). */
class PortFrontHelper implements FrontHelper {
  private nextId = 0;
  private readonly waiting = new Map<
    number,
    { resolve: (b: FrontHelperBatch) => void; reject: (e: Error) => void }
  >();

  constructor(
    private readonly port: MessagePort,
    private readonly epoch: number,
    src: FrontHelperSource,
  ) {
    this.send({ type: 'open', epoch, source: src });
  }

  private send(msg: FrontToHelper, transfer: Transferable[] = []): void {
    this.port.postMessage(msg, transfer);
  }

  init(init: FrontHelperInit): void {
    this.send({ type: 'init', epoch: this.epoch, ...init }, [init.preState.buffer as ArrayBuffer]);
  }

  run(start: number, count: number, out: Float32Array): Promise<FrontHelperBatch> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.send({ type: 'batch', epoch: this.epoch, id, start, count, out }, [
        out.buffer as ArrayBuffer,
      ]);
    });
  }

  answer(msg: HelperToFront): void {
    if (msg.epoch !== this.epoch) return;
    const w = this.waiting.get(msg.id);
    if (!w) return;
    this.waiting.delete(msg.id);
    if (msg.type === 'failed') w.reject(new Error(msg.message));
    else w.resolve(msg);
  }

  /** The run ended or was replaced: the helper frees its recording; batches still out fail. */
  stop(): void {
    this.send({ type: 'stop', epoch: this.epoch });
    for (const w of this.waiting.values()) w.reject(new Error('The run was stopped.'));
    this.waiting.clear();
  }
}

// Online flat field: raw batches + shifts go to the flat-field worker over `flatPort` (the post is
// never waited for: see `PortSink`), its maps come back and are applied by stage A, on the
// frame-indexed schedule at a fixed frame (`FrontStage.flatSchedule`).
let flatPort: MessagePort | null = null;
let flatSink: PortSink | null = null;
let flatSession = 0;

/** The flat-field worker as stage A's sink: at most `FLAT_FIELD_MAX_QUEUE` batches unanswered. */
class PortSink implements FlatFieldSink {
  private outstanding = 0;

  constructor(
    private readonly port: MessagePort,
    readonly session: number,
  ) {}

  start(msg: FlatFieldStart): void {
    this.outstanding = 0;
    this.port.postMessage({ type: 'start', ...msg } satisfies FlatFieldDown, [msg.fovMask.buffer]);
  }

  ready(): boolean {
    return this.outstanding < FLAT_FIELD_MAX_QUEUE;
  }

  push(msg: FlatFieldBatch): void {
    this.outstanding++;
    this.port.postMessage({ type: 'batch', ...msg } satisfies FlatFieldDown, [
      msg.raw.buffer as ArrayBuffer,
      msg.dy.buffer as ArrayBuffer,
      msg.dx.buffer as ArrayBuffer,
    ]);
  }

  /** The recording ended: no batch follows (the worker then says its last map is out). */
  finish(): void {
    this.port.postMessage({ type: 'finish', session: this.session } satisfies FlatFieldDown);
  }

  stop(): void {
    this.port.postMessage({ type: 'stop' } satisfies FlatFieldDown);
  }

  acked(): void {
    if (this.outstanding > 0) this.outstanding--;
  }
}

const workerScope = globalThis as unknown as {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<FrameRequest>) => void) | null;
};

/** A probe reports its progress at most this often, ms (the setup page shows it at 2 Hz). */
const PROBE_PROGRESS_MS = 500;

function post(msg: FrameResponse, transfer: Transferable[] = []): void {
  workerScope.postMessage(msg, transfer);
}

/**
 * The setup page's thumbnail of `src`'s first frame; undefined for an empty recording or when the
 * frame cannot be read or reduced. Never throws and never logs: the thumbnail is display only, so
 * its failure leaves the probe's info intact.
 */
async function firstFrameThumb(src: FrameSource): Promise<ProbeThumb | undefined> {
  const { frameCount, width, height, bitDepth } = src.info;
  if (frameCount < 1) return undefined;
  try {
    return probeThumb(await src.readFrame(0), width, height, bitDepth);
  } catch {
    return undefined;
  }
}

/** The open recording: a folder or a live stream. */
function reader(): FrameReader {
  if (live) return live;
  if (!source) throw new Error('No recording is open.');
  return source;
}

function closeSources(): void {
  source?.dispose();
  source = null;
  sourceInput = null;
  live?.dispose();
  live = null;
}

/** Connect to the live source at `url` and wait for its hello. */
function openLive(url: string): Promise<LiveSource> {
  // A WebSocket's handlers take MessageEvents, which carry `data` as the source expects.
  return LiveSource.open(new WebSocket(url) as unknown as SocketLike, url);
}

function stopPipeline(): void {
  runSeq++;
  outChain = Promise.resolve();
  helper?.stop();
  helper = null;
  if (front) {
    front.dispose();
    front = null;
    frontPool = null;
    flatSink = null;
  }
  down?.postMessage({ type: 'stop', epoch } satisfies StageMsg);
}

async function handle(req: FrameRequest): Promise<void> {
  try {
    switch (req.type) {
      case 'open': {
        await initCalaWasm();
        stopPipeline();
        closeSources();
        liveUrl = null;
        source = await FrameSource.open(req.entries);
        sourceInput = { entries: req.entries };
        post({ type: 'opened', id: req.id, info: source.info });
        break;
      }
      case 'open-sessions': {
        await initCalaWasm();
        stopPipeline();
        closeSources();
        liveUrl = null;
        source = await FrameSource.openSessions(req.sessions);
        sourceInput = { sessions: req.sessions };
        post({ type: 'opened', id: req.id, info: source.info });
        break;
      }
      case 'probe': {
        await initCalaWasm();
        const results: SessionProbeResult[] = [];
        const transfer: Transferable[] = [];
        let lastProgress = -Infinity;
        const progress = (p: ProbeProgress, always: boolean) => {
          const now = performance.now();
          if (!always && now - lastProgress < PROBE_PROGRESS_MS) return;
          lastProgress = now;
          post({ type: 'probe-progress', id: req.id, ...p });
        };
        for (const [session, s] of req.sessions.entries()) {
          const sessions = req.sessions.length;
          try {
            const probed = await FrameSource.open(s.entries, {
              onProgress: (opened, total) =>
                progress({ session, sessions, opened, total }, opened === total),
            });
            try {
              const thumb = await firstFrameThumb(probed);
              results.push(thumb ? { info: probed.info, thumb } : { info: probed.info });
              if (thumb) transfer.push(thumb.gray.buffer);
            } finally {
              probed.dispose();
            }
          } catch (err) {
            results.push({ error: errMsg(err) });
          }
        }
        post({ type: 'probed', id: req.id, results }, transfer);
        break;
      }
      case 'open-live': {
        await initCalaWasm();
        stopPipeline();
        closeSources();
        liveUrl = req.url;
        live = await openLive(req.url);
        post({ type: 'opened', id: req.id, info: live.info });
        break;
      }
      case 'read': {
        if (!source)
          throw new Error(
            live ? 'A live source cannot be read at random.' : 'No recording is open.',
          );
        const pixels = await source.readFrames(req.start, req.count);
        post({ type: 'frames', id: req.id, start: req.start, count: req.count, pixels }, [
          pixels.buffer,
        ]);
        break;
      }
      case 'pipeline-start': {
        gate.begin(req.cells?.session ?? 0);
        stopPipeline();
        // A live stream cannot be rewound: a restart (or a run after the stream
        // ended) connects again, and the source streams from where it is now.
        if (live && liveUrl && (live.used || live.stats().ended)) {
          live.dispose();
          live = null;
          live = await openLive(liveUrl);
        }
        // Per-frame previews belong to Discover's display: not for replays, and a restart waits for
        // the store's `set-frame-preview` after its start.
        framePreview.startRun(Boolean(req.replay));
        const src = reader();
        if (live && req.replay)
          throw new Error(
            'Extract needs the recording on disk (save the stream and open it as a recording).',
          );
        if (!down) throw new Error('The frame worker is not linked to the motion worker.');
        epoch++;
        // The stage asks for buffers only from its first `next()`, after the pool exists.
        // Discover estimates the flat field in the flat-field worker; Extract replays Discover's map.
        flatSession = req.cells?.session ?? 0;
        flatSink =
          flatPort && !req.replay && req.options.flatField !== false
            ? new PortSink(flatPort, flatSession)
            : null;
        const stage = new FrontStage(src, req.options, () => frontPool!.acquire(), req.replay, {
          session: flatSession,
          ...(req.cells?.repeatable ? { repeatable: true } : {}),
          ...(flatSink ? { sink: flatSink } : {}),
          ...(req.flat?.seed ? { initial: req.flat.seed } : {}),
        });
        live?.setRetainFrames(
          Math.max(stage.plan.calibrationFrames, stage.plan.motionWarmupFrames),
        );
        // Extract with a front helper linked: the helper takes every other process batch.
        helper =
          req.replay && helperPort && sourceInput
            ? new PortFrontHelper(helperPort, epoch, sourceInput)
            : null;
        stage.frontHelper = helper;
        frontPool = new StagePool(
          helper ? HELPER_FRONT_BUFFERS : FRONT_BUFFERS,
          stage.plan.batchSize * stage.setup.width * stage.setup.height,
        );
        stage.framePreview = framePreview.current;
        front = stage;
        down.postMessage({
          type: 'start',
          epoch,
          id: req.id,
          setup: req.cells?.repeatable ? { ...stage.setup, repeatable: true } : stage.setup,
          fast: stage.fastSetup,
          cells: req.cells,
        } satisfies StageMsg);
        post({ type: 'pipeline-ready', id: req.id, plan: stage.plan });
        break;
      }
      case 'pipeline-step': {
        // A paced step has already waited at the gate (`PacedQueue`), outside the serial queue
        // and before any stage's timing starts, so the wait is not busy time. The answer comes
        // from the trace worker (in Extract, from the solve worker), with this request's id.
        if (!front || !down) throw new Error('The pipeline is not running.');
        const staged = await front.nextStaged();
        // A repeatable run that lost its flat-field schedule: said once, for the run record.
        if (front.flatLostAt !== null && flatLostSaid !== front) {
          flatLostSaid = front;
          post({
            type: 'repeatable-lost',
            id: -1,
            session: flatSession,
            cause: 'flat-field',
            frame: front.flatLostAt,
          });
        }
        if (!staged) {
          // Every job handed out goes down before the end.
          await outChain;
          flushPaceStats();
          // The flat-field estimator gets no more batches: it says when its last map is out.
          flatSink?.finish();
          // A repeatable run's batches that waited for the estimator (`FLAT_APPLY_LAG`).
          if (front.flatWaits > 0)
            console.info(
              `cala flat field: ${front.flatWaits} batches waited ${front.flatWaitMs.toFixed(0)} ms for the estimator`,
            );
          down.postMessage({ type: 'end', epoch, id: req.id } satisfies StageMsg);
        } else if (!helper) {
          const job = await staged.finish;
          down.postMessage(
            { type: 'job', epoch, id: req.id, job } satisfies StageMsg,
            jobTransferables(job),
          );
        } else {
          // Not awaited: this worker goes on with the next step while the helper runs its batch.
          const run = runSeq;
          const port = down;
          const id = req.id;
          const e = epoch;
          outChain = outChain.then(() =>
            staged.finish.then(
              (job: StageJob) => {
                if (run !== runSeq) return;
                port.postMessage(
                  { type: 'job', epoch: e, id, job } satisfies StageMsg,
                  jobTransferables(job),
                );
              },
              (err: unknown) => {
                if (run === runSeq) post({ type: 'error', id, message: errMsg(err) });
              },
            ),
          );
        }
        break;
      }
      case 'pipeline-truncate': {
        // Handled before queueing (see below); answered here, in order.
        post({ type: 'ok', id: req.id });
        break;
      }
      case 'pipeline-stop': {
        flushPaceStats();
        stopPipeline();
        post({ type: 'pipeline-stopped', id: req.id });
        break;
      }
      case 'link': {
        down?.close();
        down = req.down;
        down.onmessage = (e: MessageEvent<StageFree | StageShifts>) => {
          if (e.data.epoch !== epoch) return;
          if (e.data.type === 'free') frontPool?.release(e.data.buffer);
          else front?.onShifts(e.data.start, e.data.dy, e.data.dx, e.data.session);
        };
        post({ type: 'ok', id: req.id });
        break;
      }
      case 'link-front': {
        // Unlinked (no port): Extract runs every batch here from the next start on.
        helperPort?.close();
        helperPort = req.port ?? null;
        if (helperPort)
          helperPort.onmessage = (e: MessageEvent<HelperToFront>) => helper?.answer(e.data);
        post({ type: 'ok', id: req.id });
        break;
      }
      case 'link-flat': {
        flatPort?.close();
        flatPort = req.port;
        flatPort.onmessage = (e: MessageEvent<FlatFieldUp>) => {
          const m = e.data;
          if (m.session !== flatSession) return;
          if (m.type === 'ack') flatSink?.acked();
          else if (m.type === 'pushed') front?.onFlatPushed(m.start, m.seq);
          else front?.offerFlatField(m.seq, m.map);
        };
        post({ type: 'ok', id: req.id });
        break;
      }
    }
  } catch (err) {
    post({ type: 'error', id: req.id, message: errMsg(err) });
  }
}

/**
 * Stop reading here. Done as soon as the message arrives, not in its turn:
 * a step on a live source may be waiting for frames that never come (the
 * stream paused, or the user wants to stop), and the queued requests sit
 * behind it. Both are flag flips, so running them out of order is safe.
 */
function truncateNow(): void {
  front?.truncate();
  live?.stop();
}

/** Messages that act at once, ahead of the queue (a step may be waiting at the gate). */
function actNow(req: FrameRequest): boolean {
  switch (req.type) {
    case 'pace':
      // A live stream is never paced.
      if (req.fps !== undefined && !live) {
        gate.setTarget(req.fps);
        flushPaceStats();
      }
      if (req.paused === true) gate.pause();
      else if (req.paused === false) gate.resume();
      post({ type: 'ok', id: req.id });
      return true;
    case 'flat-failed':
      if (req.session === -1 || req.session === flatSession) front?.flatFailed();
      post({ type: 'ok', id: req.id });
      return true;
    case 'set-frame-preview':
      framePreview.set(req.view);
      if (front) front.framePreview = framePreview.current;
      post({ type: 'ok', id: req.id });
      return true;
    case 'pipeline-truncate':
      gate.openUp();
      truncateNow();
      return false;
    case 'pipeline-stop':
      pacedQueue.cancelWaiting();
      truncateNow();
      return false;
    // A restart or a new source: steps still waiting at the gate belong to the previous run.
    case 'pipeline-start':
    case 'open':
    case 'open-sessions':
    case 'open-live':
      pacedQueue.cancelWaiting();
      return false;
    default:
      return false;
  }
}

// One message at a time, in arrival order: an `open` must never dispose the
// headers while a `read` is awaiting its slice, nor a `pipeline-stop` free the
// pipeline while a step is running.
let lastPaceStats = Number.NEGATIVE_INFINITY;
/**
 * The gate's readouts to the main thread now (a run ended or stopped, or its target changed, back to
 * Max included), whatever the once-a-second rhythm says. Only for a run that has had a target.
 */
function flushPaceStats(): void {
  if (!gate.reports) return;
  lastPaceStats = performance.now();
  post({ type: 'pace-stats', id: -1, stats: gate.stats() });
}
const pacedQueue = new PacedQueue<FrameRequest>({
  gate,
  isStep: (req) => req.type === 'pipeline-step',
  run: handle,
  cancelled: (req) => post({ type: 'error', id: req.id, message: 'The run was stopped.' }),
  released: () => {
    // Pacing readouts for the main thread, about once a second.
    if (performance.now() - lastPaceStats < 1000) return;
    flushPaceStats();
  },
});
workerScope.onmessage = (e) => {
  const req = e.data;
  if (actNow(req)) return;
  pacedQueue.push(req);
};
