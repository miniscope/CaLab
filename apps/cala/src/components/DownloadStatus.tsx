/**
 * While a recording opens, what its hosted files have downloaded so far: megabytes and rate.
 * Shows nothing until a range request of a hosted recording (`UrlFile`) has received bytes, so a
 * recording of local files never shows it.
 */
import { createEffect, createSignal, onCleanup, Show, type JSX } from 'solid-js';
import { formatMB, startTrafficMeter, TRAFFIC_POST_MS } from '../lib/range-traffic.ts';

/** Megabytes received and the rate, MB/s (null: not measured yet). */
export interface DownloadProgress {
  mb: () => number;
  mbPerSecond: () => number | null;
}

/**
 * Measure hosted-recording reads while `active()` holds, updated every `TRAFFIC_POST_MS`. Call it
 * in a component's setup, not in JSX that re-renders, so the count survives re-renders.
 */
export function createDownloadProgress(active: () => boolean): DownloadProgress {
  const [mb, setMb] = createSignal(0);
  const [rate, setRate] = createSignal<number | null>(null);
  createEffect(() => {
    if (!active()) return;
    const meter = startTrafficMeter();
    setMb(0);
    setRate(null);
    const timer = setInterval(() => {
      setMb(meter.bytesReceived() / 1e6);
      const r = meter.bytesPerSecond();
      setRate(r === null ? null : r / 1e6);
    }, TRAFFIC_POST_MS);
    onCleanup(() => {
      clearInterval(timer);
      meter.stop();
    });
  });
  return { mb, mbPerSecond: rate };
}

/** One line: megabytes downloaded and the rate, with why a first open can be slow. */
export function DownloadStatus(props: { progress: DownloadProgress }): JSX.Element {
  return (
    <Show when={props.progress.mb() > 0}>
      <span class="cala-download-status" role="status" data-testid="download-status">
        Downloaded {formatMB(props.progress.mb())} MB
        <Show when={props.progress.mbPerSecond() !== null}>
          {' '}
          · {formatMB(props.progress.mbPerSecond() ?? 0)} MB/s
        </Show>{' '}
        from the web; a first open after a quiet spell can take 10–20 s while the host fetches the
        files.
      </span>
    </Show>
  );
}
