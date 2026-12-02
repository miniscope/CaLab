import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatMB,
  noteRangeBytes,
  startTrafficMeter,
  TRAFFIC_POST_MS,
  TRAFFIC_WINDOW_MS,
  type TrafficChannel,
} from '../lib/range-traffic.ts';

/** A channel the test posts into by hand. */
function fakeChannel() {
  const ch: TrafficChannel & { closed: boolean } = {
    onmessage: null,
    closed: false,
    postMessage: () => {},
    close: () => {
      ch.closed = true;
    },
  };
  const post = (bytes: unknown) => ch.onmessage?.({ data: { bytes } } as MessageEvent);
  return { ch, post };
}

describe('startTrafficMeter', () => {
  it('is not measured before the first post interval', () => {
    let t = 0;
    const meter = startTrafficMeter({ channel: fakeChannel().ch, now: () => t });
    t = TRAFFIC_POST_MS - 1;
    expect(meter.bytesPerSecond()).toBeNull();
    t = TRAFFIC_POST_MS;
    expect(meter.bytesPerSecond()).toBe(0);
  });

  it('sums the posts of the last window into bytes per second', () => {
    let t = 0;
    const { ch, post } = fakeChannel();
    const meter = startTrafficMeter({ channel: ch, now: () => t });
    t = 500;
    post(1_000_000);
    t = 1000;
    post(1_000_000);
    expect(meter.bytesPerSecond()).toBe(2_000_000);
    t = 1000 + TRAFFIC_WINDOW_MS;
    post(3_000_000);
    // The post at 500 ms has left the window; the one at 1000 ms is at its edge.
    expect(meter.bytesPerSecond()).toBe((1_000_000 + 3_000_000) / (TRAFFIC_WINDOW_MS / 1000));
  });

  it('counts every byte received since it started', () => {
    let t = 0;
    const { ch, post } = fakeChannel();
    const meter = startTrafficMeter({ channel: ch, now: () => t });
    expect(meter.bytesReceived()).toBe(0);
    post(1_000);
    t = 2 * TRAFFIC_WINDOW_MS;
    post(500);
    post('x');
    // The total keeps bytes that have left the rate's window.
    expect(meter.bytesReceived()).toBe(1_500);
  });

  it('ignores posts that are not byte counts and closes on stop', () => {
    let t = 0;
    const { ch, post } = fakeChannel();
    const meter = startTrafficMeter({ channel: ch, now: () => t });
    post('x');
    post(-5);
    t = 1000;
    expect(meter.bytesPerSecond()).toBe(0);
    meter.stop();
    expect(ch.closed).toBe(true);
    expect(ch.onmessage).toBeNull();
  });
});

describe('noteRangeBytes', () => {
  afterEach(() => vi.useRealTimers());

  it('posts the bytes of one interval as one sum', async () => {
    vi.useFakeTimers();
    const meter = startTrafficMeter();
    const received = new Promise<number>((resolve) => {
      const listen = new BroadcastChannel('calab-cala-range-traffic');
      listen.onmessage = (e: MessageEvent) => {
        listen.close();
        resolve((e.data as { bytes: number }).bytes);
      };
    });
    noteRangeBytes(100);
    noteRangeBytes(250);
    noteRangeBytes(0);
    vi.advanceTimersByTime(TRAFFIC_POST_MS);
    vi.useRealTimers();
    expect(await received).toBe(350);
    meter.stop();
  });
});

describe('formatMB', () => {
  it('keeps two decimals below 1 MB, one below 10 MB, none above', () => {
    expect(formatMB(0.0234)).toBe('0.02');
    expect(formatMB(3.456)).toBe('3.5');
    expect(formatMB(42.6)).toBe('43');
  });
});
