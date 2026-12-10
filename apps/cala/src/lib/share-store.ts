/**
 * The app's side of sharing a recording (docs/data-sharing.md): one
 * `ShareRunner` at a time over the real worker, the `@calab/community` share
 * client and OPFS, its phase as a signal, the sharer's cala shares and
 * limits. Lives as long as the app, so a share keeps running when the panel is
 * hidden or another recording is opened.
 *
 * Encoded files wait in OPFS as flat `cala-share-<id>-<name>` files (through
 * `OpfsWriterClient`): each is locked while this tab owns it, so the app's
 * sweep of leftover `cala-*` files removes those of a crashed tab and never
 * those of a running share.
 */
import { errMsg } from './errors.ts';
import { createSignal } from 'solid-js';
import { useLeaveGuard } from '@calab/ui';
import {
  createRateTracker,
  createShare,
  deleteShare,
  donationUser,
  finishShare,
  getShareLimits,
  listShares,
  sha256File,
  throttle,
  uploadShareFile,
  type Share,
  type ShareLimits,
  type ShareStatus,
} from '@calab/community';
import { OPFS_PREFIX, OpfsWriterClient, opfsUsable } from './opfs-writer.ts';
import {
  ShareRunner,
  type ShareFileStore,
  type ShareJob,
  type SharePhase,
  type ShareRunnerApi,
  type WorkerLike,
} from './share-runner.ts';

/** Shown when the browser cannot keep the encoded files. */
export const NO_OPFS_MESSAGE =
  'This browser cannot store the encoded recording before the upload (no usable origin private file system). Use a current Chrome, Edge or Firefox in a normal (not private) window.';

/**
 * Statuses a sharer can delete a share from: only an unfinished upload
 * (cancel). The CaLab team deletes a finished share on request.
 */
export const CANCELLABLE: ReadonlySet<ShareStatus> = new Set(['uploading']);

/** The signed-in user's cala shares, newest first (`listShares` returns every share for an admin). */
export function myCalaShares(shares: readonly Share[], userId: string | null): Share[] {
  return shares.filter((s) => s.app === 'cala' && userId !== null && s.user_id === userId);
}

/** Encoded files of one share, as flat OPFS files named after it. */
export function opfsShareFiles(localId: string): ShareFileStore {
  const opfs = OpfsWriterClient.shared();
  const full = (name: string) => `${OPFS_PREFIX}share-${localId}-${name}`;
  return {
    async write(name, bytes) {
      await opfs.open(full(name));
      await opfs.write(full(name), 0, bytes, true);
      await opfs.close(full(name));
    },
    file: (name) => opfs.getFile(full(name)),
    remove: (name) => opfs.remove(full(name)),
  };
}

const api: ShareRunnerApi = {
  getShareLimits,
  sha256File,
  createShare,
  uploadShareFile,
  finishShare,
  deleteShare,
};

function newWorker(): WorkerLike {
  return new Worker(new URL('../workers/share-worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

/** Phases that report progress many times a second: throttled, with speed and time left. */
const STREAMING: ReadonlySet<SharePhase['kind']> = new Set(['encoding', 'hashing', 'uploading']);

/** Bytes done of a hashing or uploading phase (what the speed is measured on). */
function doneBytes(p: SharePhase): number | null {
  if (p.kind === 'hashing') return p.doneBytes;
  if (p.kind === 'uploading') return p.sentBytes;
  return null;
}

/**
 * Feed the runner's phases to `set`, with hashing and upload progress at most
 * ~4 times a second, and measure their speed (bytes per second, or null too
 * early) over the last ~20 s of the same phase.
 */
export function phaseFeed(
  set: (p: SharePhase) => void,
  setRate: (r: number | null) => void,
  now: () => number = Date.now,
  throttleMs?: number,
) {
  const tracker = createRateTracker();
  let kind: SharePhase['kind'] | null = null;
  const progressed = throttle(
    (p: SharePhase) => {
      const done = doneBytes(p);
      if (done !== null) {
        tracker.add(now(), done);
        setRate(tracker.rate());
      }
      set(p);
    },
    throttleMs,
    now,
  );
  return (p: SharePhase): void => {
    if (p.kind !== kind) {
      // A new phase shows at once, and its speed starts over.
      progressed.cancel();
      kind = p.kind;
      tracker.reset();
      setRate(null);
    }
    if (STREAMING.has(p.kind)) progressed(p);
    else set(p);
  };
}

const ACTIVE: ReadonlySet<SharePhase['kind']> = new Set([
  'checking',
  'encoding',
  'hashing',
  'creating',
  'uploading',
  'finishing',
]);

export function createShareStore() {
  const [phase, setPhase] = createSignal<SharePhase>({ kind: 'idle' });
  /** Speed of the running hashing or upload, bytes per second (null: too early, or none). */
  const [rate, setRate] = createSignal<number | null>(null);
  const onState = phaseFeed(setPhase, setRate);
  /** The label of the recording being shared (the panel may show another). */
  const [label, setLabel] = createSignal<string | null>(null);
  const [shares, setShares] = createSignal<Share[]>([]);
  const [limits, setLimits] = createSignal<ShareLimits | null>(null);
  const [listState, setListState] = createSignal<{ loading: boolean; error: string | null }>({
    loading: false,
    error: null,
  });
  let runner: ShareRunner | null = null;

  const active = () => ACTIVE.has(phase().kind);

  // Leaving the page drops the share: ask first while one is running.
  useLeaveGuard(active);

  /** Reload the sharer's cala shares and their limits. */
  async function refresh(): Promise<void> {
    setListState({ loading: true, error: null });
    try {
      const [all, myLimits] = await Promise.all([
        listShares({ includeDeleted: true }),
        getShareLimits(),
      ]);
      setShares(myCalaShares(all, donationUser()?.id ?? null));
      setLimits(myLimits);
      setListState({ loading: false, error: null });
    } catch (err) {
      setListState({ loading: false, error: errMsg(err) });
    }
  }

  async function start(job: ShareJob, recording: string): Promise<void> {
    if (active()) return;
    setLabel(recording);
    if (!(await opfsUsable())) {
      setPhase({ kind: 'error', message: NO_OPFS_MESSAGE, resumable: false });
      return;
    }
    runner = new ShareRunner({
      worker: newWorker,
      api,
      store: opfsShareFiles(crypto.randomUUID()),
      onState,
    });
    await runner.run(job);
    void refresh();
  }

  async function resume(): Promise<void> {
    await runner?.resume();
    void refresh();
  }

  async function discard(): Promise<void> {
    await runner?.discard();
    setPhase({ kind: 'idle' });
    void refresh();
  }

  async function remove(id: string): Promise<void> {
    try {
      await deleteShare(id);
    } catch (err) {
      setListState({ loading: false, error: errMsg(err) });
      return;
    }
    await refresh();
  }

  return {
    phase,
    rate,
    label,
    active,
    shares,
    limits,
    listState,
    start,
    cancel: () => runner?.cancel(),
    resume,
    discard,
    /** Back to the form after a share ended. */
    reset: () => {
      if (!active()) setPhase({ kind: 'idle' });
    },
    refresh,
    remove,
  };
}

export type ShareUiStore = ReturnType<typeof createShareStore>;
