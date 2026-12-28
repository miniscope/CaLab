import type { Component } from 'solid-js';
import { For, Match, Show, Switch, createMemo, createSignal } from 'solid-js';
import { StatusNote } from '@calab/ui';
import { prepared } from '../../lib/project-store.ts';
import { params, setParam } from '../../lib/settings-store.ts';
import { keptFrames, setKeptFrames } from '../../lib/qc-review.ts';
import {
  applyChoices,
  clock,
  jumpFrames,
  savedChoice,
  type JumpChoice,
} from '../../lib/position-jumps.ts';
import type { PositionQcResult, QcEvent, QcVerdict } from '../../workers/cabana-types.ts';
import { restoreChanges, shownChoice } from '../../lib/restore-preview.ts';
import { Note } from '../Note.tsx';
import { PreviewTick } from './PreviewTick.tsx';
import { PositionPlots } from './PositionPlots.tsx';
import { QcFrame, type CheckRow } from './QcFrame.tsx';

type CheckId = 'lost' | 'lost-stretch' | 'jumps' | 'dropped';
const ITEMS: Record<CheckId, QcEvent['kind'][]> = {
  lost: ['lost', 'gap'],
  'lost-stretch': ['lost', 'gap'],
  jumps: ['jump'],
  dropped: ['dropped'],
};
const NOUN: Record<QcEvent['kind'], string> = {
  lost: 'Lost stretch',
  gap: 'Lost stretch',
  jump: 'Jump',
  dropped: 'Dropped frames',
};
const pct = (f: number, d = 1) => `${(f * 100).toFixed(d)}%`;
const res = (v: QcVerdict | null) => v;

/** The check rows of a position QC result. */
export function positionRows(q: PositionQcResult): CheckRow[] {
  const r = q.report;
  const qc = params().qc;
  return [
    {
      id: 'lost',
      label: 'Lost frames',
      result: res(r.lost_verdict),
      value: `${pct(r.lost_fraction)} · allow ${pct(qc.max_lost_fraction, 0)}`,
    },
    {
      id: 'lost-stretch',
      label: 'Longest lost stretch',
      result: res(r.lost_stretch_verdict),
      value: `${r.longest_lost_s.toFixed(2)} s · allow ${qc.max_lost_stretch_s} s`,
    },
    {
      id: 'jumps',
      label: 'Implausible jumps',
      result: res(r.jump_verdict),
      value: r.speed_measured
        ? `${r.n_jumps} of ${r.n_steps} steps · allow ${pct(qc.max_jump_fraction, 2)}`
        : 'needs the arena scale',
    },
    {
      id: 'dropped',
      label: 'Dropped camera frames',
      result: null,
      value: `${r.n_dropped} · judged in Timing`,
    },
  ];
}

/** Jumps left out by the saved settings (the blue corrections count on the box). */
export function positionCorrections(): number {
  const p = prepared();
  const ex = new Set(params().preprocess.tracking.exclude_frames);
  if (!p?.qc || !p.series?.frames) return 0;
  return p.qc.events.filter(
    (e) => e.kind === 'jump' && savedChoice(jumpFrames(e, p.series!.frames), ex, new Set()),
  ).length;
}

/** Position checks: lost frames, lost stretches, jumps with a choice each, dropped frames. */
export const PositionChecks: Component<{ onClose: () => void }> = (p) => {
  const qc = () => prepared()?.qc ?? null;
  const series = () => prepared()?.series ?? null;
  const [check, setCheck] = createSignal<CheckId>('jumps');
  const [at, setAt] = createSignal(0);
  const items = createMemo(() =>
    (qc()?.events ?? []).filter((e) => ITEMS[check()].includes(e.kind)),
  );
  const item = () => items()[Math.min(at(), items().length - 1)] ?? null;
  const select = (id: string) => {
    setCheck(id as CheckId);
    setAt(0);
  };

  const jumps = createMemo(() => (qc()?.events ?? []).filter((e) => e.kind === 'jump'));
  const frames = () => series()?.frames ?? null;
  const jumpFrameLists = createMemo(() => jumps().map((e) => jumpFrames(e, frames())));
  const saved = createMemo(() => {
    const ex = new Set(params().preprocess.tracking.exclude_frames);
    const kp = new Set(keptFrames());
    return jumpFrameLists().map((f) => savedChoice(f, ex, kp));
  });
  const [drafts, setDrafts] = createSignal(new Map<number, JumpChoice | undefined>());
  /** Previewing the original data: no jump has a choice. Nothing is saved until Apply. */
  const [restoring, setRestoring] = createSignal(false);
  const hasSaved = () => saved().some((c) => c !== undefined);
  const choiceOf = (i: number) => shownChoice(restoring(), drafts(), saved(), i);
  /** What Apply would change: the restore, or the choices drafted. */
  const pending = () => (restoring() ? restoreChanges(saved()) : drafts());
  const choose = (i: number, c: JumpChoice | undefined) => {
    setRestoring(false);
    const next = new Map(drafts());
    if (c === saved()[i]) next.delete(i);
    else next.set(i, c);
    setDrafts(next);
  };
  const undecided = () =>
    jumps()
      .map((_, i) => i)
      .filter((i) => jumpFrameLists()[i].length > 0 && choiceOf(i) === undefined);
  const counts = () => {
    const c = jumps().map((_, i) => choiceOf(i));
    return {
      out: c.filter((x) => x === 'leave_out').length,
      kept: c.filter((x) => x === 'keep').length,
      none: c.filter((x) => x === undefined).length,
    };
  };
  const apply = () => {
    if (!pending().size) return;
    const next = applyChoices(
      jumpFrameLists(),
      pending(),
      params().preprocess.tracking.exclude_frames,
      keptFrames(),
    );
    setParam('/preprocess/tracking/exclude_frames', next.excluded);
    setKeptFrames(next.kept);
    setRestoring(false);
  };
  const scale = () => {
    const s = series();
    if (!s) return null;
    return s.units === 'cm' ? 1 : (params().preprocess.arena.cm_per_px ?? null);
  };
  const jumpIndex = () => (item() ? jumps().indexOf(item()!) : -1);

  return (
    <QcFrame
      title="Position · QC"
      group="position"
      testid="qc-position"
      help="Checks of the raw tracked positions, before gap filling and smoothing. Pick a check on the left to see where it found problems. Jumps can be left out or kept one by one; nothing changes until Apply."
      rows={qc() ? positionRows(qc()!) : []}
      selected={check()}
      onSelect={select}
      drafts={pending().size}
      onApply={jumps().length ? apply : undefined}
      status={qc() ? undefined : 'Nothing to check'}
      onClose={() => p.onClose()}
      aside={
        <ItemPanel
          kind={check()}
          items={items()}
          at={Math.min(at(), Math.max(0, items().length - 1))}
          onStep={setAt}
          start={series()?.cameraT[0] ?? 0}
          frames={item() && item()!.kind === 'jump' ? jumpFrameLists()[jumpIndex()] : []}
          hasFrameNumbers={frames() !== null}
          choice={jumpIndex() >= 0 ? choiceOf(jumpIndex()) : undefined}
          onChoose={(c) => choose(jumpIndex(), c)}
          counts={counts()}
          restore={
            jumps().length > 0
              ? {
                  checked: restoring(),
                  onChange: setRestoring,
                  disabled: hasSaved() ? null : 'No corrections applied yet.',
                }
              : undefined
          }
          onLeaveOutRest={() => {
            setRestoring(false);
            const next = new Map(drafts());
            for (const i of undecided()) next.set(i, 'leave_out');
            setDrafts(next);
          }}
          gapLimit={params().preprocess.tracking.max_gap_s}
        />
      }
    >
      <Show
        when={qc() && series()}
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
        <Facts q={qc()!} />
        <Show when={!qc()!.report.speed_measured}>
          <StatusNote tone="warning">
            Speed checks need the arena scale: set it in Experimental setup.
          </StatusNote>
        </Show>
        <PositionPlots
          series={series()!}
          flags={qc()!.flags}
          selected={item()}
          scale={scale()}
          maxSpeed={params().qc.max_speed_cm_s}
        />
      </Show>
    </QcFrame>
  );
};

/** The right column: step through the selected check's items and decide jumps. */
const ItemPanel: Component<{
  kind: CheckId;
  items: QcEvent[];
  at: number;
  onStep: (i: number) => void;
  start: number;
  frames: number[];
  hasFrameNumbers: boolean;
  choice: JumpChoice | undefined;
  onChoose: (c: JumpChoice | undefined) => void;
  counts: { out: number; kept: number; none: number };
  onLeaveOutRest: () => void;
  gapLimit: number;
  /** The "Restore original data" tick; absent when there are no jumps to correct. */
  restore?: { checked: boolean; onChange: (on: boolean) => void; disabled: string | null };
}> = (p) => {
  const e = () => p.items[p.at] ?? null;
  return (
    <div class="qc-item" data-testid="qc-item">
      <Show when={e()} fallback={<p class="qc-item__note">Nothing flagged by this check.</p>}>
        {(ev) => (
          <>
            <div class="qc-item__step">
              <button
                type="button"
                class="btn-secondary btn-small"
                aria-label="Previous"
                data-testid="qc-prev"
                disabled={p.at === 0}
                onClick={() => p.onStep(p.at - 1)}
              >
                ‹
              </button>
              <span class="qc-item__count" data-testid="qc-item-count">
                {NOUN[ev().kind]} {p.at + 1} of {p.items.length}
              </span>
              <button
                type="button"
                class="btn-secondary btn-small"
                aria-label="Next"
                data-testid="qc-next"
                disabled={p.at >= p.items.length - 1}
                onClick={() => p.onStep(p.at + 1)}
              >
                ›
              </button>
            </div>
            <p class="qc-item__where">
              at {clock(ev().start_s - p.start)} · {(ev().stop_s - ev().start_s).toFixed(2)} s
              <Show when={ev().kind === 'jump'}> · up to {ev().value.toFixed(0)} cm/s</Show>
            </p>
            <Switch>
              <Match when={ev().kind === 'jump' && !p.hasFrameNumbers}>
                <p class="qc-item__note">
                  Choices need the position file's frame numbers, which this file does not have.
                </p>
              </Match>
              <Match when={ev().kind === 'jump' && p.frames.length === 0}>
                <p class="qc-item__note">
                  A single step: the position moved and stayed, so there is no frame to replace.
                </p>
              </Match>
              <Match when={ev().kind === 'jump'}>
                <fieldset class="qc-item__choices" data-testid="qc-jump-choice">
                  <legend class="qc-sr">What to do with this jump</legend>
                  <For
                    each={
                      [
                        ['leave_out', 'Leave out'],
                        ['keep', 'Keep as real'],
                        [undefined, 'Not decided'],
                      ] as const
                    }
                  >
                    {([c, label]) => (
                      <label>
                        <input
                          type="radio"
                          name="jump-choice"
                          checked={p.choice === c}
                          onChange={() => p.onChoose(c)}
                        />{' '}
                        {label}
                      </label>
                    )}
                  </For>
                  <p class="qc-item__note">
                    Leave out makes {p.frames.length} {p.frames.length === 1 ? 'frame' : 'frames'}{' '}
                    lost; gap filling then fills them when the gap is up to {p.gapLimit} s.
                  </p>
                </fieldset>
              </Match>
              <Match when={ev().kind === 'dropped'}>
                <p class="qc-item__note">
                  The camera skipped frames here. Timing · QC judges dropped frames.
                </p>
              </Match>
              <Match when={true}>
                <p class="qc-item__note">
                  No fix per stretch. Gap filling in Preprocess fills lost runs up to {p.gapLimit}{' '}
                  s; a longer one stays lost.
                </p>
              </Match>
            </Switch>
          </>
        )}
      </Show>
      <Show when={p.kind === 'jumps' && p.items.length > 0}>
        <div class="qc-item__totals" data-testid="qc-jump-totals">
          Jumps: {p.counts.out} left out · {p.counts.kept} kept · {p.counts.none} not decided
        </div>
        <button
          type="button"
          class="btn-secondary btn-small"
          data-testid="qc-leave-out-rest"
          disabled={p.counts.none === 0 || !p.hasFrameNumbers}
          onClick={() => p.onLeaveOutRest()}
        >
          Leave out all not decided
        </button>
      </Show>
      <Show when={p.restore}>
        {(r) => (
          <PreviewTick
            label="Restore original data"
            previews="the original data, without the jump choices"
            checked={r().checked}
            onChange={r().onChange}
            disabled={r().disabled}
            testid="qc-restore"
          />
        )}
      </Show>
    </div>
  );
};

/** What was read, and what gap filling already bridged, in one line above the plots. */
const Facts: Component<{ q: PositionQcResult }> = (p) => {
  const r = () => p.q.report;
  const fact = (id: string, value: number, text: string) => (
    <span data-testid={`qc-fact-${id}`} data-value={value}>
      {text}
    </span>
  );
  return (
    <p class="qc-facts">
      {r().n_samples} samples · {r().duration_s.toFixed(1)} s · {r().fps_hz.toFixed(1)} Hz camera ·{' '}
      {fact('lost', r().n_lost, `${r().n_lost} lost`)} ·{' '}
      {fact('bridged-runs', r().n_bridged_runs, `${r().n_bridged_runs} short runs bridged`)} ·{' '}
      {fact('gaps', r().n_gaps, `${r().n_gaps} lost runs left`)} ·{' '}
      {fact('jumps', r().n_jumps, `${r().n_jumps} fast steps`)} ·{' '}
      {fact('dropped', r().n_dropped, `${r().n_dropped} dropped frames`)}
    </p>
  );
};
