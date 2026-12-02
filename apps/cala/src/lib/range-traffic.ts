/**
 * The download rate of a hosted recording (`UrlFile`s), shown in the run header.
 *
 * Range requests run in every thread that reads the recording (frame, look-back and compress
 * workers), so no one thread sees them all. Each thread adds up the bytes its requests received
 * and posts the sum over a same-origin BroadcastChannel at most every `TRAFFIC_POST_MS` (no
 * wiring through the pipeline channels); the main thread's meter sums what arrived in the last
 * `TRAFFIC_WINDOW_MS`. Display only: nothing in a run reads the rate.
 */

const CHANNEL = 'calab-cala-range-traffic';
/** A thread posts the bytes it received at most this often, ms. */
export const TRAFFIC_POST_MS = 500;
/** The rate is the bytes received over this last span, ms. */
export const TRAFFIC_WINDOW_MS = 3_000;

/** The part of a `BroadcastChannel` used here (tests pass a fake). */
export interface TrafficChannel {
  postMessage(data: unknown): void;
  onmessage: ((e: MessageEvent) => void) | null;
  close(): void;
}

function openChannel(): TrafficChannel | null {
  return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
}

let pending = 0;
let poster: TrafficChannel | null | undefined;
let timer: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
  timer = null;
  if (poster === undefined) poster = openChannel();
  const bytes = pending;
  pending = 0;
  try {
    poster?.postMessage({ bytes });
  } catch {
    // The rate is display only; a lost post never fails a read.
  }
}

/** Count `bytes` received by a range request in this thread; posted within `TRAFFIC_POST_MS`. */
export function noteRangeBytes(bytes: number): void {
  if (!(bytes > 0)) return;
  pending += bytes;
  if (timer !== null) return;
  timer = setTimeout(flush, TRAFFIC_POST_MS);
  (timer as { unref?: () => void }).unref?.();
}

/** The main thread's view of the download rate. */
export interface TrafficMeter {
  /** Bytes per second received over the last `TRAFFIC_WINDOW_MS`; null in the first `TRAFFIC_POST_MS`. */
  bytesPerSecond(): number | null;
  /** Bytes received since the meter started. */
  bytesReceived(): number;
  stop(): void;
}

export interface TrafficMeterOptions {
  /** Default: a BroadcastChannel; null listens to nothing. */
  channel?: TrafficChannel | null;
  /** Clock, ms. */
  now?: () => number;
}

/** Main thread: listen for every thread's posts until `stop`. */
export function startTrafficMeter(options: TrafficMeterOptions = {}): TrafficMeter {
  const now = options.now ?? (() => performance.now());
  const ch = options.channel !== undefined ? options.channel : openChannel();
  const startedAt = now();
  const samples: { at: number; bytes: number }[] = [];
  let total = 0;
  if (ch) {
    ch.onmessage = (e: MessageEvent) => {
      const bytes = (e.data as { bytes?: unknown } | null)?.bytes;
      if (typeof bytes !== 'number' || !(bytes > 0)) return;
      samples.push({ at: now(), bytes });
      total += bytes;
    };
  }
  return {
    bytesPerSecond() {
      const t = now();
      while (samples.length > 0 && t - samples[0].at > TRAFFIC_WINDOW_MS) samples.shift();
      const span = Math.min(TRAFFIC_WINDOW_MS, t - startedAt);
      if (span < TRAFFIC_POST_MS) return null;
      let sum = 0;
      for (const s of samples) sum += s.bytes;
      return sum / (span / 1000);
    },
    bytesReceived: () => total,
    stop() {
      if (!ch) return;
      ch.onmessage = null;
      ch.close();
    },
  };
}

/** Megabytes (1e6 bytes) for display: two decimals below 1, one below 10, whole above. */
export function formatMB(mb: number): string {
  if (mb < 1) return mb.toFixed(2);
  return mb < 10 ? mb.toFixed(1) : Math.round(mb).toString();
}
