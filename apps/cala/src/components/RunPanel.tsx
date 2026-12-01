import { createEffect, createSignal, on, Show, type JSX } from 'solid-js';
import { formatClock, formatElapsed } from '@calab/ui/chart';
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
  /** Stop a look-back run's settling: the footprints refined so far become the final library. */
  onStopSettling?: () => void;
}

/**
 * The Run tab (docs/stages.md): the step list (the running step as a panel with its meter rows,
 * every other step as one line), the time strip (convergence, speed and work on one time axis),
 * and Extract. Extract follows Discover only if "Extract after Discover" is on (the default).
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

  // ---- the inspected time (pinned on a plot) ----
  const h = () => props.ui.run;
  const win = () => props.ui.window;
  const inspectedText = () => {
    const t = win().inspected();
    if (t === null) return null;
    const clock = h().clockAt(t);
    const span = props.ui.span();
    return `${formatElapsed(t, span.t1 - span.t0)}${clock !== null ? ` · ${formatClock(clock)}` : ''} · frame ${Math.round(t * h().fps()).toLocaleString()}`;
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
  const extractFacts = (): string[] => {
    const r = p().result();
    return r ? [`${n0(r.cells)} cells × ${n0(r.frames)} frames`] : [];
  };
  const discoverFacts = (): string[] => [`${n0(c().library()?.ids.length ?? 0)} cells`];
  /** The Final settle's note (where it read, a stop, an error), on its panel and its line. */
  const lookbackNote = () => {
    const f = lookback();
    if (!f || !(s().lookbackRun() || props.factorRun === true)) return '';
    return settleNote(f);
  };

  const shown = () => props.visible !== false;

  return (
    <SidePanel id="run" title="Run" class="cala-run">
      {/* ---- Progress: the steps, then the run over the recording ---- */}
      <section class="cala-run__section" aria-labelledby="run-progress" data-testid="run-progress">
        <h3 id="run-progress" class="cala-run__heading">
          Progress
        </h3>
        <div class="cala-run__status">
          <span class="cala-status" data-testid="pipeline-status">
            {statusText()}
          </span>
          <Show when={inspectedText()}>
            {(text) => (
              <button
                type="button"
                class="cala-inspected"
                data-testid="inspected-time"
                title="The inspected time (click a plot to pin one; Esc or this button returns to now)"
                onClick={() => win().clearInspected()}
              >
                ◉ {text()} ✕
              </button>
            )}
          </Show>
        </div>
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
                <div class="cala-run__footer">
                  <span class="cala-step__note cala-wrap" data-testid="lookback-readout">
                    {lookbackNote()}
                  </span>
                  <Show when={props.onStopSettling}>
                    <button
                      type="button"
                      class="btn-secondary btn-small"
                      data-testid="lookback-stop-settling"
                      title="Stop the Final settle now: the footprints refined so far become the final library."
                      onClick={() => props.onStopSettling?.()}
                    >
                      Stop Final settle
                    </button>
                  </Show>
                </div>
              </SettleBody>
            }
          />
          <Show when={extracts()}>
            <StepBlock
              step={step('extract')}
              facts={extractFacts()}
              seconds={seconds('extract')}
              body={<ExtractBody pipeline={s()} pass2={p()} cells={c()} />}
            />
          </Show>
        </div>
      </section>
      <TimeStrip pipeline={s()} cells={c()} ui={props.ui} live={props.live} visible={shown()} />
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

      {/* ---- Results: Extract (the export is on the run rail) ---- */}
      <section class="cala-run__section" aria-labelledby="run-results" data-testid="run-results">
        <h3 id="run-results" class="cala-run__heading">
          Results
        </h3>
        <Show when={props.live}>
          <p class="cala-muted cala-run__line" data-testid="live-stage-note">
            {props.factorRun ? FACTORS_LIVE_NOTE : LIVE_NOTE}
          </p>
        </Show>
        <Show when={!props.live && !auto()}>
          <p class="cala-muted cala-run__line" data-testid="discover-only-hint">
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
            <p class="cala-muted cala-run__line" data-testid="next-step-hint">
              {NEXT_STEP_HINT}
            </p>
          </Show>
        </Show>
        <div class="cala-run__footer">
          <Show
            when={p().status() !== 'running' && extracts() && auto()}
            fallback={
              <Show when={extracts() && p().status() === 'running'}>
                <button type="button" class="btn-secondary btn-small" onClick={() => p().cancel()}>
                  Cancel Extract
                </button>
              </Show>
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
          <span
            class="cala-status cala-run__pass2"
            data-testid="pass2-status"
            data-state={p().status()}
          >
            {pass2Text()}
          </span>
        </div>
      </section>
    </SidePanel>
  );
}
