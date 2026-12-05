/**
 * Replay-frame worker: the factors inspector's Raw view. Opens its own `FrameSource` on the
 * recording's files and serves single frames preprocessed by look-back's replay path
 * (`ReplayReader`), on the run's frame axis. Reads are served one at a time in the order they
 * came; queued ones can be cancelled.
 */
import { initCalaWasm } from '../lib/cala-wasm.ts';
import { FrameSource } from '../lib/frame-source.ts';
import { ReplayReader } from '../lib/replay-reader.ts';
import { errMsg } from '../lib/errors.ts';
import type { MainToReplay, ReplayOpen, ReplayToMain } from './replay-frame-types.ts';

const workerScope = globalThis as unknown as {
  postMessage(msg: ReplayToMain, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<MainToReplay>) => void) | null;
};

const post = (msg: ReplayToMain, transfer: Transferable[] = []) =>
  workerScope.postMessage(msg, transfer);

let epoch = 0;
let open: { src: FrameSource; reader: ReplayReader } | null = null;
let opening: Promise<void> | null = null;
const queue: { id: number; frame: number }[] = [];
let serving = false;

function close(): void {
  for (const q of queue.splice(0)) post({ type: 'cancelled', epoch, id: q.id });
  open?.reader.dispose();
  open?.src.dispose();
  open = null;
}

async function openRecording(e: number, msg: ReplayOpen): Promise<void> {
  await initCalaWasm();
  const src =
    'entries' in msg.source
      ? await FrameSource.open(msg.source.entries)
      : await FrameSource.openSessions(msg.source.sessions);
  if (e !== epoch) {
    src.dispose();
    return;
  }
  open = { src, reader: new ReplayReader(src, msg) };
  post({ type: 'opened', epoch: e, frameCount: src.info.frameCount });
}

async function serve(): Promise<void> {
  if (serving) return;
  serving = true;
  try {
    while (queue.length > 0) {
      if (opening) await opening.catch(() => {});
      const o = open;
      const q = queue.shift()!;
      const e = epoch;
      if (!o) {
        post({ type: 'failed', epoch: e, id: q.id, message: 'The recording is not open.' });
        continue;
      }
      try {
        const out = await o.reader.read(q.frame);
        if (e === epoch)
          post({ type: 'frame', epoch: e, id: q.id, frame: q.frame, pixels: out }, [out.buffer]);
      } catch (err) {
        if (e === epoch) post({ type: 'failed', epoch: e, id: q.id, message: errMsg(err) });
      }
    }
  } finally {
    serving = false;
  }
}

workerScope.onmessage = (ev) => {
  const msg = ev.data;
  switch (msg.type) {
    case 'open': {
      close();
      epoch = msg.epoch;
      const e = msg.epoch;
      opening = openRecording(e, msg).catch((err: unknown) => {
        if (e === epoch) post({ type: 'failed', epoch: e, message: errMsg(err) });
      });
      return;
    }
    case 'read':
      if (msg.epoch !== epoch) return;
      queue.push({ id: msg.id, frame: msg.frame });
      void serve();
      return;
    case 'cancel': {
      if (msg.epoch !== epoch) return;
      const drop = new Set(msg.ids);
      for (let i = queue.length - 1; i >= 0; i--)
        if (drop.has(queue[i].id)) {
          post({ type: 'cancelled', epoch, id: queue[i].id });
          queue.splice(i, 1);
        }
      return;
    }
    case 'close':
      if (msg.epoch === epoch) close();
      return;
  }
};
