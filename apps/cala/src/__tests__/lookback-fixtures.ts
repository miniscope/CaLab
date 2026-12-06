/**
 * A small recording and Discover's stages A -> B -> C chained over it in-process, for the tests of
 * look-back's replay path (`lookback-reader.test.ts`, `replay-frames.test.ts`).
 */
import { entriesFromFiles, FrameSource } from '../lib/frame-source.ts';
import type { PipelineStepResult } from '../lib/pipeline-types.ts';
import { BackStage, FrontStage, MotionStage } from '../lib/pipeline-stages.ts';
import { StagePool } from '../lib/stage-pool.ts';
import { buildAvi, makeFile } from './synth-avi.ts';

export const W = 48;
export const H = 40;
export const FRAMES = 72;
export const OPTIONS = {
  calibrationFrames: 16,
  motionWarmupFrames: 16,
  batchSize: 8,
  previewMaxSide: 32,
};

/** The recording: `FRAMES` frames of `W x H`. */
export const openAvi = () =>
  FrameSource.open(
    entriesFromFiles([
      makeFile('0.avi', buildAvi({ width: W, height: H, frames: FRAMES }), 'rec'),
      makeFile('metaData.json', '{"frameRate": "20FPS"}', 'rec'),
    ]),
  );

/**
 * Discover's stages A -> B -> C chained in-process (as the stage test does),
 * keeping C's post-back frames (what the slow loop observes) and its back
 * half's state before each batch.
 */
export async function liveRun() {
  const src = await openAvi();
  const len = OPTIONS.batchSize * W * H;
  const frontPool = new StagePool(3, len);
  const outPool = new StagePool(3, len);
  const a = new FrontStage(src, OPTIONS, () => frontPool.acquire());
  const b = new MotionStage(a.setup, () => outPool.acquire());
  const c = new BackStage(a.setup, null, null, 16);
  const out = new Float32Array(FRAMES * W * H);
  const before = new Map<number, Uint8Array>();
  const steps: PipelineStepResult[] = [];
  for (;;) {
    const job = await a.next();
    if (!job) break;
    const done = await b.handle(job);
    if (done.front) frontPool.release(done.front);
    if (done.step.phase === 'process') before.set(done.step.start, c.backState()!);
    const r = c.handle(done);
    steps.push(r);
    if (r.kind === 'batch') out.set(done.corrected!.subarray(0, r.count * W * H), r.start * W * H);
    if (done.corrected) outPool.release(done.corrected);
  }
  a.dispose();
  b.dispose();
  c.dispose();
  src.dispose();
  return { out, before, steps };
}
