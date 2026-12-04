import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'solid-js/web';
import type { JSX } from 'solid-js';
import { SessionsPanel } from '../SessionsPanel.tsx';
import { SessionStrip } from '../SessionStrip.tsx';
import { TraceSessionStrip } from '../../traces/TraceSessionStrip.tsx';
import type { SessionRow, SessionsSummary } from '../../../lib/session-display.ts';
import type { TraceResultEntry } from '../../../lib/iteration-store.ts';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function mount(fn: () => JSX.Element): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  dispose = render(fn, host);
  return host;
}

function row(k: number, over: Partial<SessionRow> = {}): SessionRow {
  return {
    index: k,
    ref: `s${k}/img`,
    label: `s${k}`,
    color: ['red', 'green', 'blue'][k],
    start: new Date(2026, 11, 24, 10 + k),
    startFrame: k * 600,
    frames: 600,
    minutes: 1,
    cells: 10,
    qcPass: 8,
    activity: 120,
    tau: { subsets: 4, median: 0.5, spread: 0.02 },
    z: 0.5,
    flagged: false,
    alphaRatio: 1,
    ...over,
  };
}

/** Three sessions read against a pooled tau decay of 0.5 s; the last is quiet and flagged. */
const summary: SessionsSummary = {
  rows: [
    row(0),
    row(1, { tau: { subsets: 4, median: 0.55, spread: 0.02 } }),
    row(2, {
      activity: 30,
      tau: { subsets: 4, median: 0.25, spread: 0.05 },
      z: -12.5,
      flagged: true,
      alphaRatio: 4,
    }),
  ],
  pooledTauDecay: 0.5,
  spread: 0.025,
  se: 0.006,
  subsets: 12,
  flagZ: 3,
};

describe('SessionsPanel', () => {
  it('shows an empty state for a load of one session', () => {
    const host = mount(() => <SessionsPanel summary={null} />);
    expect(host.querySelector('[data-testid="sessions-panel"]')).toBeNull();
    expect(host.textContent).toContain('Load the sessions of a cala Joint run together');
  });

  it('draws one row per session on fixed axes, with the flagged session hollow', () => {
    const host = mount(() => <SessionsPanel summary={summary} />);
    const rows = host.querySelectorAll<HTMLElement>('[data-testid="session-row"]');
    expect(rows).toHaveLength(3);
    // Tau decay relative to the pooled value on 0.5x to 1.5x: 1.1x at 60 %, 0.5x at the edge.
    const dot = (r: Element) => r.querySelector<HTMLElement>('.range-bar__dot')!;
    expect(dot(rows[1]).style.left).toBe('60%');
    expect(dot(rows[2]).style.left).toBe('0%');
    expect(dot(rows[2]).classList.contains('range-bar__dot--hollow')).toBe(true);
    expect(dot(rows[0]).classList.contains('range-bar__dot--hollow')).toBe(false);
    // The pooled reference sits at 1x; the band is the pooled value +- the spread of all subsets.
    expect(rows[0].querySelector<HTMLElement>('.range-bar__ref')!.style.left).toBe('50%');
    const band = rows[0].querySelector<HTMLElement>('.range-bar__band')!;
    expect(parseFloat(band.style.left)).toBeCloseTo(45, 6);
    expect(parseFloat(band.style.width)).toBeCloseTo(10, 6);
    // Only the flagged session carries the flag, and its z.
    expect(host.querySelectorAll('[data-testid="session-flag"]')).toHaveLength(1);
    expect(rows[2].dataset.flagged).toBe('true');
    expect(rows[2].textContent).toContain('z -12.5');
    // An alpha ratio beyond x2 is drawn at the edge of the fixed axis, not rescaled.
    const alphaBars = host.querySelectorAll<HTMLElement>('[aria-label^="Alpha ratio of s2"]');
    expect(alphaBars[0].querySelector<HTMLElement>('.range-bar__dot')!.style.left).toBe('100%');
  });

  it('reads the activity bar on its fixed log axis', () => {
    const host = mount(() => <SessionsPanel summary={summary} />);
    const meters = host.querySelectorAll<HTMLElement>('[aria-label^="Activity of"]');
    expect(meters).toHaveLength(3);
    expect(meters[0].getAttribute('aria-valuetext')).toBe('120');
    // 1 to 1000 per minute, log: 120/min sits at log10(120)/3 of the track.
    const fill = meters[0].querySelector<HTMLElement>('.meter__fill')!;
    expect(parseFloat(fill.style.width)).toBeCloseTo((Math.log10(120) / 3) * 100, 2);
  });

  it('plots tau decay by session start with the pooled numbers', () => {
    const host = mount(() => <SessionsPanel summary={summary} />);
    expect(host.querySelectorAll('[data-testid="drift-point"]')).toHaveLength(3);
    const stats = host.querySelector('[data-testid="sessions-stats"]')!.textContent!;
    expect(stats).toContain('pooled 500 ms');
    expect(stats).toContain('spread 25 ms');
    expect(stats).toContain('SE 6 ms');
    expect(stats).toContain('12 subsets');
    expect(host.textContent).toContain('10:00');
    expect(host.textContent).toContain('12:00');
  });

  it('shows rows before the run fits a kernel, without the plot', () => {
    const early: SessionsSummary = {
      ...summary,
      rows: summary.rows.map((r) => ({
        ...r,
        activity: null,
        tau: { subsets: 0, median: null, spread: null },
        z: null,
        flagged: false,
        alphaRatio: null,
      })),
      pooledTauDecay: null,
      spread: null,
      se: null,
    };
    const host = mount(() => <SessionsPanel summary={early} />);
    expect(host.querySelectorAll('[data-testid="session-row"]')).toHaveLength(3);
    expect(host.querySelector('.range-bar__dot')).toBeNull();
    expect(host.querySelector('svg')).toBeNull();
  });
});

describe('SessionStrip', () => {
  it('draws one block per session, as wide as its frames', () => {
    const host = mount(() => <SessionStrip summary={summary} insetLeft={20} />);
    const blocks = host.querySelectorAll<HTMLElement>('.session-strip__block');
    expect(blocks).toHaveLength(3);
    expect(blocks[0].style.flex).toMatch(/^600 1 0/);
    expect(blocks[2].textContent).toContain('⚑');
    expect(host.querySelector<HTMLElement>('.session-strip')!.style.paddingLeft).toBe('20px');
  });

  it('draws nothing for a load of one session', () => {
    const host = mount(() => <SessionStrip summary={null} />);
    expect(host.querySelector('.session-strip')).toBeNull();
  });
});

describe('TraceSessionStrip', () => {
  const fit = (alpha: number) => ({ alpha, baseline: 0, threshold: 0, pve: 0.5, pveCeiling: null });
  const result: TraceResultEntry = {
    cellIndex: 0,
    subsetIdx: -1,
    sCounts: new Float32Array(1800),
    alpha: 1,
    baseline: 0,
    threshold: 0,
    pve: 0.5,
    sessions: [fit(2), fit(2), null],
    spikeSize: 41.25,
    sizeSession: 1,
  };

  it('shows the spike size, the session that set it, and alpha by session', () => {
    const host = mount(() => <TraceSessionStrip result={result} summary={summary} />);
    expect(host.textContent).toContain('spike size 41.3');
    expect(host.textContent).toContain('set in');
    expect(host.textContent).toContain('s1');
    const dots = host.querySelectorAll<HTMLElement>(
      '[data-testid="trace-alpha-by-session"] .range-bar__dot',
    );
    // The unsolved session has no dot; the two solved ones sit at x1 (the middle of x0.5..x2, log).
    expect(dots).toHaveLength(2);
    expect(dots[0].style.left).toBe('50%');
  });

  it('draws nothing for a subset result or a load of one session', () => {
    const sub = { ...result, subsetIdx: 2, sessions: undefined };
    const host = mount(() => (
      <>
        <TraceSessionStrip result={sub} summary={summary} />
        <TraceSessionStrip result={result} summary={null} />
      </>
    ));
    expect(host.querySelector('[data-testid="trace-sessions"]')).toBeNull();
  });
});
