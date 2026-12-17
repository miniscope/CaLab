import type { Component } from 'solid-js';
import { For, Show, createMemo, createSignal } from 'solid-js';
import { StatusNote } from '@calab/ui';
import { prepared, sessionActivity } from '../../lib/project-store.ts';
import { behaviorRows, blockedReason, flaggedBouts } from '../../lib/behavior-checks.ts';
import type { FrameAgreement, LabelEntry } from '../../workers/cabana-types.ts';
import { Note } from '../Note.tsx';
import { PlotCard, QcFrame } from './QcFrame.tsx';
import { BoutFixes, createBoutDrafts } from './BoutFixes.tsx';

const W = 600;
const ROW = 18;
const PAD = 30;
const MIN_PAD_S = 10;
const PAGE = 8;

/**
 * Behavior checks: each annotation file's epochs, frame-label columns that disagree, labels in two
 * files (both block the label) and time markers outside the recording. Nothing is changed here.
 */
export const BehaviorChecks: Component<{ onClose: () => void }> = (p) => {
  const qc = () => prepared()?.behaviorQc ?? null;
  const rows = createMemo(() => (qc() ? behaviorRows(qc()!) : []));
  const [check, setCheck] = createSignal(rows()[0]?.id ?? '');
  const [at, setAt] = createSignal(0);
  const fixes = createBoutDrafts();
  const select = (id: string) => {
    setCheck(id);
    setAt(0);
  };
  /** The annotation file and its check when an epoch row is selected. */
  const fileCheck = () => {
    const [f, c] = check().split(':');
    const i = Number(f);
    return Number.isInteger(i) && c ? { file: i, check: c } : null;
  };
  const bouts = createMemo(() => {
    const fc = fileCheck();
    const set = fc && prepared()?.annotatedEpochs[fc.file];
    const q = fc && qc()?.epochs[fc.file]?.qc;
    return set && q && !('error' in q) ? flaggedBouts(set, q, fc.check) : [];
  });
  const blocked = () => {
    const l = qc()?.labels;
    return l && !('error' in l) ? l.filter((e) => e.blocked) : [];
  };
  return (
    <QcFrame
      title="Behavior checks"
      group="behavior"
      testid="qc-behavior"
      help="Checks of the annotations as read: epochs with an error, bouts very close together or very short, labels in two files, frame-label columns that disagree, and time markers outside the recording. The files are never changed here."
      rows={rows()}
      selected={check()}
      onSelect={select}
      status={
        <Show when={blocked().length} fallback="Bout fixes apply to every file">
          {blocked().length} blocked: analyses cannot use a blocked label until its files agree.
        </Show>
      }
      drafts={fixes.changed()}
      onApply={fixes.changed() ? fixes.apply : undefined}
      onClose={() => p.onClose()}
      aside={
        <>
          <Show
            when={fileCheck()}
            fallback={
              <div class="qc-item">
                <p class="qc-item__note">
                  A blocked label stays out of every analysis. Rename it in one file, or make the
                  frame-label columns agree, and import the behavior again.
                </p>
              </div>
            }
          >
            <BoutStepper bouts={bouts()} at={at()} onStep={setAt} />
          </Show>
          <BoutFixes drafts={fixes} />
        </>
      }
    >
      <Show
        when={qc()}
        fallback={
          <Show
            when={prepared()?.behaviorQcError}
            fallback={
              <Note>Behavior checks need the session's behavior and neural time stamps.</Note>
            }
          >
            {(m) => <StatusNote tone="critical">{m()}</StatusNote>}
          </Show>
        }
      >
        <div class="qc-plots">
          <Show when={fileCheck()}>
            {(fc) => <EpochsPlot file={fc().file} selected={bouts()[at()] ?? null} />}
          </Show>
          <Show when={check() === 'agree'}>
            <Conflicts rows={(qc()!.agreements as FrameAgreement[]) ?? []} />
          </Show>
          <Show when={check() === 'names'}>
            <Blocked rows={blocked()} />
          </Show>
          <Show when={check().startsWith('markers:')}>
            <Note>
              Markers outside the recording are kept but drawn nowhere. Check the marker file's
              clock in Experimental setup.
            </Note>
          </Show>
        </div>
      </Show>
    </QcFrame>
  );
};

/** Previous / next through the flagged bouts of the selected check. */
const BoutStepper: Component<{
  bouts: ReturnType<typeof flaggedBouts>;
  at: number;
  onStep: (i: number) => void;
}> = (p) => {
  const t0 = () => sessionActivity()?.frameTimes[0] ?? 0;
  return (
    <div class="qc-item" data-testid="qc-item">
      <Show
        when={p.bouts[p.at]}
        fallback={<p class="qc-item__note">Nothing flagged by this check.</p>}
      >
        {(b) => (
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
                Bout {p.at + 1} of {p.bouts.length}
              </span>
              <button
                type="button"
                class="btn-secondary btn-small"
                aria-label="Next"
                data-testid="qc-next"
                disabled={p.at >= p.bouts.length - 1}
                onClick={() => p.onStep(p.at + 1)}
              >
                ›
              </button>
            </div>
            <p class="qc-item__where">
              "{b().label}", row {b().index + 1}: {(b().start_s - t0()).toFixed(2)} –{' '}
              {(b().stop_s - t0()).toFixed(2)} s
            </p>
            <p class="qc-item__note">{b().why}</p>
          </>
        )}
      </Show>
    </div>
  );
};

/** One row per label of an annotation file, zoomed to the selected bout ± 10 s. */
const EpochsPlot: Component<{
  file: number;
  selected: ReturnType<typeof flaggedBouts>[number] | null;
}> = (p) => {
  const set = () => prepared()!.annotatedEpochs[p.file];
  const t = () => sessionActivity()?.frameTimes ?? [0, 1];
  const labels = () => [...new Set(set().bouts.map((b) => b.label))];
  const win = () => {
    const s = p.selected;
    if (!s) return { t0: t()[0], t1: t()[t().length - 1] };
    const pad = Math.max(MIN_PAD_S, Math.abs(s.stop_s - s.start_s));
    return { t0: Math.min(s.start_s, s.stop_s) - pad, t1: Math.max(s.start_s, s.stop_s) + pad };
  };
  const x = (v: number) => PAD + ((v - win().t0) / (win().t1 - win().t0)) * (W - 2 * PAD);
  const h = () => labels().length * ROW + 2 * PAD;
  return (
    <PlotCard
      title={`Epochs: ${set().name}`}
      testid="qc-epochs"
      help={
        <>
          <p>
            One row per label; each bar is a bout from its start to its stop, on the neural clock (s
            from the first neural frame). Outlined: the bout selected on the right; the view is
            zoomed to it ± 10 s. With nothing flagged, the whole session is shown.
          </p>
          <p>A reversed bout (stop before start) is drawn from its stop to its start.</p>
        </>
      }
    >
      <svg viewBox={`0 0 ${W} ${h()}`} class="qc-svg" role="img" aria-label="Epochs">
        <For each={labels()}>
          {(l, r) => (
            <>
              <text x="4" y={PAD + r() * ROW + ROW * 0.7} class="qc-svg__label">
                {l}
              </text>
              <For each={set().bouts.filter((b) => b.label === l)}>
                {(b) => {
                  const a = () => Math.max(PAD, x(Math.min(b.start_s, b.stop_s)));
                  const z = () => Math.min(W - PAD, x(Math.max(b.start_s, b.stop_s)));
                  return (
                    <Show when={z() > PAD && a() < W - PAD}>
                      <rect
                        x={a()}
                        y={PAD + r() * ROW + 3}
                        width={Math.max(1, z() - a())}
                        height={ROW - 6}
                        class="qc-svg__bout"
                        classList={{
                          'qc-svg__bout--on':
                            p.selected?.start_s === b.start_s && p.selected?.label === l,
                        }}
                      />
                    </Show>
                  );
                }}
              </For>
            </>
          )}
        </For>
        <text x={PAD} y={h() - 8} class="qc-svg__label">
          {(win().t0 - t()[0]).toFixed(1)} s
        </text>
        <text x={W - PAD} y={h() - 8} class="qc-svg__label" text-anchor="end">
          {(win().t1 - t()[0]).toFixed(1)} s
        </text>
      </svg>
    </PlotCard>
  );
};

/** Frame-label disagreements, a page at a time. */
const Conflicts: Component<{ rows: FrameAgreement[] }> = (p) => {
  const [page, setPage] = createSignal(0);
  const bad = () => p.rows.filter((a) => a.conflicts > 0);
  const pages = () => Math.max(1, Math.ceil(bad().length / PAGE));
  return (
    <Show
      when={bad().length}
      fallback={<Note>The binary and category columns agree on every frame.</Note>}
    >
      <table class="qc-table" data-testid="qc-conflicts">
        <thead>
          <tr>
            <th>Label</th>
            <th>Frames that disagree</th>
            <th>First camera frames</th>
            <th>In one column only</th>
          </tr>
        </thead>
        <tbody>
          <For each={bad().slice(page() * PAGE, (page() + 1) * PAGE)}>
            {(a) => (
              <tr data-result="fail">
                <td>{a.label}</td>
                <td>{a.conflicts}</td>
                <td>{a.first_frames.join(', ')}</td>
                <td>{a.one_source_only}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <Show when={pages() > 1}>
        <div class="qc-item__step">
          <button
            type="button"
            class="btn-secondary btn-small"
            aria-label="Previous page"
            disabled={page() === 0}
            onClick={() => setPage(page() - 1)}
          >
            ‹
          </button>
          <span class="qc-item__count">
            Page {page() + 1} of {pages()}
          </span>
          <button
            type="button"
            class="btn-secondary btn-small"
            aria-label="Next page"
            disabled={page() >= pages() - 1}
            onClick={() => setPage(page() + 1)}
          >
            ›
          </button>
        </div>
      </Show>
    </Show>
  );
};

/** The blocked labels, each with why. */
const Blocked: Component<{ rows: LabelEntry[] }> = (p) => (
  <Show when={p.rows.length} fallback={<Note>Every label is in one file only.</Note>}>
    <ul class="qc-blocked" data-testid="qc-blocked">
      <For each={p.rows}>{(e) => <li>{blockedReason(e)}</li>}</For>
    </ul>
  </Show>
);
