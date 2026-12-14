import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createRoot } from 'solid-js';
import { SHARE_TERMS_VERSION } from '@calab/community';
import { UploadPanel } from '../components/UploadPanel.tsx';
import type { StagedFile } from '../lib/staged.ts';
import { createUploadJob, type ShareDraft, type UploadJob } from '../lib/upload-job.ts';
import { flush, ME, mocks, resetMocks } from './mock-community.ts';

vi.mock('@calab/community', async (orig) => ({
  ...(await orig<object>()),
  ...(await import('./mock-community.ts')).mocks,
}));

const MiB = 1024 * 1024;

const DRAFT: ShareDraft = {
  app: 'general',
  title: 'Progress test',
  benchmark_ok: true,
  terms_accepted: true,
  rights_attested: true,
  protocol_attested: true,
  credit_name: 'Jane Doe',
  credit_lab: 'Doe Lab',
  contact_ok: true,
  terms_version: SHARE_TERMS_VERSION,
};

function staged(name: string, bytes: number): StagedFile {
  return {
    id: 1,
    file: new File([new Uint8Array(bytes)], name),
    path: name,
    name,
    kind: 'raw-imaging',
  };
}

type Progress = (done: number, total: number) => void;

/** A transfer the test drives: its progress callback and how to end it. */
interface Pending {
  progress: Progress;
  finish: () => void;
}

let hashing: Pending | null;
let uploading: Pending | null;

function controlled(set: (p: Pending) => void, result: unknown) {
  return (...args: unknown[]) =>
    new Promise((resolve) => {
      const opts = args.at(-1) as { onProgress: Progress };
      set({ progress: opts.onProgress, finish: () => resolve(result) });
    });
}

beforeEach(() => {
  resetMocks();
  localStorage.clear();
  hashing = null;
  uploading = null;
  mocks.sha256File.mockImplementation(controlled((p) => (hashing = p), 'f'.repeat(64)));
  mocks.createShare.mockImplementation(async () => 'share-1');
  mocks.uploadShareFile.mockImplementation(controlled((p) => (uploading = p), undefined));
  mocks.finishShare.mockImplementation(async () => 'uploaded');
});

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
});

const q = (sel: string) => document.querySelector<HTMLElement>(sel);
const text = (sel: string) => q(sel)?.textContent ?? '';
const bar = (sel: string) => q(`${sel} [role="progressbar"]`)!;

describe('upload progress', () => {
  it('shows bar, percent, bytes, then speed and time left, per file and in total', async () => {
    let t = 0;
    const root = document.createElement('div');
    document.body.appendChild(root);
    let job!: UploadJob;
    dispose = render(() => {
      job = createUploadJob({ userId: () => ME.id, now: () => t, throttleMs: 0 });
      return <UploadPanel job={job} onDone={() => {}} />;
    }, root);

    const run = job.start(DRAFT, [staged('a.avi', 8 * MiB)]);
    await flush();
    expect(job.phase()).toBe('hashing');
    expect(bar('[data-testid="hash-progress"]').getAttribute('aria-valuemin')).toBe('0');
    expect(bar('[data-testid="hash-progress"]').getAttribute('aria-valuemax')).toBe('100');

    // Too early for a speed.
    t = 2_000;
    hashing!.progress(2 * MiB, 8 * MiB);
    await flush();
    expect(text('[data-testid="hash-progress"]')).toContain('2.0 MB of 8.0 MB · estimating…');
    expect(text('[data-testid="hash-progress"]')).toContain('25%');

    // After a few seconds: 1 MB/s, 4 s left.
    t = 4_000;
    hashing!.progress(4 * MiB, 8 * MiB);
    await flush();
    expect(bar('[data-testid="hash-progress"]').getAttribute('aria-valuenow')).toBe('50');
    expect(text('[data-testid="hash-progress"]')).toContain(
      '4.0 MB of 8.0 MB · 1.0 MB/s, less than a minute left',
    );
    expect(text('[data-testid="upload-file"]')).toContain('50% · 4.0 MB of 8.0 MB');
    expect(text('[data-testid="upload-file-rate"]')).toBe('1.0 MB/s, less than a minute left');

    t = 5_000;
    hashing!.finish();
    await flush();
    expect(job.phase()).toBe('uploading');
    // A new phase: the speed starts over.
    expect(text('[data-testid="upload-progress"]')).toContain('0 B of 8.0 MB · estimating…');

    // 0.1 MB/s (shown as 102 kB/s) for 12 s: 6.8 MB left is about 68 s.
    for (let i = 1; i <= 12; i++) {
      t = 5_000 + i * 1_000;
      uploading!.progress(i * 0.1 * MiB, 8 * MiB);
    }
    await flush();
    expect(text('[data-testid="upload-progress"]')).toContain(
      '1.2 MB of 8.0 MB · 102 kB/s, about 1 min left',
    );

    // A part fails and starts again: the bar goes back, the speed stays positive.
    t = 18_000;
    uploading!.progress(0.2 * MiB, 8 * MiB);
    await flush();
    expect(bar('[data-testid="upload-progress"]').getAttribute('aria-valuenow')).toBe('3');
    expect(job.rate()!).toBeGreaterThan(0);

    t = 19_000;
    uploading!.finish();
    await run;
    expect(job.phase()).toBe('done');
  });

  it('reaches the UI at most about four times a second', async () => {
    vi.useFakeTimers();
    const job = createRoot(() => createUploadJob({ userId: () => ME.id, now: () => Date.now() }));
    void job.start(DRAFT, [staged('a.avi', 1000)]);
    expect(hashing).not.toBeNull();
    for (let done = 100; done <= 900; done += 100) hashing!.progress(done, 1000);
    // The first update shows at once; the rest wait for the next tick.
    expect(job.files[0].hashed).toBe(100);
    vi.advanceTimersByTime(249);
    expect(job.files[0].hashed).toBe(100);
    vi.advanceTimersByTime(1);
    expect(job.files[0].hashed).toBe(900);
    job.reset();
  });
});
