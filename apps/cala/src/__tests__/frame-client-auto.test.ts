// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFrameClient, type WorkerLike } from '../lib/frame-client.ts';

const FIREFOX =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:153.0) Gecko/20100101 Firefox/153.0';
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

afterEach(() => vi.unstubAllGlobals());

/** A worker that records what it is sent (with `addEventListener`, which the relay needs). */
function worker() {
  return {
    postMessage: vi.fn(),
    terminate: vi.fn(),
    addEventListener: vi.fn(),
    onmessage: null,
    onerror: null,
  };
}

/** The motion worker's `stage-link` for a client made in a browser with `userAgent`. */
function motionLink(
  userAgent: string,
  options: { gpu?: boolean | 'auto'; relay?: boolean | 'auto' },
) {
  vi.stubGlobal('navigator', { userAgent });
  const motion = worker();
  const client = createFrameClient(() => worker() as unknown as WorkerLike, {
    ...options,
    makeMotionWorker: () => motion as unknown as WorkerLike,
    makeTraceWorker: () => worker() as unknown as WorkerLike,
    makeFlatFieldWorker: false,
  });
  const [msg, transfer] = motion.postMessage.mock.calls[0] as [
    { type: string; up: unknown; gpu: unknown },
    unknown[],
  ];
  expect(msg.type).toBe('stage-link');
  return { gpu: msg.gpu, relayed: !(msg.up instanceof MessagePort), transfer, client, motion };
}

describe('frame client: automatic relay and motion backend', () => {
  it('Chrome: WebGPU motion without a trial, MessageChannel links', () => {
    const l = motionLink(CHROME, { gpu: 'auto', relay: 'auto' });
    expect(l.gpu).toBe(true);
    expect(l.relayed).toBe(false);
    expect(l.transfer).toHaveLength(2);
  });

  it('Firefox: the motion trial and relayed links (relay ends are not transferred)', () => {
    const l = motionLink(FIREFOX, { gpu: 'auto', relay: 'auto' });
    expect(l.gpu).toBe('auto');
    expect(l.relayed).toBe(true);
    expect(l.transfer).toHaveLength(0);
  });

  it('the page flags win over the browser', () => {
    expect(motionLink(FIREFOX, { gpu: true, relay: false })).toMatchObject({
      gpu: true,
      relayed: false,
    });
    expect(motionLink(CHROME, { gpu: false, relay: true })).toMatchObject({
      gpu: false,
      relayed: true,
    });
  });

  it("motionChoice says what decided, and a trial's outcome once the motion worker reports it", () => {
    expect(motionLink(CHROME, { gpu: 'auto' }).client.motionChoice!()).toEqual({
      by: 'browser',
      pick: null,
      gpuMs: null,
      cpuMs: null,
    });
    expect(motionLink(FIREFOX, { gpu: false }).client.motionChoice!().by).toBe('url');
    const ff = motionLink(FIREFOX, { gpu: 'auto' });
    expect(ff.client.motionChoice!().by).toBe('timed');
    (ff.motion.onmessage as unknown as (e: MessageEvent) => void)({
      data: { type: 'motion-choice', id: -1, pick: 'cpu', gpuMs: 12.8, cpuMs: 10.3 },
    } as MessageEvent);
    expect(ff.client.motionChoice!()).toEqual({
      by: 'timed',
      pick: 'cpu',
      gpuMs: 12.8,
      cpuMs: 10.3,
    });
  });
});
