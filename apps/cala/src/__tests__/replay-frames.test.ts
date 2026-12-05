// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest';
import { keptInputFrames, playNext } from '../lib/factor-source.ts';
import { replayGap, sampleFrame } from '../lib/factor-inspect.ts';
import {
  chooseRawFrames,
  KEEP_BEHIND,
  measureReplayGap,
  openReplayFrames,
  READ_AHEAD,
  ReadCancelled,
  ReplayFrames,
  replayUnavailable,
  type ReplayInputs,
  type ReplayWorkerLike,
} from '../lib/replay-frames.ts';
import { ReplayReader } from '../lib/replay-reader.ts';
import { RunRecord } from '../lib/run-record.ts';
import type { MainToReplay, ReplayToMain } from '../workers/replay-frame-types.ts';
import { FRAMES, H, liveRun, openAvi, W } from './lookback-fixtures.ts';
import { DEFAULT_PARAMS } from './params-fixtures.ts';
import { initTestWasm } from './wasm-test.ts';

beforeAll(initTestWasm);

/** A replay-frame worker that answers when the test says so; what it was sent is in `sent`. */
function fakeWorker() {
  const sent: MainToReplay[] = [];
  const w: ReplayWorkerLike & { terminated: boolean } = {
    terminated: false,
    onmessage: null,
    onerror: null,
    postMessage: (m) => sent.push(m),
    terminate: () => {
      w.terminated = true;
    },
  };
  const reply = (m: ReplayToMain) => w.onmessage?.({ data: m } as MessageEvent<ReplayToMain>);
  const reads = () => sent.filter((m) => m.type === 'read');
  const cancelled = () => sent.flatMap((m) => (m.type === 'cancel' ? m.ids : []));
  return { w, sent, reply, reads, cancelled };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** Inputs of a run of `frames` frames with a complete record and one state per session given. */
function inputs(frames: number, stateFrames: number[], over: Partial<ReplayInputs> = {}) {
  const rec = new RunRecord();
  const z = new Float32Array(frames);
  rec.push(0, z, z, new Uint8Array(frames), z, z);
  return {
    source: { entries: [] },
    params: DEFAULT_PARAMS,
    record: rec.snapshot(),
    complete: rec.complete,
    flat: null,
    states: stateFrames.map((frame) => ({ frame, state: new Uint8Array(4) })),
    ...over,
  } satisfies ReplayInputs;
}

describe('replayUnavailable', () => {
  const span = { start: 1000, frames: 500 };
  it('accepts a run that left a complete record and a state of the session', () => {
    expect(replayUnavailable(inputs(1500, [1000, 1500]), span)).toBeNull();
  });
  it('says why each missing input stops the replay', () => {
    expect(replayUnavailable(inputs(1500, [1500], { source: null }), span)).toMatch(/live stream/);
    expect(replayUnavailable(inputs(1500, [1500], { params: null }), span)).toMatch(/params/);
    expect(replayUnavailable(inputs(1500, []), span)).toMatch(/without look-back/);
    expect(replayUnavailable(inputs(1500, [1500], { complete: false }), span)).toMatch(/gap/);
    expect(replayUnavailable(inputs(1200, [1200]), span)).toMatch(/stops at frame 1200/);
    // The only state is of the session before (after its last batch, frame 1000).
    expect(replayUnavailable(inputs(1500, [1000]), span)).toMatch(/this session/);
  });
});

describe('ReplayFrames', () => {
  // A Joint run's second session: frames 1000..1499 of the run's frame axis.
  const span = { start: 1000, frames: 500 };

  it('has every frame of the session, on the run axis: play steps every frame', () => {
    const { w } = fakeWorker();
    const r = new ReplayFrames(w, 1, span);
    expect(r.everyFrame).toBe(true);
    expect(r.has(999)).toBe(false);
    expect(r.has(1000)).toBe(true);
    expect(r.has(1499)).toBe(true);
    expect(r.has(1500)).toBe(false);
    expect(r.nearest(10, 1000, 1500)).toBe(1000);
    expect(r.nearest(1234, 1000, 1500)).toBe(1234);
    expect(r.nearest(9999, 1000, 1500)).toBe(1499);
    expect(r.next(1000, 1500)).toBe(1001);
    expect(r.next(1499, 1500)).toBeNull();
    expect(r.marks()).toEqual([]);
    expect(playNext(1001, 1000, 1500, r, true)).toBe(1002);
    expect(playNext(1499, 1000, 1500, r, true)).toBe(1000);
    expect(playNext(1499, 1000, 1500, r, false)).toBeNull();
  });

  it('reads the frame asked for and the frames after it, answering by id', async () => {
    const { w, reads, reply } = fakeWorker();
    const r = new ReplayFrames(w, 7, span);
    const got = r.read(1200);
    expect(reads().map((m) => m.frame)).toEqual(
      Array.from({ length: READ_AHEAD + 1 }, (_, k) => 1200 + k),
    );
    expect(reads().every((m) => m.epoch === 7)).toBe(true);
    const first = reads()[0];
    // A stale epoch's answer is dropped.
    reply({ type: 'frame', epoch: 6, id: first.id, frame: 1200, pixels: new Float32Array([9]) });
    reply({ type: 'frame', epoch: 7, id: first.id, frame: 1200, pixels: new Float32Array([1]) });
    expect(Array.from((await got)!)).toEqual([1]);
    // The next frame was read ahead: no new request.
    const n = reads().length;
    void r.read(1201);
    expect(reads().length).toBe(n + 1);
    expect(reads().at(-1)!.frame).toBe(1201 + READ_AHEAD);
    // Outside the session: nothing to read.
    expect(await r.read(1500)).toBeNull();
  });

  it('a jump cancels the queued reads it no longer needs; a cancelled read rejects', async () => {
    const { w, reads, cancelled, reply } = fakeWorker();
    const r = new ReplayFrames(w, 1, span);
    const old = r.read(1100);
    const ahead = reads().slice(1);
    void r.read(1400);
    expect(cancelled().sort()).toEqual([reads()[0].id, ...ahead.map((m) => m.id)].sort());
    reply({ type: 'cancelled', epoch: 1, id: reads()[0].id });
    await expect(old).rejects.toBeInstanceOf(ReadCancelled);
    // Frames just behind the one asked for are kept.
    void r.read(1401);
    expect(cancelled()).not.toContain(reads().find((m) => m.frame === 1401 - KEEP_BEHIND + 1)?.id);
  });

  it('readOnce reads one frame and is never cancelled by read', async () => {
    const { w, reads, cancelled, reply } = fakeWorker();
    const r = new ReplayFrames(w, 1, span);
    const once = r.readOnce(1150);
    expect(reads().map((m) => m.frame)).toEqual([1150]);
    void r.read(1400);
    expect(cancelled()).not.toContain(reads()[0].id);
    reply({ type: 'frame', epoch: 1, id: reads()[0].id, frame: 1150, pixels: new Float32Array(2) });
    expect((await once)!.length).toBe(2);
    await settle();
    expect(r.held()).not.toContain(1150);
  });

  it('a failed read rejects with the reason, and dispose ends the worker', async () => {
    const { w, reads, reply, sent } = fakeWorker();
    const r = new ReplayFrames(w, 1, span);
    const p = r.read(1000);
    reply({ type: 'failed', epoch: 1, id: reads()[0].id, message: 'file moved' });
    await expect(p).rejects.toThrow(/file moved/);
    const pending = r.read(1300);
    r.dispose();
    await expect(pending).rejects.toThrow(/closed/);
    expect(sent.at(-1)).toEqual({ type: 'close', epoch: 1 });
    expect(w.terminated).toBe(true);
  });
});

describe('openReplayFrames and chooseRawFrames', () => {
  const span = { start: 0, frames: 600 };
  const samples = keptInputFrames({ sample: () => Promise.resolve(null) } as never, 4);

  it('opens the worker with what the run left, and checks the recording holds the session', async () => {
    const f = fakeWorker();
    const input = inputs(600, [600]);
    const open = openReplayFrames(input, span, () => f.w);
    const msg = f.sent[0];
    expect(msg.type).toBe('open');
    if (msg.type !== 'open') return;
    expect(msg.states.map((s) => s.frame)).toEqual([600]);
    expect(msg.params).toBe(DEFAULT_PARAMS);
    expect(msg.rows.dy.length).toBe(600);
    f.reply({ type: 'opened', epoch: msg.epoch, frameCount: 600 });
    // It reads the session's first frame before it counts as open.
    const probe = f.reads()[0];
    expect(probe.frame).toBe(0);
    f.reply({
      type: 'frame',
      epoch: msg.epoch,
      id: probe.id,
      frame: 0,
      pixels: new Float32Array(4),
    });
    const r = await open;
    expect(r.span).toEqual(span);
    // A crashed worker fails the reads waiting on it.
    const waiting = r.read(10);
    f.w.onerror?.({ message: 'boom' } as ErrorEvent);
    await expect(waiting).rejects.toThrow(/boom/);

    const g = fakeWorker();
    const short = openReplayFrames(input, span, () => g.w);
    const m2 = g.sent[0] as Extract<MainToReplay, { type: 'open' }>;
    g.reply({ type: 'opened', epoch: m2.epoch, frameCount: 500 });
    await expect(short).rejects.toThrow(/holds 500 frames/);
    expect(g.w.terminated).toBe(true);

    // Headers open but frames do not read: not open, the worker ends, the samples are chosen.
    const h = fakeWorker();
    const choice = chooseRawFrames({
      inputs: input,
      span,
      samples,
      open: (i, sp) => openReplayFrames(i, sp, () => h.w),
    });
    const m3 = h.sent[0] as Extract<MainToReplay, { type: 'open' }>;
    h.reply({ type: 'opened', epoch: m3.epoch, frameCount: 600 });
    h.reply({ type: 'failed', epoch: m3.epoch, id: h.reads()[0].id, message: 'NotReadableError' });
    const c = await choice;
    expect(c.kind === 'samples' && c.why).toMatch(/could not be opened: .*NotReadableError/);
    expect(h.w.terminated).toBe(true);
  });

  it('chooses the replay frames when it can, else the kept samples with the reason', async () => {
    const fake = new ReplayFrames(fakeWorker().w, 1, span);
    const open = () => Promise.resolve(fake);
    const ok = await chooseRawFrames({ inputs: inputs(600, [600]), span, samples, open });
    expect(ok.kind).toBe('replay');
    expect(ok.frames.everyFrame).toBe(true);

    const none = await chooseRawFrames({ inputs: null, missing: 'nothing', span, samples, open });
    expect(none).toEqual({ kind: 'samples', frames: samples, why: 'nothing' });
    const off = await chooseRawFrames({ inputs: inputs(600, []), span, samples, open });
    expect(off.kind === 'samples' && off.why).toMatch(/without look-back/);
    const failed = await chooseRawFrames({
      inputs: inputs(600, [600]),
      span,
      samples,
      open: () => Promise.reject(new Error('NotReadableError')),
    });
    expect(failed.kind === 'samples' && failed.why).toMatch(
      /could not be opened: NotReadableError/,
    );
    expect(failed.frames.everyFrame).toBe(false);
  });
});

describe('replayGap', () => {
  const w = 12;
  const h = 10;
  /** A frame with structure in both directions. */
  const img = (dy = 0, dx = 0) =>
    Float32Array.from({ length: w * h }, (_, p) => {
      const y = Math.floor(p / w) + dy;
      const x = (p % w) + dx;
      return 10 * Math.sin(x * 1.3) + 7 * Math.cos(y * 0.9) + ((x * 7 + y * 13) % 5);
    });
  const sigma = new Float32Array(w * h).fill(2);

  it('is zero for the same frame, aligned unshifted', () => {
    expect(replayGap(img(), img(), sigma, w, h)).toEqual({ median: 0, p99: 0, shift: [0, 0] });
  });

  it('measures in units of σ and finds a 1-px misregistration', () => {
    const off = img().map((v) => v + 1);
    const g = replayGap(off, img(), sigma, w, h)!;
    expect(g.median).toBeCloseTo(0.5);
    expect(g.p99).toBeCloseTo(0.5);
    expect(g.shift).toEqual([0, 0]);
    // The replay frame's content sits one pixel right of the input's: the input's pixel (y, x)
    // is the replay's (y, x + 1).
    expect(replayGap(img(0, -1), img(), sigma, w, h)!.shift).toEqual([0, 1]);
    expect(replayGap(img(1, 0), img(), sigma, w, h)!.shift).toEqual([-1, 0]);
  });

  it('skips pixels without data, and is null when none is left', () => {
    const nan = new Float32Array(w * h).fill(NaN);
    expect(replayGap(nan, img(), sigma, w, h)).toBeNull();
    expect(replayGap(img(), img(), new Float32Array(w * h), w, h)).toBeNull();
  });

  it('measureReplayGap goes frame by frame over the kept frames, skipping unreadable ones', async () => {
    const seen: number[] = [];
    const g = await measureReplayGap({
      frames: [sampleFrame(0), sampleFrame(1), sampleFrame(2)],
      replay: (f) =>
        f === sampleFrame(1) ? Promise.reject(new Error('gone')) : Promise.resolve(img()),
      sample: () => Promise.resolve(img().map((v) => v + 2)),
      sigma,
      width: w,
      height: h,
      onFrame: (s) => seen.push(s.frames.length),
    });
    expect(g.frames.map((f) => f.frame)).toEqual([sampleFrame(0), sampleFrame(2)]);
    expect(g.median).toBeCloseTo(1);
    expect(g.aligned).toBe(true);
    expect(seen).toEqual([1, 2]);
  });
});

describe('ReplayReader (the real replay path)', () => {
  it("serves a frame from its session's final state, whatever was read before it", async () => {
    const live = await liveRun();
    const batches = live.steps.filter((s) => s.kind === 'batch');
    const rec = new RunRecord();
    for (const s of batches) rec.push(s.start, s.dy, s.dx, s.flags, s.flickerOffset, s.flickerGain);
    const last = batches
      .flatMap((s) => (s.kind === 'batch' && s.backState ? [s.backState] : []))
      .at(-1)!;
    expect(last.frame).toBe(FRAMES);
    const snap = rec.snapshot();
    const open = {
      source: { entries: [] },
      params: DEFAULT_PARAMS,
      rows: snap,
      sessionTransforms: [],
      flat: null,
      states: [last],
    };
    const src = await openAvi();
    const a = new ReplayReader(src, open);
    const b = new ReplayReader(src, open);
    const px = W * H;
    // In order, and the same frame after others: identical.
    const inOrder = [];
    for (const f of [40, 41, 42]) inOrder.push(await a.read(f));
    await b.read(70);
    await b.read(20);
    const late = await b.read(41);
    expect(Array.from(late)).toEqual(Array.from(inOrder[1]));
    expect(late.length).toBe(px);
    // Close to what Discover's compress input was (the live post-back frame), not equal: the
    // final state is a later one than the frame's own.
    const truth = live.out.subarray(41 * px, 42 * px);
    let num = 0;
    let den = 0;
    for (let p = 0; p < px; p++) {
      num += (late[p] - truth[p]) ** 2;
      den += truth[p] ** 2;
    }
    expect(num / den).toBeLessThan(0.05);
    a.dispose();
    b.dispose();
    src.dispose();
  });
});
