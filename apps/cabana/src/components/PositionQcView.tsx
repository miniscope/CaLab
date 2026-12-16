import type { Component } from 'solid-js';
import { For, Show, createMemo } from 'solid-js';
import { Badge, Meter, StatusNote, type Tone } from '@calab/ui';
import { prepared } from '../lib/project-store.ts';
import { params } from '../lib/settings-store.ts';
import type { QcEventKind, QcVerdict } from '../workers/cabana-types.ts';
import { Note } from './Note.tsx';

const TONE: Record<QcVerdict, Tone> = { pass: 'ok', warn: 'warning', fail: 'critical' };
const tone = (v: QcVerdict | null): Tone => (v ? TONE[v] : 'neutral');
const word = (v: QcVerdict | null) => v ?? 'not measured';

const KIND_LABEL: Record<QcEventKind, string> = {
  lost: 'Lost',
  gap: 'Gap',
  dropped: 'Dropped frames',
  jump: 'Jump',
};

/**
 * The position checks of the session's tracking: one tile per check with its count and status, the
 * strip of where each problem lies on the camera clock, and the list of problems.
 */
export const PositionQcView: Component = () => {
  const qc = () => prepared()?.qc ?? null;
  const events = () => qc()?.events ?? [];
  const span = createMemo(() => {
    const r = qc()?.report;
    const e = events();
    const lo = Math.min(...e.map((x) => x.start_s), 0);
    const hi = Math.max(...e.map((x) => x.stop_s), r?.duration_s ?? 1);
    return { lo, hi: hi > lo ? hi : lo + 1 };
  });
  const t0 = () => prepared()?.series?.cameraT[0] ?? 0;
  return (
    <div class="qc" data-testid="position-qc">
      <Show
        when={qc()}
        fallback={
          <Show
            when={prepared()?.qcError}
            fallback={
              <Note>This session has no position to check. Import it in the Behavior tab.</Note>
            }
          >
            {(m) => <StatusNote tone="critical">{m()}</StatusNote>}
          </Show>
        }
      >
        {(q) => (
          <>
            <p class="qc__facts">
              {q().report.n_samples} samples, {q().report.duration_s.toFixed(1)} s,{' '}
              {q().report.fps_hz.toFixed(1)} Hz camera.
            </p>
            <div class="qc__tiles">
              <Tile
                id="lost"
                title="Lost samples"
                figure={q().report.n_lost}
                verdict={q().report.lost_verdict}
                detail={`${(q().report.lost_fraction * 100).toFixed(1)} % of samples, fails above ${(params().qc.max_lost_fraction * 100).toFixed(0)} %`}
              >
                <Meter
                  label="Lost fraction"
                  value={q().report.lost_fraction}
                  min={0}
                  max={Math.max(0.1, params().qc.max_lost_fraction * 2)}
                  target={params().qc.max_lost_fraction}
                  targetTitle={`limit ${(params().qc.max_lost_fraction * 100).toFixed(0)} %`}
                  tone={tone(q().report.lost_verdict)}
                  size="sm"
                />
              </Tile>
              <Tile
                id="lost-stretch"
                title="Longest lost stretch"
                figure={`${q().report.longest_lost_s.toFixed(2)} s`}
                verdict={q().report.lost_stretch_verdict}
                detail={`${q().report.longest_lost_samples} samples, warns above ${params().qc.max_lost_stretch_s} s`}
              />
              <Tile
                id="jumps"
                title="Jumps"
                figure={q().report.n_jumps}
                verdict={q().report.jump_verdict}
                detail={
                  q().report.speed_measured
                    ? `${q().report.n_jumps} of ${q().report.n_steps} steps faster than ${params().qc.max_speed_cm_s} cm/s, fails above ${(params().qc.max_jump_fraction * 100).toFixed(2)} %`
                    : 'needs the arena scale'
                }
              />
              <Tile
                id="bridged-runs"
                title="Bridged runs"
                figure={q().report.n_bridged_runs}
                detail={`${q().report.n_bridged_samples} samples filled by interpolation`}
              />
              <Tile
                id="gaps"
                title="Lost runs left"
                figure={q().report.n_gaps}
                detail={`${q().report.n_gap_samples} samples, not bridged`}
              />
              <Tile
                id="dropped"
                title="Dropped frames"
                figure={q().report.n_dropped}
                detail="the timing check judges them"
              />
            </div>
            <Show when={!q().report.speed_measured}>
              <StatusNote tone="warning">
                Speed checks need the arena scale: set it in the Arena tab or the project's
                defaults.
              </StatusNote>
            </Show>
            <h3 class="qc__h">Where</h3>
            <svg
              class="qc__strip"
              viewBox="0 0 1000 40"
              preserveAspectRatio="none"
              role="img"
              aria-label="Problems along the recording"
            >
              <rect x="0" y="12" width="1000" height="16" class="qc__track" />
              <For each={events()}>
                {(e) => (
                  <rect
                    class={`qc__mark qc__mark--${e.kind}`}
                    x={((e.start_s - span().lo) / (span().hi - span().lo)) * 1000}
                    y="6"
                    width={Math.max(3, ((e.stop_s - e.start_s) / (span().hi - span().lo)) * 1000)}
                    height="28"
                  />
                )}
              </For>
            </svg>
            <h3 class="qc__h">Problems ({events().length})</h3>
            <div class="qc__table-wrap">
              <table class="qc__table" data-testid="qc-events">
                <thead>
                  <tr>
                    <th>What</th>
                    <th>From (s)</th>
                    <th>Length (s)</th>
                    <th>Samples</th>
                    <th>Value</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={events()}>
                    {(e) => (
                      <tr data-testid="qc-event" data-kind={e.kind}>
                        <td>
                          <Badge tone="warning">{KIND_LABEL[e.kind]}</Badge>
                        </td>
                        <td>{(e.start_s - t0()).toFixed(2)}</td>
                        <td>{(e.stop_s - e.start_s).toFixed(2)}</td>
                        <td>
                          {e.first_sample}
                          {e.last_sample !== e.first_sample ? `–${e.last_sample}` : ''}
                        </td>
                        <td>{Number.isFinite(e.value) ? e.value.toFixed(1) : ''}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          </>
        )}
      </Show>
    </div>
  );
};

/** A check's tile. Tiles without a verdict show what was found and are not judged. */
const Tile: Component<{
  id: string;
  title: string;
  figure: number | string;
  verdict?: QcVerdict | null;
  detail: string;
  children?: import('solid-js').JSX.Element;
}> = (p) => (
  <div
    class="qc__tile"
    data-testid={`qc-${p.id}`}
    data-value={typeof p.figure === 'number' ? p.figure : parseFloat(p.figure)}
    data-status={p.verdict === undefined ? undefined : (p.verdict ?? 'not_measured')}
  >
    <div class="qc__tile-head">
      <span>{p.title}</span>
      <Show when={p.verdict !== undefined}>
        <Badge tone={tone(p.verdict ?? null)}>{word(p.verdict ?? null)}</Badge>
      </Show>
    </div>
    <div class="qc__figure">{p.figure}</div>
    <div class="qc__detail">{p.detail}</div>
    {p.children}
  </div>
);
