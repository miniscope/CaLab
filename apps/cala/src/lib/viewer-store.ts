/**
 * Viewer state: the opened recording, the current frame, playback.
 *
 * Frame requests are latest-wins: while one read is in flight only the most
 * recent wanted index is kept, so dragging the slider never queues a backlog.
 */
import { createSignal, onCleanup } from 'solid-js';
import type { FrameClient } from './frame-client.ts';
import type { FolderEntry, FramePixels, FrameSourceInfo, SessionInput } from './frame-source.ts';
import { errMsg } from './errors.ts';

/** Playback rate when the recording has neither timestamps nor metadata. */
export const FALLBACK_PLAYBACK_FPS = 20;

/** What `startPlayback` drives. */
export interface PlaybackDrive {
  /** Playback rate, frames per second (read every animation frame). */
  fps: () => number;
  /** The previous step is not on screen yet: the next one waits, so a slow source slows playback. */
  busy: () => boolean;
  /** Show the next frame; false at the end (playback stops and `onEnd` runs). */
  step: () => boolean;
  onEnd: () => void;
}

/**
 * Steps `drive` once per `1000 / fps()` ms on animation frames, at most one step per animation
 * frame, never while `busy()`. Lateness up to one interval carries over to the next step, so the
 * rate holds below the display's refresh rate. Returns the function that stops it.
 */
export function startPlayback(drive: PlaybackDrive): () => void {
  let raf = 0;
  let stopped = false;
  let last = performance.now();
  const tick = (now: number) => {
    if (stopped) return;
    const interval = 1000 / drive.fps();
    const late = now - last - interval;
    if (!drive.busy() && late >= 0) {
      last = now - Math.min(late, interval);
      if (!drive.step()) {
        stopped = true;
        drive.onEnd();
        return;
      }
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
  };
}

/** The frame on display: its stream index and pixels. */
export interface CurrentFrame {
  index: number;
  pixels: FramePixels;
}

/** Creates the viewer state (opened recording, current frame, playback) over a frame client. */
export function createViewerStore(client: FrameClient) {
  const [info, setInfo] = createSignal<FrameSourceInfo | null>(null);
  const [label, setLabel] = createSignal('');
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [frameIndex, setFrameIndex] = createSignal(0);
  const [frame, setFrame] = createSignal<CurrentFrame | null>(null);
  const [playing, setPlaying] = createSignal(false);
  const [autoContrast, setAutoContrast] = createSignal(true);

  let inFlight = false;
  let wanted: number | null = null;
  let generation = 0; // bumps on open/close, so stale reads are dropped

  async function pump(): Promise<void> {
    if (inFlight || wanted === null) return;
    const index = wanted;
    wanted = null;
    inFlight = true;
    const gen = generation;
    try {
      const pixels = await client.readFrame(index);
      if (gen === generation) setFrame({ index, pixels });
    } catch (err) {
      if (gen === generation) {
        setPlaying(false);
        setError(errMsg(err));
      }
    } finally {
      inFlight = false;
      if (wanted !== null) void pump();
    }
  }

  function showFrame(index: number): void {
    const n = info()?.frameCount ?? 0;
    if (n === 0) return;
    const clamped = Math.min(Math.max(Math.round(index), 0), n - 1);
    setFrameIndex(clamped);
    wanted = clamped;
    void pump();
  }

  let stopPlayback: (() => void) | null = null;

  function pause(): void {
    setPlaying(false);
    stopPlayback?.();
    stopPlayback = null;
  }

  function play(): void {
    const i = info();
    if (!i || playing()) return;
    if (frameIndex() >= i.frameCount - 1) showFrame(0);
    setPlaying(true);
    stopPlayback = startPlayback({
      fps: () => info()?.fps ?? FALLBACK_PLAYBACK_FPS,
      // Wait for the previous frame so a slow disk slows playback instead of building a queue.
      busy: () => inFlight,
      step: () => {
        const next = frameIndex() + 1;
        if (next >= (info()?.frameCount ?? 0)) return false;
        showFrame(next);
        return true;
      },
      onEnd: pause,
    });
  }

  /** What the open recording was opened from (look-back opens its own reader on it); null for a live source. */
  // A signal: the look-back toggle's enabled state follows it (it is set after `info`).
  const [openedFrom, setOpenedFrom] = createSignal<
    { entries: FolderEntry[] } | { sessions: SessionInput[] } | null
  >(null);

  async function openFiles(entries: FolderEntry[], name: string): Promise<void> {
    setOpenedFrom(null);
    if (await openWith(() => client.open(entries), name)) setOpenedFrom({ entries });
  }

  /** Several sessions as one recording (a Joint run). */
  async function openSessions(sessions: SessionInput[], name: string): Promise<void> {
    setOpenedFrom(null);
    const ok = await openWith(() => {
      if (!client.openSessions) throw new Error('This frame client cannot open sessions.');
      return client.openSessions(sessions);
    }, name);
    if (ok) setOpenedFrom({ sessions });
  }

  /**
   * A failed open leaves no recording: the frame client closed the previous source before
   * opening this one, so its info, label and frame go too; `error` says why.
   */
  function failOpen(err: unknown): void {
    wanted = null;
    setInfo(null);
    setLabel('');
    setFrame(null);
    setFrameIndex(0);
    setError(errMsg(err));
  }

  /** Returns whether the recording opened. */
  async function openWith(open: () => Promise<FrameSourceInfo>, name: string): Promise<boolean> {
    pause();
    generation++;
    setError(null);
    setLoading(true);
    try {
      const opened = await open();
      setInfo(opened);
      setLabel(name);
      setFrame(null);
      showFrame(0);
      return true;
    } catch (err) {
      failOpen(err);
      return false;
    } finally {
      setLoading(false);
    }
  }

  /** Connect to a live source; the frames shown come from the pipeline's previews. */
  async function openLive(url: string): Promise<void> {
    setOpenedFrom(null);
    pause();
    generation++;
    setError(null);
    setLoading(true);
    try {
      if (!client.openLive) throw new Error('This frame client cannot open a live source.');
      const opened = await client.openLive(url);
      setInfo(opened);
      // Never the URL: the label goes into exports and the run record.
      setLabel(opened.live?.name ?? '(live stream)');
      setFrame(null);
      setFrameIndex(0);
    } catch (err) {
      failOpen(err);
    } finally {
      setLoading(false);
    }
  }

  function close(): void {
    setOpenedFrom(null);
    pause();
    generation++;
    wanted = null;
    setInfo(null);
    setFrame(null);
    setFrameIndex(0);
    setError(null);
  }

  onCleanup(() => {
    pause();
    client.dispose();
  });

  return {
    info,
    label,
    loading,
    error,
    frameIndex,
    frame,
    playing,
    autoContrast,
    setAutoContrast,
    openFiles,
    openSessions,
    openLive,
    /** The files the open recording came from (null: none, or a live source). */
    source: openedFrom,
    showFrame,
    play,
    pause,
    togglePlay: () => (playing() ? pause() : play()),
    close,
  };
}

/** The viewer store's API. */
export type ViewerStore = ReturnType<typeof createViewerStore>;
