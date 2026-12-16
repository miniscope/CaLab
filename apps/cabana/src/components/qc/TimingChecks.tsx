import type { Component } from 'solid-js';
import { For, Show, createSignal } from 'solid-js';
import { FactTile, StatusNote } from '@calab/ui';
import { prepared } from '../../lib/project-store.ts';
import { params } from '../../lib/settings-store.ts';
import type { TimingChecks as Timing, TimingReport } from '../../workers/cabana-types.ts';
import { Note } from '../Note.tsx';
import { PlotCard, QcFrame, type CheckRow } from './QcFrame.tsx';

const pct = (f: number, d = 1) => `${(f * 100).toFixed(d)}%`;
const ms = (s: number) => `${(s * 1000).toFixed(1)} ms`;
const isError = (x: unknown): x is { error: string } =>
  typeof x === 'object' && x !== null && 'error' in x;

function frameTimesRow(id: string, label: string, r: Timing['neural'] | null): CheckRow {
  if (r === null) return { id, label, result: null, value: 'no time stamps' };
  if (isError(r)) return { id, label, result: null, value: r.error };
  return {
    id,
    label,
    result: r.verdict,
    value: `${pct(r.dropped_fraction, 2)} dropped, jitter ${ms(r.jitter_s)} · allow 1%, ${ms(r.jitter_limit_s)}`,
  };
}

/** The check rows of the timing checks. */
export function timingRows(t: Timing): CheckRow[] {
  const c = t.coverage;
  return [
    frameTimesRow('neural', 'Neural frame times', t.neural),
    frameTimesRow('camera', 'Camera frame times', t.camera),
    c === null
      ? { id: 'coverage', label: 'Camera covers the recording', result: null, value: 'no camera' }
      : isError(c)
        ? { id: 'coverage', label: 'Camera covers the recording', result: null, value: c.error }
        : {
            id: 'coverage',
            label: 'Camera covers the recording',
            result: c.verdict,
            value: `${pct(c.outside_fraction)} of neural frames uncovered · allow 1%`,
          },
  ];
}

const W = 600;
const H = 200;
const PAD = 30;

/** Timing checks: dropped frames and jitter per clock, and the camera's cover of the recording. */
export const TimingChecks: Component<{ onClose: () => void; onOpenSetup: () => void }> = (p) => {
  const timing = () => prepared()?.timing ?? null;
  const [check, setCheck] = createSignal('neural');
  const clock = () => params().preprocess.clock;
  return (
    <QcFrame
      title="Timing checks"
      group="timing"
      testid="qc-timing"
      help="Checks of the time stamps: frames the miniscope or camera dropped, jitter between frames, and whether the camera recorded throughout the neural recording once its times are put on the neural clock. Time stamps are never changed here."
      rows={timing() ? timingRows(timing()!) : []}
      selected={check()}
      onSelect={setCheck}
      status="Nothing to correct here"
      onClose={() => p.onClose()}
      aside={
        <div class="qc-item" data-testid="qc-clock">
          <h3 class="qc-plot__title">Clock settings</h3>
          <FactTile label="Offset" value={`${clock().offset_s} s`} note="behavior minus neural" />
          <FactTile label="Scale" value={String(clock().scale)} />
          <p class="qc-item__note">
            Time stamps are never changed. The offset and scale put the camera's times on the neural
            clock.
          </p>
          <button
            type="button"
            class="btn-secondary btn-small"
            data-testid="qc-open-setup"
            onClick={() => p.onOpenSetup()}
          >
            Open Experimental setup
          </button>
        </div>
      }
    >
      <Show
        when={timing()}
        fallback={
          <Show
            when={prepared()?.timingError}
            fallback={<Note>Timing checks need the session's neural time stamps.</Note>}
          >
            {(m) => <StatusNote tone="critical">{m()}</StatusNote>}
          </Show>
        }
      >
        {(t) => (
          <div class="qc-plots">
            <Progress t={t()} />
            <Recordings t={t()} />
          </div>
        )}
      </Show>
    </QcFrame>
  );
};

/** Both recordings' progress on the neural clock. */
const Progress: Component<{ t: Timing }> = (p) => {
  const pr = () => p.t.progress;
  const line = (vals: (number | null)[]) => {
    const g = pr()!;
    const t0 = g.t[0];
    const t1 = g.t[g.t.length - 1];
    const step = Math.max(1, Math.ceil(g.t.length / 1500));
    const pts: string[] = [];
    for (let i = 0; i < g.t.length; i += step) {
      const v = vals[i];
      if (v === null) continue;
      const x = PAD + ((g.t[i] - t0) / Math.max(1e-9, t1 - t0)) * (W - 2 * PAD);
      pts.push(`${x},${H - PAD - (v / 100) * (H - 2 * PAD)}`);
    }
    return pts.join(' ');
  };
  return (
    <PlotCard
      title="Recording progress on the neural clock"
      testid="qc-progress"
      help={
        <>
          <p>
            How far each recording has got (% of its frames) against time on the neural clock. Blue:
            the miniscope. Amber dashed: the behavior camera, after the clock offset and scale.
          </p>
          <p>
            Lines on top of each other mean the clocks agree. A sideways shift is an offset; lines
            that drift apart are a scale (rate) difference; a flat step is frames missing.
          </p>
        </>
      }
    >
      <Show
        when={pr()}
        fallback={<Note>The clock plot needs both neural and camera time stamps.</Note>}
      >
        <svg viewBox={`0 0 ${W} ${H}`} class="qc-svg" role="img" aria-label="Clock progress">
          <polyline class="qc-svg__path" points={line(pr()!.a_pct)} />
          <polyline class="qc-svg__camera" points={line(pr()!.b_pct)} />
          <text x={PAD} y={H - 8} class="qc-svg__label">
            {pr()!.t[0].toFixed(0)} s
          </text>
          <text x={W - PAD} y={H - 8} class="qc-svg__label" text-anchor="end">
            {pr()!.t[pr()!.t.length - 1].toFixed(0)} s (neural clock)
          </text>
          <text x="4" y={PAD} class="qc-svg__label">
            100%
          </text>
        </svg>
      </Show>
    </PlotCard>
  );
};

/** One row per recording: frames, rate, dropped and jitter against their limits. */
const Recordings: Component<{ t: Timing }> = (p) => {
  const rows = () =>
    [
      ['Miniscope', p.t.neural],
      ['Behavior camera', p.t.camera],
    ].filter((r): r is [string, TimingReport] => r[1] !== null && !isError(r[1]));
  return (
    <table class="qc-table" data-testid="qc-recordings">
      <thead>
        <tr>
          <th>Recording</th>
          <th>Frames</th>
          <th>Median rate</th>
          <th>Dropped (allow 1%)</th>
          <th>Jitter (allow)</th>
        </tr>
      </thead>
      <tbody>
        <For each={rows()}>
          {([name, r]) => (
            <tr data-result={r.verdict}>
              <td>{name}</td>
              <td>{r.n_frames}</td>
              <td>{r.fs_median_hz.toFixed(2)} Hz</td>
              <td>
                {r.n_dropped} ({pct(r.dropped_fraction, 2)})
              </td>
              <td>
                {ms(r.jitter_s)} ({ms(r.jitter_limit_s)})
              </td>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  );
};
