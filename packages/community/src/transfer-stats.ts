// Speed and time-left of a long transfer (hashing or uploading a share): a
// sliding-window rate tracker, the wording for speed and ETA, and a throttle so
// progress reaches the UI a few times a second. Pure; the clock is injected.

/** Window of the moving-average speed. */
export const RATE_WINDOW_MS = 20_000;
/** No speed (and no ETA) before this much data. */
export const RATE_MIN_SPAN_MS = 3_000;
/** UI updates of transfer progress: about four a second. */
export const PROGRESS_THROTTLE_MS = 250;

interface Sample {
  t: number;
  bytes: number;
}

export interface RateTracker {
  /** Record `doneBytes` done at time `t` (ms). Bytes may go down (a retried part). */
  add(t: number, doneBytes: number): void;
  /** Bytes per second over the window, or null until RATE_MIN_SPAN_MS of data. */
  rate(): number | null;
  /** Seconds left for `remainingBytes` at the current rate, or null when unknown. */
  eta(remainingBytes: number): number | null;
  /** Forget every sample (after a pause, or when a new phase starts). */
  reset(): void;
}

/**
 * A moving-average rate over the last `windowMs`. When the done bytes go down
 * (an upload part failed and is sent again), the samples in the window are
 * shifted down by the drop: the speed keeps describing what the connection
 * does, and the bytes still to send grow by what was lost.
 */
export function createRateTracker(
  windowMs = RATE_WINDOW_MS,
  minSpanMs = RATE_MIN_SPAN_MS,
): RateTracker {
  let samples: Sample[] = [];

  function add(t: number, doneBytes: number): void {
    if (!Number.isFinite(t) || !Number.isFinite(doneBytes)) return;
    const last = samples.at(-1);
    if (last && t < last.t) {
      samples = []; // the clock went back: start over
    } else if (last && doneBytes < last.bytes) {
      const drop = last.bytes - doneBytes;
      samples = samples.map((s) => ({ t: s.t, bytes: s.bytes - drop }));
    }
    samples.push({ t, bytes: doneBytes });
    // Keep one sample at or before the window's start, so the span stays full.
    const start = t - windowMs;
    let first = 0;
    while (first + 1 < samples.length && samples[first + 1].t <= start) first++;
    if (first > 0) samples = samples.slice(first);
  }

  function rate(): number | null {
    if (samples.length < 2) return null;
    const a = samples[0];
    const b = samples[samples.length - 1];
    const span = b.t - a.t;
    if (span < minSpanMs) return null;
    return Math.max(0, ((b.bytes - a.bytes) / span) * 1000);
  }

  function eta(remainingBytes: number): number | null {
    const r = rate();
    if (r === null || r <= 0) return null;
    return Math.max(0, remainingBytes) / r;
  }

  return {
    add,
    rate,
    eta,
    reset: () => {
      samples = [];
    },
  };
}

/**
 * Time left in words: "less than a minute", "about 5 min", "about 2 h 10 min",
 * "about 3 days". Empty for an unknown (null / negative / infinite) time.
 */
export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return 'less than a minute';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min`;
  if (minutes < 48 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m === 0 ? `about ${h} h` : `about ${h} h ${m} min`;
  }
  return `about ${Math.round(minutes / (24 * 60))} days`;
}

const KiB = 1024;
const MiB = KiB * KiB;

/**
 * A speed in the units the share pages label sizes with (binary, shown as
 * kB / MB, like 500 GB = 500 GiB): "850 kB/s", "4.2 MB/s", "38 MB/s".
 */
export function formatRate(bytesPerSecond: number | null): string {
  if (bytesPerSecond === null || !Number.isFinite(bytesPerSecond) || bytesPerSecond < 0) return '';
  if (bytesPerSecond < MiB) return `${Math.round(bytesPerSecond / KiB)} kB/s`;
  const mb = bytesPerSecond / MiB;
  return `${mb.toFixed(mb < 10 ? 1 : 0)} MB/s`;
}

/** Speed and time left in one line: "4.2 MB/s, about 5 min left", or "estimating…". */
export function transferStatsText(rate: number | null, etaSeconds: number | null): string {
  if (rate === null) return 'estimating…';
  const left = formatEta(etaSeconds);
  return left ? `${formatRate(rate)}, ${left} left` : formatRate(rate);
}

export interface Throttled<A extends unknown[]> {
  (...args: A): void;
  /** Run a pending call now. */
  flush(): void;
  /** Drop a pending call. */
  cancel(): void;
}

/**
 * Call `fn` at most once per `ms`: the first call runs at once, later ones
 * within `ms` collapse into one trailing call with the latest arguments.
 */
export function throttle<A extends unknown[]>(
  fn: (...args: A) => void,
  ms = PROGRESS_THROTTLE_MS,
  now: () => number = Date.now,
): Throttled<A> {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: A | undefined;

  const run = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const args = pending;
    pending = undefined;
    if (args === undefined) return;
    last = now();
    fn(...args);
  };

  const throttled = ((...args: A): void => {
    pending = args;
    if (timer !== undefined) return;
    const wait = last + ms - now();
    if (wait <= 0) run();
    else timer = setTimeout(run, wait);
  }) as Throttled<A>;
  throttled.flush = run;
  throttled.cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending = undefined;
  };
  return throttled;
}
