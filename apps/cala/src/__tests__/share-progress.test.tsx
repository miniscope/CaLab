import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { ShareProgress } from '../components/SharePanel.tsx';
import { phaseFeed, type ShareUiStore } from '../lib/share-store.ts';
import type { SharePhase } from '../lib/share-runner.ts';

vi.mock('uplot', () => ({ default: class {} }));
vi.mock('@dschz/solid-uplot', () => ({ SolidUplot: () => null }));

const MiB = 1024 * 1024;

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

function uploading(sent: number, fileDone: number): SharePhase {
  return {
    kind: 'uploading',
    shareId: 's',
    index: 1,
    count: 2,
    name: 'chunk-001.calaraw.gz',
    sentBytes: sent,
    totalBytes: 8 * MiB,
    fileDone,
    fileBytes: 4 * MiB,
  };
}

function mount(phase: () => SharePhase, rate: () => number | null) {
  const share = {
    phase,
    rate,
    label: () => 'rec-1',
    active: () => true,
    cancel: vi.fn(),
  } as unknown as ShareUiStore;
  const host = document.createElement('div');
  document.body.append(host);
  render(() => <ShareProgress share={share} />, host);
  return host;
}

describe('share progress', () => {
  it('shows total and per-file bars with percent, bytes, speed and time left', () => {
    const [phase, setPhase] = createSignal<SharePhase>(uploading(5 * MiB, MiB));
    const [rate, setRate] = createSignal<number | null>(null);
    // eslint-disable-next-line solid/reactivity -- accessors handed to the fake store
    const host = mount(phase, rate);
    const total = host.querySelector('[data-testid="share-progress-bar"]')!;
    const file = host.querySelector('[data-testid="share-file-progress"]')!;

    expect(total.textContent).toContain('Uploading file 2 of 2');
    expect(total.textContent).toContain('5 MB of 8 MB · estimating…');
    const bar = total.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('63');
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('100');
    expect(file.textContent).toContain('chunk-001.calaraw.gz');
    expect(file.textContent).toContain('25%');
    expect(file.querySelector('[role="progressbar"]')!.getAttribute('aria-label')).toBe(
      'Upload of chunk-001.calaraw.gz',
    );

    setRate(MiB / 100); // 3 MB left at ~10 kB/s
    setPhase(uploading(5 * MiB, MiB));
    expect(total.textContent).toContain('5 MB of 8 MB · 10 kB/s, about 5 min left');
    expect(file.textContent).toContain('1 MB of 4 MB · 10 kB/s, about 5 min left');
  });

  it('has no per-file bar outside hashing and uploading', () => {
    const host = mount(
      () => ({ kind: 'creating', files: 2, bytes: 8 * MiB }),
      () => null,
    );
    expect(host.querySelector('[data-testid="share-file-progress"]')).toBeNull();
  });
});

describe('phaseFeed', () => {
  it('throttles progress, passes other phases at once and measures the speed per phase', () => {
    vi.useFakeTimers();
    const seen: SharePhase[] = [];
    const rates: (number | null)[] = [];
    const feed = phaseFeed(
      (p) => seen.push(p),
      (r) => rates.push(r),
      () => Date.now(),
      250,
    );
    feed(uploading(0, 0));
    for (let i = 1; i <= 10; i++) feed(uploading(i * MiB, 0));
    expect(seen).toHaveLength(1); // the rest wait for the next tick
    vi.advanceTimersByTime(250);
    expect(seen).toHaveLength(2);
    expect((seen[1] as { sentBytes: number }).sentBytes).toBe(10 * MiB);

    // A few seconds at 1 MiB/s give a speed.
    for (let s = 1; s <= 4; s++) {
      vi.advanceTimersByTime(1000);
      feed(uploading((10 + s) * MiB, 0));
    }
    vi.advanceTimersByTime(250);
    expect(rates.at(-1)).toBeGreaterThan(0);

    // A new phase shows at once, drops the pending update and resets the speed.
    feed(uploading(15 * MiB, 0));
    feed({ kind: 'finishing', shareId: 's' });
    expect(seen.at(-1)).toEqual({ kind: 'finishing', shareId: 's' });
    expect(rates.at(-1)).toBeNull();
    vi.advanceTimersByTime(1000);
    expect(seen.at(-1)!.kind).toBe('finishing');
  });
});
