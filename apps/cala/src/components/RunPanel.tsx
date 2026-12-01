import { createEffect, createSignal, on, Show, type JSX } from 'solid-js';
import type { CellStore } from '../lib/cell-store.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { clearResultExported } from '../lib/export-state.ts';
import { settleNote } from '../lib/lookback-text.ts';
import type { Pass2Result, Pass2Store } from '../lib/pass2-store.ts';
import {
  DISCOVER_ONLY_NOTE,
  LIVE_NOTE,
  discoverDoneText,
  EXTRACT_CANCELLED_TEXT,
  NEXT_STEP_HINT,
  showNextStepHint,
  type StageLog,
  type StageName,
} from '../lib/run-stages.ts';
import { StepClock } from '../lib/step-view.ts';
import { visitHoldText } from '../lib/visit-rate.ts';
import type { HistoryUi } from './HistoryPanel.tsx';
import { FACTORS_LIVE_NOTE } from '../lib/factor-run.ts';
import { SidePanel } from './SidePanel.tsx';
import { TimeStrip } from './TimeStrip.tsx';
import {
  createLookbackFacts,
  createSteps,
  DiscoverBody,
  ExtractBody,
  SettleBody,
  StepBlock,
  stepOf,
} from './Steps.tsx';

const SETUP_LABEL = {
  calibrate: 'Calibrating (FOV mask, hot pixels)',
  'motion-warmup': 'Building the motion template',
} as const;

const n0 = (v: number): string => Math.round(v).toLocaleString('en-US');

export interface RunPanelProps {
  pipeline: PipelineStore;
  /** The Extract stage (its store keeps the older name). */
  pass2: Pass2Store;
  /** The runs of the stages since Discover started. */
  stages: StageLog;
  /** Why each stage cannot start now (null: it can). */
  availability: Record<StageName, string | null>;
  cells: CellStore;
  /** A live source: Discover only (no file to replay); the stop button ends the stream. */
  live?: boolean;
  /** A live run's traces once it has ended (`createLiveResult`; null for a recording). */
  liveResult?: () => Pass2Result | null;
  /** Frame rate, Hz (0 when unknown). */
  fps: number;
  /** The run's history views (shared time window and cursor). */
  ui: HistoryUi;
  /** A live stream with `?factors`: its settle and Extract read the stream's own factors. */
  factorRun?: boolean;
  /** False while its tab is hidden: the plots stop drawing (the panel stays mounted for its state). Default true. */
  visible?: boolean;
  /**
   * Stop a look-back run's settling. The Run tab draws no stop button (the rail's
   * `strip-settle-stop` is the one); the prop is accepted so `App.tsx`'s call needs no change.
   */
  onStopSettling?: () => void;
}

/**
 * The Run tab (docs/stages.md): the error and warning cards, then the step list (the running
 * step as a panel with its meter rows, every other step as one line; Extract's line carries its
 * status, its button and the hints), then the time strip (convergence, speed and work on one
 * time axis). Extract follows Discover only if "Extract after Discover" is on (the default).
 * The run's buttons and the export are on the run rail; what the run was asked to do is in the
 * Settings tab; the Speed control and the workers are in the Compute tab.
 */
export function RunPanel(props: RunPanelProps): JSX.Element {
  const s = () => props.pipeline;
  const c = () => props.cells;
  const p = () => props.pass2;
  // ---- Discover ----
  const statusText = () => {
    const st = s().status();
    if (st === 'idle') return 'Ready';
    if (st === 'starting') return 'Starting';
    if (st === 'error') return 'Stopped by an error';
    if (st === 'done') return props.live ? 'Done' : discoverDoneText(p().status());
    const setup = s().setup();
    const prefix = st === 'paused' ? 'Paused: ' : '';
    if (s().processed() === 0 && setup) {
      return `${prefix}${SETUP_LABEL[setup.phase]} ${setup.done} / ${setup.total}`;
    }
    return st === 'paused' ? 'Paused' : 'Running';
  };
  const pass1Busy = () => s().status() === 'running' || s().status() === 'paused';

  // ---- Extract ----
  /** Extract runs in this run: a recording, or a stream whose factors it solves on. */
  const extracts = () => !props.live || props.factorRun === true;
  /** Extract follows Discover in this run (`stages.extract`; off: a Discover-only run). */
  const auto = () => s().extractRun();
  const liveResult = () => props.liveResult?.() ?? null;

  // A new Discover run invalidates Extract's result.
  createEffect(
    on(
      () => s().status(),
      (st) => {
        if (st === 'starting') {
          p().clear();
          clearResultExported();
        }
      },
    ),
  );
  // Extract follows Discover once the final library is out.
  createEffect(() => {
    if (
      auto() &&
      extracts() &&
      s().status() === 'done' &&
      p().status() === 'idle' &&
      props.stages.runs().every((x) => x.stage === 'discover') &&
      p().blockedReason() === null
    )
      void p().run();
  });

  const pass2Text = () => {
    switch (p().status()) {
      case 'running':
        return (
          p().waiting() ??
          (p().fileReason()
            ? `Extract: re-reading the file (${p().fileReason()})`
            : 'Extract: solving the traces of every frame with the final footprints')
        );
      case 'done': {
        const res = p().result();
        const many = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
        const windows = res?.extractor
          ? `: ${many(res.extractor.projected, 'window')} projected, ${res.extractor.rebuilt} rebuilt, ${many(res.extractor.workers, 'worker')}`
          : '';
        const from =
          res?.source === 'factors'
            ? props.live
              ? ` (on the stream's factors${windows})`
              : ` (on the factors${windows})`
            : res?.source === 'file'
              ? ` (re-read the file: ${res.sourceReason})`
              : '';
        return res
          ? `Extract done${from}: ${res.cells} cells x ${res.frames.toLocaleString()} frames in ${res.seconds.toFixed(1)} s (${(res.frames / res.seconds).toFixed(0)} frames/s)`
          : 'Extract done';
      }
      case 'error':
        return `Extract stopped: ${p().error() ?? 'error'}`;
      case 'cancelled':
        return EXTRACT_CANCELLED_TEXT;
      default:
        if (extracts() && !auto() && !pass1Busy()) {
          const r = liveResult();
          return r
            ? `Discover only: ${r.cells} cells x ${r.frames.toLocaleString()} frames of Discover's traces to export`
            : 'Discover only: no Extract in this run';
        }
        if (!extracts()) {
          if (pass1Busy()) return 'Live: the traces are solved as the frames come in';
          const r = liveResult();
          return r
            ? `Live run ended: ${r.cells} cells x ${r.frames.toLocaleString()} frames of live traces to export`
            : 'Live run ended';
        }
        return pass1Busy()
          ? auto()
            ? 'Extract starts when Discover finishes'
            : 'Discover only: no Extract after it'
          : (props.availability.extract ?? 'Ready to Extract');
    }
  };

  /** The three main steps (Discover, Final settle, Extract), as the run rail shows them. */
  const steps3 = createSteps(() => ({
    pipeline: s(),
    cells: c(),
    pass2: p(),
    live: props.live,
  }));
  const step = (key: 'discover' | 'settle' | 'extract') => stepOf(steps3(), key);

  // Each step's wall time, noted on every change of a step's state.
  const clock = new StepClock();
  const [clockBeat, setClockBeat] = createSignal(0);
  createEffect(
    on(
      () =>
        steps3()
          .map((v) => v.state)
          .join('|'),
      () => {
        if (s().status() === 'starting') clock.reset();
        clock.note(steps3(), performance.now());
        setClockBeat((n) => n + 1);
      },
    ),
  );
  const seconds = (key: 'discover' | 'settle' | 'extract') => {
    clockBeat();
    return clock.seconds(key);
  };
  const lookback = createLookbackFacts(c, () =>
    steps3()
      .map((v) => v.state)
      .join('|'),
  );
  const settleFacts = (): string[] => {
    const st = lookback()?.settle;
    return st ? [`${n0(st.fed)} frames`] : [];
  };
  const discoverFacts = (): string[] => [`${n0(c().library()?.ids.length ?? 0)} cells`];
  /** The Final settle's note (where it read, a stop, an error), on its panel and its line. */
  const lookbackNote = () => {
    const f = lookback();
    if (!f || !(s().lookbackRun() || props.factorRun === true)) return '';
    return settleNote(f);
  };

  const shown = () => props.visible !== false;
  /** Discover runs held below the user's speed by the visit rate (its note is a warning). */
  const visitHeld = () =>
    s().visitMode() === 'on' && visitHoldText(s().visitHold(), s().paceTarget()) !== null;

  return (
    <SidePanel id="run" title="Run" class="cala-run">
      {/* ---- Problems first: the rail shows one line, the full card is here ---- */}
      <Show when={c().status()?.reservoirWarning}>
        {(w) => (
          <p class="cala-warning" role="status" data-testid="statusbar-warning">
            {w()}
          </p>
        )}
      </Show>
      <Show when={s().error()}>
        {(message) => (
          <div class="error-card" role="alert">
            <span>{message()}</span>
          </div>
        )}
      </Show>
      {/* A slow-worker error during a run is the run's error, shown in the card above. */}
      <Show when={s().error() ? null : c().error()}>
        {(message) => (
          <div class="error-card" role="alert">
            <span>Cell discovery failed: {message()}</span>
          </div>
        )}
      </Show>

      {/* ---- Progress: the steps, Extract's line with its status and button ---- */}
      <section class="cala-run__section" aria-labelledby="run-progress" data-testid="run-progress">
        <h3 id="run-progress" class="cala-run__heading">
          Progress
        </h3>
        {/* The rail's line says this; kept for assistive tech and the e2e tests. */}
        <span class="cala-visually-hidden" role="status" data-testid="pipeline-status">
          {statusText()}
        </span>
        <Show when={s().live()}>
          {(live) => (
            <p class="cala-readout cala-run__line" data-testid="live-readout">
              live: {live().received.toLocaleString()} received
              <Show when={live().dropped + live().missed > 0}>
                {' '}
                &middot; {live().dropped.toLocaleString()} dropped
                <Show when={live().missed > 0}>
                  {' '}
                  ({live().missed.toLocaleString()} missed at the source)
                </Show>
              </Show>{' '}
              &middot; lag {live().lagFrames} frames ({live().lagMs.toFixed(0)} ms)
            </p>
          )}
        </Show>
        <div class="cala-run__steps">
          <StepBlock
            step={step('discover')}
            facts={discoverFacts()}
            seconds={seconds('discover')}
            warn={visitHeld()}
            body={
              <DiscoverBody pipeline={s()} cells={c()} step={step('discover')} fps={props.fps} />
            }
          />
          <StepBlock
            step={step('settle')}
            facts={settleFacts()}
            seconds={seconds('settle')}
            line={
              <Show when={lookbackNote()}>
                <span class="cala-stepline__fact" data-testid="lookback-readout">
                  {lookbackNote()}
                </span>
              </Show>
            }
            body={
              <SettleBody pipeline={s()} cells={c()} step={step('settle')}>
                <Show when={lookbackNote()}>
                  <p class="cala-step__note cala-wrap" data-testid="lookback-readout">
                    {lookbackNote()}
                  </p>
                </Show>
              </SettleBody>
            }
          />
          {/* Extract: its line (or panel), then its status, then the hints. */}
          <div class="cala-run__extract" data-testid="run-results">
            <Show when={extracts()}>
              <StepBlock
                step={step('extract')}
                seconds={seconds('extract')}
                action={
                  // Shown once it can act (or after a run, disabled with its reason); while
                  // Extract waits, its status line says what for.
                  <Show
                    when={
                      p().status() !== 'running' &&
                      auto() &&
                      (p().blockedReason() === null || p().status() !== 'idle')
                    }
                  >
                    <button
                      type="button"
                      class="btn-secondary btn-small"
                      data-testid="pass2-run"
                      disabled={p().blockedReason() !== null}
                      title={
                        p().blockedReason() ??
                        'Extract: solve the traces of every frame with the final footprints, frozen.'
                      }
                      onClick={() => void p().run()}
                    >
                      {p().status() === 'done' ? 'Extract again' : 'Extract'}
                    </button>
                  </Show>
                }
                body={<ExtractBody pipeline={s()} pass2={p()} cells={c()} />}
              />
            </Show>
            <p
              class="cala-run__pass2 cala-run__sub"
              data-testid="pass2-status"
              data-state={p().status()}
            >
              {pass2Text()}
            </p>
            <Show when={props.live}>
              <p class="cala-muted cala-run__sub" data-testid="live-stage-note">
                {props.factorRun ? FACTORS_LIVE_NOTE : LIVE_NOTE}
              </p>
            </Show>
            <Show when={!props.live && !auto()}>
              <p class="cala-muted cala-run__sub" data-testid="discover-only-hint">
                {DISCOVER_ONLY_NOTE}
              </p>
            </Show>
            <Show when={!props.live && auto()}>
              <Show
                when={showNextStepHint({
                  live: props.live === true,
                  discover: s().status() === 'done' ? 'done' : 'running',
                  extract: p().status(),
                })}
              >
                <p class="cala-muted cala-run__sub" data-testid="next-step-hint">
                  {NEXT_STEP_HINT}
                </p>
              </Show>
            </Show>
          </div>
        </div>
      </section>
      <TimeStrip pipeline={s()} cells={c()} ui={props.ui} live={props.live} visible={shown()} />
    </SidePanel>
  );
}
