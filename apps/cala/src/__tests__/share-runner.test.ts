import { describe, expect, it } from 'vitest';
import { SHARE_TERMS_VERSION, type NewShare, type ShareLimits } from '@calab/community';
import {
  ShareRunner,
  limitsError,
  type RecordingMeta,
  type ShareFileStore,
  type ShareJob,
  type SharePhase,
  type ShareRunnerApi,
  type WorkerLike,
} from '../lib/share-runner.ts';
import type { ShareWorkerEvent, ShareWorkerRequest } from '../workers/share-types.ts';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

/**
 * A share worker that emits `chunks` (their sizes in bytes) after `start`,
 * one more each time the previous one is acked, then `done`. `cancel` makes it
 * answer `cancelled`.
 */
class FakeWorker implements WorkerLike {
  onmessage: ((e: MessageEvent<ShareWorkerEvent>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  readonly received: ShareWorkerRequest[] = [];
  terminated = false;
  private next = 0;
  private readonly sizes: number[];
  private readonly frames: number;

  /** `fakeBytes`: chunks are `{ length }` stand-ins, so huge sizes cost no memory. */
  private readonly fakeBytes: boolean;

  constructor(sizes: number[], opts: { frames?: number; fakeBytes?: boolean } = {}) {
    this.sizes = sizes;
    this.frames = opts.frames ?? 10;
    this.fakeBytes = opts.fakeBytes ?? false;
  }

  private emit(msg: ShareWorkerEvent): void {
    queueMicrotask(() => this.onmessage?.({ data: msg } as MessageEvent<ShareWorkerEvent>));
  }

  private sendNext(): void {
    if (this.next >= this.sizes.length) {
      this.emit({ type: 'progress', frames: this.frames });
      this.emit({ type: 'done', chunks: this.sizes.length });
      return;
    }
    const i = this.next++;
    const bytes = this.fakeBytes
      ? ({ length: this.sizes[i] } as Uint8Array)
      : new Uint8Array(this.sizes[i]).fill(i + 1);
    this.emit({ type: 'chunk', index: i, firstFrame: i, frames: 1, bytes });
  }

  postMessage(msg: ShareWorkerRequest): void {
    this.received.push(msg);
    if (msg.type === 'start') this.sendNext();
    else if (msg.type === 'ack') this.sendNext();
    else if (msg.type === 'cancel') this.emit({ type: 'cancelled' });
  }

  terminate(): void {
    this.terminated = true;
  }
}

function memStore() {
  const files = new Map<string, Uint8Array>();
  const store: ShareFileStore = {
    write: async (name, bytes) => void files.set(name, bytes),
    file: async (name) => {
      const b = files.get(name);
      if (!b) throw new Error(`no ${name}`);
      return new Blob([b as BlobPart]);
    },
    remove: async (name) => void files.delete(name),
  };
  return { files, store };
}

const GiB = 1024 ** 3;

function limits(over: Partial<ShareLimits> = {}): ShareLimits {
  return {
    max_share_bytes: 500 * GiB,
    open_max: 3,
    open_used: 0,
    user: { limit: 500 * GiB, used: 0 },
    global_free: 3000 * GiB,
    global_cap: 3000 * GiB,
    global_used: 0,
    ...over,
  };
}

interface Calls {
  log: string[];
  created: NewShare[];
  uploads: { name: string; bytes: number }[];
}

/** An API that records every call; `failUpload(name, attempt)` makes that upload throw. */
function fakeApi(
  opts: {
    limits?: ShareLimits;
    failUpload?: (name: string, attempt: number) => boolean;
  } = {},
) {
  const calls: Calls = { log: [], created: [], uploads: [] };
  const attempts = new Map<string, number>();
  const api: ShareRunnerApi = {
    getShareLimits: async () => {
      calls.log.push('limits');
      return opts.limits ?? limits();
    },
    sha256File: async (blob) => {
      const name = (blob as File).name;
      calls.log.push(`hash ${name}`);
      return `sha-${name}-${blob.size}`;
    },
    createShare: async (share) => {
      calls.log.push('create');
      calls.created.push(structuredClone(share));
      return 'share-1';
    },
    uploadShareFile: async (_id, file, o) => {
      const attempt = (attempts.get(file.name) ?? 0) + 1;
      attempts.set(file.name, attempt);
      calls.log.push(`upload ${file.name}`);
      if (opts.failUpload?.(file.name, attempt)) throw new Error('network down');
      o?.onProgress?.(file.size, file.size);
      calls.uploads.push({ name: file.name, bytes: file.size });
    },
    finishShare: async () => {
      calls.log.push('finish');
      return 'uploaded';
    },
    deleteShare: async () => void calls.log.push('delete'),
  };
  return { api, calls };
}

const GEOMETRY = { width: 4, height: 3, frameCount: 10, bitDepth: 8 };

function job(
  over: Partial<ShareJob['share']> = {},
  geometry = GEOMETRY,
  metaOver: Partial<RecordingMeta> = {},
): ShareJob {
  const meta: RecordingMeta = {
    indicator: 'GCaMP6f',
    species: 'mouse',
    brain_region: 'CA1',
    scope: 'UCLA Miniscope v4',
    expression: null,
    preparation: null,
    behavior: null,
    depth_um: null,
    led_power: null,
    fps: 20,
    width: geometry.width,
    height: geometry.height,
    n_frames: geometry.frameCount,
    bytes_per_pixel: geometry.bitDepth === 16 ? 2 : 1,
    cala_version: 'test',
    dataset_hash: null,
    ...metaOver,
  };
  return {
    share: {
      title: 'rec-1',
      notes: 'a note',
      meta,
      terms_accepted: true,
      rights_attested: true,
      protocol_attested: true,
      terms_version: SHARE_TERMS_VERSION,
      credit_name: 'Jane Doe',
      credit_lab: 'Doe Lab',
      contact_ok: true,
      ...over,
    },
    encode: { source: { entries: [] }, fps: 20, expect: geometry },
    timestamps: new TextEncoder().encode('Frame Number,Time Stamp (ms)\n0,0\n'),
    metaJson: new TextEncoder().encode('{"cala_version":"test"}'),
  };
}

function runner(worker: FakeWorker, api: ShareRunnerApi, store: ShareFileStore) {
  const states: SharePhase[] = [];
  const r = new ShareRunner({
    worker: () => worker,
    api,
    store,
    onState: (s) => states.push(s),
  });
  return { r, states };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ShareRunner', () => {
  it('checks limits, encodes, hashes every file, creates, uploads in order and finishes once', async () => {
    const worker = new FakeWorker([100, 70, 30]);
    const { api, calls } = fakeApi();
    const { files, store } = memStore();
    const { r, states } = runner(worker, api, store);
    const j = job();

    const end = await r.run(j);

    const ts = j.timestamps!.length;
    const mj = j.metaJson.length;
    expect(end).toEqual({ kind: 'done', shareId: 'share-1', bytes: 200 + ts + mj });
    const names = [
      'frames-0000.calaraw.gz',
      'frames-0001.calaraw.gz',
      'frames-0002.calaraw.gz',
      'timestamps.csv',
      'meta.json',
    ];
    // Order: limits, every hash, create, every upload in order, finish.
    expect(calls.log).toEqual([
      'limits',
      ...names.map((n) => `hash ${n}`),
      'create',
      ...names.map((n) => `upload ${n}`),
      'finish',
    ]);
    expect(calls.created).toHaveLength(1);
    const created = calls.created[0];
    expect(created.files).toEqual([
      { name: names[0], bytes: 100, sha256: `sha-${names[0]}-100`, kind: 'raw-imaging' },
      { name: names[1], bytes: 70, sha256: `sha-${names[1]}-70`, kind: 'raw-imaging' },
      { name: names[2], bytes: 30, sha256: `sha-${names[2]}-30`, kind: 'raw-imaging' },
      {
        name: 'timestamps.csv',
        bytes: ts,
        sha256: `sha-timestamps.csv-${ts}`,
        kind: 'raw-imaging',
      },
      { name: 'meta.json', bytes: mj, sha256: `sha-meta.json-${mj}`, kind: 'raw-imaging' },
    ]);
    expect(created).toMatchObject({
      app: 'cala',
      kinds: ['raw-imaging'],
      title: 'rec-1',
      notes: 'a note',
      benchmark_ok: true,
      terms_accepted: true,
      rights_attested: true,
      protocol_attested: true,
      terms_version: SHARE_TERMS_VERSION,
      credit_name: 'Jane Doe',
      credit_lab: 'Doe Lab',
      contact_ok: true,
    });
    expect(created.meta).toEqual(j.share.meta);
    // Only the fields `create` knows (the edge function rejects any other).
    expect(Object.keys(created).sort()).toEqual(
      [
        'app',
        'kinds',
        'title',
        'notes',
        'meta',
        'files',
        'benchmark_ok',
        'terms_accepted',
        'rights_attested',
        'protocol_attested',
        'terms_version',
        'credit_name',
        'credit_lab',
        'contact_ok',
      ].sort(),
    );
    expect(calls.uploads).toEqual(created.files.map((f) => ({ name: f.name, bytes: f.bytes })));
    // Every chunk was acked, the worker is gone, and the local files are deleted.
    expect(
      worker.received.filter((m) => m.type === 'ack').map((m) => (m as { index: number }).index),
    ).toEqual([0, 1, 2]);
    expect(worker.terminated).toBe(true);
    expect(files.size).toBe(0);
    const kinds = states.map((s) => s.kind);
    expect(kinds).toContain('checking');
    expect(kinds).toContain('encoding');
    expect(kinds).toContain('hashing');
    expect(kinds.indexOf('hashing')).toBeLessThan(kinds.indexOf('creating'));
    const uploading = states.filter((s) => s.kind === 'uploading') as Extract<
      SharePhase,
      { kind: 'uploading' }
    >[];
    expect([...new Set(uploading.map((s) => s.index))]).toEqual([0, 1, 2, 3, 4]);
    expect(uploading.at(-1)!.sentBytes).toBe(200 + ts + mj);
  });

  it('declares no timestamps.csv when the recording has none', async () => {
    const { api, calls } = fakeApi();
    const { store } = memStore();
    const { r } = runner(new FakeWorker([10]), api, store);
    const j = { ...job(), timestamps: undefined };
    await r.run(j);
    expect(calls.created[0].files.map((f) => f.name)).toEqual([
      'frames-0000.calaraw.gz',
      'meta.json',
    ]);
  });

  it('a failed upload keeps the local files; resume continues without hashing or creating again', async () => {
    let down = true;
    const { api, calls } = fakeApi({
      failUpload: (name) => down && name === 'frames-0001.calaraw.gz',
    });
    const { files, store } = memStore();
    const { r } = runner(new FakeWorker([10, 20]), api, store);

    const end = await r.run(job());

    expect(end).toMatchObject({ kind: 'error', resumable: true, message: 'network down' });
    expect(calls.log).not.toContain('finish');
    expect(files.size).toBe(2);

    down = false;
    const resumed = await r.resume();
    expect(resumed.kind).toBe('done');
    expect(calls.log.filter((c) => c === 'create')).toHaveLength(1);
    expect(calls.log.filter((c) => c.startsWith('hash '))).toHaveLength(4);
    expect(calls.uploads.filter((p) => p.name === 'frames-0000.calaraw.gz')).toHaveLength(1);
    expect(calls.log.filter((c) => c === 'upload frames-0001.calaraw.gz')).toHaveLength(2);
    expect(calls.log.filter((c) => c === 'finish')).toHaveLength(1);
    expect(files.size).toBe(0);
  });

  it('discard after a failed upload deletes the share and the local files', async () => {
    const { api, calls } = fakeApi({ failUpload: () => true });
    const { files, store } = memStore();
    const { r } = runner(new FakeWorker([10]), api, store);
    await r.run(job());
    await r.discard();
    expect(calls.log).toContain('delete');
    expect(files.size).toBe(0);
    expect(r.phase().kind).toBe('idle');
  });

  it('cancel while encoding stops the worker: nothing is created, local files deleted', async () => {
    const worker = new FakeWorker([10, 20, 30]);
    const { api, calls } = fakeApi();
    const { files, store } = memStore();
    // The store cancels the run once the first chunk is written.
    const r: ShareRunner = new ShareRunner({
      worker: () => worker,
      api,
      store: {
        ...store,
        write: async (name, bytes) => {
          await store.write(name, bytes);
          r.cancel();
        },
      },
    });
    const end = await r.run(job());

    expect(end.kind).toBe('cancelled');
    expect(worker.received.some((m) => m.type === 'cancel')).toBe(true);
    expect(calls.log).toEqual(['limits']);
    expect(files.size).toBe(0);
    expect(worker.terminated).toBe(true);
  });

  it('cancel while uploading aborts the upload and deletes the created share', async () => {
    const { store, files } = memStore();
    const base = fakeApi();
    // The upload hangs until it is aborted; the test cancels once it started.
    let started: () => void = () => {};
    const uploadStarted = new Promise<void>((resolve) => (started = resolve));
    const r: ShareRunner = new ShareRunner({
      worker: () => new FakeWorker([10, 20]),
      api: {
        ...base.api,
        uploadShareFile: (_id, _file, o) =>
          new Promise<void>((_resolve, reject) => {
            started();
            o?.signal?.addEventListener('abort', () => reject(o.signal!.reason));
          }),
      },
      store,
    });
    const run = r.run(job());
    await uploadStarted;
    r.cancel();
    const end = await run;
    expect(end.kind).toBe('cancelled');
    expect(base.calls.log).toContain('create');
    expect(base.calls.log).toContain('delete');
    expect(base.calls.log).not.toContain('finish');
    expect(files.size).toBe(0);
  });

  it('refuses before encoding when the limits say no: too many open shares', async () => {
    const worker = new FakeWorker([10]);
    const { api, calls } = fakeApi({ limits: limits({ open_used: 3 }) });
    const { store } = memStore();
    const { r } = runner(worker, api, store);
    const end = await r.run(job());
    expect(end).toMatchObject({ kind: 'error', resumable: false });
    expect((end as { message: string }).message).toMatch(/3 shares uploading or awaiting review/);
    expect(worker.received).toEqual([]);
    expect(calls.log).toEqual(['limits']);
  });

  it('refuses before encoding a recording estimated above the per-share limit', async () => {
    // 2048 x 2048 x 16-bit x 3000 frames ~ 15 GB compressed, over a 10 GiB limit.
    const big = { width: 2048, height: 2048, frameCount: 3000, bitDepth: 16 };
    const worker = new FakeWorker([10]);
    const { api, calls } = fakeApi({ limits: limits({ max_share_bytes: 10 * GiB }) });
    const { store } = memStore();
    const { r } = runner(worker, api, store);
    const end = await r.run(job({}, big));
    expect(end.kind).toBe('error');
    expect((end as { message: string }).message).toMatch(/above the 10\.0 GB limit per share/);
    expect(worker.received).toEqual([]);
    expect(calls.log).toEqual(['limits']);
  });

  it('a 15 GB recording fits the default 500 GB limit (no 10 GB cap)', async () => {
    const big = { width: 2048, height: 2048, frameCount: 3000, bitDepth: 16 };
    const { api, calls } = fakeApi();
    const { store } = memStore();
    const { r } = runner(new FakeWorker([10]), api, store);
    const end = await r.run(job({}, big));
    expect(end.kind).toBe('done');
    expect(calls.log).toContain('create');
  });

  it('refuses before create when the compressed chunks pass the per-share limit', async () => {
    const worker = new FakeWorker(new Array<number>(3).fill(GiB), { fakeBytes: true });
    const { api, calls } = fakeApi({ limits: limits({ max_share_bytes: 2.5 * GiB }) });
    const { files, store } = memStore();
    const { r } = runner(worker, api, store);
    const end = await r.run(job());
    expect(end).toMatchObject({ kind: 'error', resumable: false });
    expect((end as { message: string }).message).toMatch(/larger than the 2\.5 GB limit per share/);
    expect(calls.log).toEqual(['limits']);
    expect(worker.received.some((m) => m.type === 'cancel')).toBe(true);
    expect(files.size).toBe(0);
  });

  it.each([{ protocol_attested: false }, { terms_accepted: false }])(
    'refuses without every consent box ticked (%o), before asking for limits',
    async (over) => {
      const worker = new FakeWorker([10]);
      const { api, calls } = fakeApi();
      const { store } = memStore();
      const { r } = runner(worker, api, store);
      const end = await r.run(job(over));
      expect(end.kind).toBe('error');
      expect(worker.received).toEqual([]);
      expect(calls.log).toEqual([]);
    },
  );

  it('refuses without credit (name and lab), before asking for limits', async () => {
    for (const over of [{ credit_name: '  ' }, { credit_lab: '' }]) {
      const worker = new FakeWorker([10]);
      const { api, calls } = fakeApi();
      const { store } = memStore();
      const { r } = runner(worker, api, store);
      const end = await r.run(job(over));
      expect(end).toMatchObject({ kind: 'error', message: expect.stringMatching(/name and lab/) });
      expect(calls.log).toEqual([]);
    }
  });

  it('reports an encoder error without creating anything', async () => {
    const worker = new FakeWorker([10]);
    worker.postMessage = (msg: ShareWorkerRequest) => {
      worker.received.push(msg);
      if (msg.type === 'start') {
        queueMicrotask(() =>
          worker.onmessage?.({
            data: { type: 'error', message: '0.avi: bad frame' },
          } as MessageEvent<ShareWorkerEvent>),
        );
      }
    };
    const { api, calls } = fakeApi();
    const { store } = memStore();
    const { r } = runner(worker, api, store);
    const end = await r.run(job());
    expect(end).toEqual({ kind: 'error', message: '0.avi: bad frame', resumable: false });
    expect(calls.log).toEqual(['limits']);
  });
});

describe('limitsError', () => {
  it('passes a share that fits', () => {
    expect(limitsError(limits(), GiB)).toBeNull();
  });

  it('names the limit that refuses', () => {
    expect(limitsError(limits(), 600 * GiB, true)).toBe(
      'This recording is about 600.0 GB compressed, above the 500.0 GB limit per share.',
    );
    expect(limitsError(limits({ open_used: 3 }), GiB)).toMatch(/Storage page/);
    expect(limitsError(limits({ user: { limit: 500 * GiB, used: 499.5 * GiB } }), GiB)).toMatch(
      /does not fit your storage: 499\.5 GB of 500\.0 GB used/,
    );
    expect(limitsError(limits({ global_free: 0.5 * GiB }), GiB)).toMatch(
      /CaLab storage is nearly full; please contact the CaLab team/,
    );
    expect(limitsError(limits({ tier: 'new', new_pool_free: 0.5 * GiB }), GiB)).toMatch(
      /reviewing many first shares/,
    );
    expect(limitsError(limits({ tier: 'new', new_pool_free: GiB }), GiB)).toBeNull();
  });
});
