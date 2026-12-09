/**
 * The run's three main steps (Discover, Final settle, Extract): the run rail's stage track and
 * the Run tab's step list share one view (`lib/step-view.ts`), so they always agree. In the
 * list the running step is a panel with its meter rows; every other step is one line.
 */
import { Icon, MeterRow, Sparkline } from '@calab/ui';
import { formatElapsed } from '@calab/ui/chart';
import { fmtVisitRate, visitHoldText, visitRateText } from '../lib/visit-rate.ts';
import { createEffect, createMemo, createSignal, For, on, Show, type JSX } from 'solid-js';
import type { CellStore } from '../lib/cell-store.ts';
import type { Pass2Store } from '../lib/pass2-store.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { SETTLE } from '../lib/settle.ts';
import {
  lookbackFacts,
  movingMeasured,
  notSettled,
  settleNote,
  type LookbackFacts,
} from '../lib/lookback-text.ts';
import { RAIL_SPEED_RANGE, RAIL_VISIT_RANGE, VISIT_BAND } from '../lib/rail-view.ts';
import { createSampled } from '../lib/sampled.ts';
import {
  STATE_WORD,
  stepPercent,
  stepViews,
  type StepKey,
  type StepView,
} from '../lib/step-view.ts';
import {
  linePath,
  plannedSettleFrames,
  settledSummary,
  settlednessFromHints,
  speedPos,
} from '../lib/work-display.ts';

/** The step rows refresh at most this often, ms (2 Hz). */
const SAMPLE_MS = 500;

/** The Final settle's visits-per-frame row (the frame engine): declared range. */
const SETTLE_VISIT_RANGE = { min: 0, max: 1 } as const;

const n0 = (v: number): string => Math.round(v).toLocaleString('en-US');

export interface StepSources {
  pipeline: PipelineStore;
  cells: CellStore;
  pass2: Pass2Store;
  live?: boolean;
}

/** The three steps now, from the stores. */
export function createSteps(src: () => StepSources): () => StepView[] {
  return () => {
    const o = src();
    const s = o.pipeline;
    const p = o.pass2;
    const lb = o.cells.status()?.lookback;
    const total = s.plan()?.frameCount ?? 0;
    const settleTotal =
      lb?.settle?.total ??
      (Number.isFinite(total)
        ? plannedSettleFrames(total, s.runParams()?.engine.settle.final_max_frames ?? 0)
        : 0);
    return stepViews({
      live: o.live === true,
      discover: s.status(),
      processed: s.processed(),
      total,
      discoverFps: s.fps(),
      lookback: s.lookbackBlocked() === null,
      lookbackRun: s.lookbackRun(),
      settling: lb?.settling === true,
      settleFed: lb?.settle?.fed ?? 0,
      settleTotal,
      settleFps: s.work()?.lookback.kinds.end.framesPerS ?? 0,
      finalLibrary: o.cells.status()?.final ?? false,
      extract: p.status(),
      extractDone: p.processed(),
      extractTotal: p.total(),
      extractFps: p.fps(),
      autoExtract: s.extractRun(),
      factorRun: s.factorRun(),
      // The visit hold, only while it binds (below the user's target, or any hold at Max).
      visitHold: visitHoldText(s.visitHold(), s.paceTarget()) !== null ? s.visitHold() : null,
    });
  };
}

/** A frames/s trace over a step's progress (x 0..1), on the fixed 10 to 500 fps log scale. */
function RateChart(props: { samples: { x: number; fps: number }[]; testid: string }): JSX.Element {
  const W = 300;
  const H = 36;
  const d = () =>
    linePath(
      props.samples.map((q) => q.x * W),
      props.samples.map((q) => H - 2 - (H - 4) * speedPos(q.fps)),
    );
  return (
    <svg
      class="cala-step__chart"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="Frames per second over the step (fixed 10 to 500, log)"
      data-testid={props.testid}
    >
      <line
        class="cala-step__grid"
        x1="0"
        x2={W}
        y1={H - 2 - (H - 4) * speedPos(100)}
        y2={H - 2 - (H - 4) * speedPos(100)}
      />
      <path class="cala-step__line" d={d()} vector-effect="non-scaling-stroke" />
    </svg>
  );
}

/** A row with a figure and no meter (a count with no declared end), aligned with the meter rows. */
function FactRow(props: {
  label: string;
  value: number | null;
  unit?: string;
  title?: string;
  children?: JSX.Element;
}): JSX.Element {
  return (
    <div class="meter-row cala-fact-row" title={props.title}>
      <span class="meter-row__label">{props.label}</span>
      {props.children ?? <span aria-hidden="true" />}
      <span class="meter-row__value num">
        <Show when={props.value !== null} fallback={<span class="meter-row__dash">–</span>}>
          {n0(props.value!)}
          <Show when={props.unit}>
            <span class="unit"> {props.unit}</span>
          </Show>
        </Show>
      </span>
    </div>
  );
}

/**
 * The running step's panel: header (name, state, %), a bar, its note, then its body. The rail's
 * line gives the frames per second and the time left.
 */
export function StepPanel(props: {
  step: StepView;
  /** The note is a warning (a held speed): amber, with the warning icon. */
  warn?: boolean;
  children?: JSX.Element;
}): JSX.Element {
  const v = () => props.step;
  const measured = () => v().fraction != null && (v().state === 'running' || v().state === 'done');
  return (
    <section
      class={`cala-step cala-step--${v().state} cala-stage--${v().key}`}
      data-testid={`step-panel-${v().key}`}
      data-state={v().state}
      aria-label={v().label}
    >
      <div class="cala-step__head">
        <strong class="cala-step__name">{v().label}</strong>
        <span class="cala-step__state">{STATE_WORD[v().state]}</span>
        <span class="cala-step__nums cala-num">{stepPercent(v())}</span>
      </div>
      <div
        class="cala-step__bar"
        // Only a started step with a known end is a progress bar (a live stream has none).
        role={measured() ? 'progressbar' : undefined}
        aria-label={v().label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={measured() ? Math.round(100 * (v().fraction ?? 0)) : undefined}
      >
        <i style={{ width: `${100 * (v().state === 'off' ? 0 : (v().fraction ?? 0))}%` }} />
      </div>
      <Show when={v().note}>
        <p class="cala-step__note" classList={{ 'cala-step__note--warn': props.warn === true }}>
          <Show when={props.warn}>
            <Icon name="warning" size={12} />{' '}
          </Show>
          {v().note}
        </p>
      </Show>
      {props.children}
    </section>
  );
}

/**
 * A step that is not running, in one line: done is the stage hue with ✓ and its result
 * ("✓ Discover · 383 cells · 0:48"), stopped has ✕, waiting and off are a swatch and a word.
 */
export function StepLine(props: {
  step: StepView;
  /** What the step produced (shown when done), after the name, joined by " · ". */
  facts?: string[];
  /** Wall seconds the step took (done only; null: not timed). */
  seconds?: number | null;
  /** A control at the line's end (Extract's button). */
  action?: JSX.Element;
  children?: JSX.Element;
}): JSX.Element {
  const v = () => props.step;
  const facts = (): string[] => {
    const st = v().state;
    if (st === 'done') {
      const out = [...(props.facts ?? [])];
      if (props.seconds != null) out.push(formatElapsed(props.seconds));
      return out;
    }
    if (st === 'off' || st === 'error') return [STATE_WORD[st], ...(v().note ? [v().note] : [])];
    return [STATE_WORD[st]];
  };
  return (
    <div
      class={`cala-stepline cala-stepline--${v().state} cala-stage--${v().key}`}
      data-testid={`step-panel-${v().key}`}
      data-state={v().state}
      role="group"
      aria-label={v().label}
    >
      <span class="cala-stepline__mark" aria-hidden="true">
        <Show
          when={v().state === 'done'}
          fallback={
            <Show when={v().state === 'error'} fallback={<i class="cala-stepline__swatch" />}>
              <Icon name="cross" size={12} />
            </Show>
          }
        >
          <Icon name="check" size={12} />
        </Show>
      </span>
      <strong class="cala-stepline__name">{v().label}</strong>
      <span class="cala-stepline__facts cala-num">
        <For each={facts()}>{(f) => <span class="cala-stepline__fact">{f}</span>}</For>
        {props.children}
      </span>
      <Show when={props.action}>
        <span class="cala-stepline__action">{props.action}</span>
      </Show>
    </div>
  );
}

/** A step in the list: its panel while it runs (or is paused), else its one line. */
export function StepBlock(props: {
  step: StepView;
  /** The panel's body while the step runs. */
  body: JSX.Element;
  facts?: string[];
  seconds?: number | null;
  /** Extra content on the one line (a note). */
  line?: JSX.Element;
  /** A control at the end of the one line. */
  action?: JSX.Element;
  /** The panel's note is a warning (`StepPanel.warn`). */
  warn?: boolean;
}): JSX.Element {
  const open = () => props.step.state === 'running' || props.step.state === 'paused';
  return (
    <Show
      when={open()}
      fallback={
        <StepLine
          step={props.step}
          facts={props.facts}
          seconds={props.seconds}
          action={props.action}
        >
          {props.line}
        </StepLine>
      }
    >
      <StepPanel step={props.step} warn={props.warn}>
        {props.body}
      </StepPanel>
    </Show>
  );
}

/** The look-back figures of the run now, sampled at 2 Hz (null: no look-back status). */
export function createLookbackFacts(
  cells: () => CellStore,
  key: () => string,
): () => LookbackFacts | null {
  return createSampled(
    () => {
      const st = cells().status();
      return st?.lookback ? lookbackFacts(st.lookback, st.final ?? false) : null;
    },
    key,
    SAMPLE_MS,
  );
}

/** The lag row's declared range, seconds of recording (History's slow-loop lag starts on the same range). */
export const LAG_RANGE_S = 60;

/**
 * Discover's rows: the visit rate (with the visit rate on), then on a look-back run the cells
 * waiting for data and the frames re-read, then the lag behind reading.
 */
export function DiscoverBody(props: {
  pipeline: PipelineStore;
  cells: CellStore;
  step: StepView;
  /** The recording's frame rate, Hz (0: unknown, the run's params' rate is used). */
  fps?: number;
  children?: JSX.Element;
}): JSX.Element {
  // One reading for the look-back figures, the cell count and the lag, so the rows always agree.
  const snap = createSampled(
    () => {
      const st = props.cells.status();
      const lag = props.cells.metrics().lag.at(-1);
      const s = props.pipeline;
      const visitOn = s.visitMode() === 'on';
      const target = visitOn ? s.visitTarget() : null;
      return {
        rereadFps: s.work()?.lookback.kinds.need.framesPerS ?? Number.NaN,
        visits: visitOn
          ? {
              achieved: s.visitAchieved(),
              target,
              hold: visitHoldText(s.visitHold(), s.paceTarget(), target ?? undefined),
              text: visitRateText(s.visitMode(), s.visitSchedule(), target, s.visitYield()),
            }
          : null,
        facts: st?.lookback ? lookbackFacts(st.lookback, st.final ?? false) : null,
        cells: props.cells.library()?.ids.length ?? 0,
        lag: lag === null || lag === undefined ? null : lag,
      };
    },
    () => props.step.state,
    SAMPLE_MS,
  );
  const rereadHistory = createMemo<number[]>((last) => {
    const sample = snap();
    if (!props.pipeline.lookbackRun() || props.pipeline.runLookbackRate() === 0) return [];
    if (props.step.state === 'paused') return last;
    return [...last.slice(-39), sample.rereadFps];
  }, []);
  const cellCount = () => snap().cells;
  /** The run's frame rate, Hz; unset before the run's params are resolved. */
  const fps = (): number | undefined =>
    props.fps && props.fps > 0 ? props.fps : props.pipeline.runParams()?.engine.fps;
  const shown = () => (props.pipeline.lookbackRun() ? snap().facts : null);
  return (
    <div
      class="cala-step__body cala-step__rows cala-step__rows--discover"
      data-testid="discover-rows"
    >
      <Show when={snap().visits}>
        {(v) => (
          <div title={[v().text, v().hold].filter(Boolean).join('. ')}>
            <MeterRow
              label="Visit rate"
              value={v().achieved}
              min={RAIL_VISIT_RANGE.min}
              max={RAIL_VISIT_RANGE.max}
              target={v().target ?? undefined}
              band={
                v().target !== null
                  ? [v().target! * VISIT_BAND[0], v().target! * VISIT_BAND[1]]
                  : undefined
              }
              tone={v().hold ? 'warning' : 'discover'}
              size="sm"
              display={v().achieved !== null ? v().achieved!.toFixed(2) : undefined}
              unit="/frame"
              format={(x) =>
                `${fmtVisitRate(x)} visits per frame` +
                (v().target !== null
                  ? `, target ${fmtVisitRate(v().target!)} (tick), allowed ${fmtVisitRate(v().target! * VISIT_BAND[0])} to ${fmtVisitRate(v().target! * VISIT_BAND[1])} (shaded)`
                  : '') +
                `; fixed range ${RAIL_VISIT_RANGE.min} to ${RAIL_VISIT_RANGE.max}`
              }
              testid="discover-visit-rate"
            />
          </div>
        )}
      </Show>
      <Show when={shown()}>
        {(f) => (
          <>
            <Show when={props.pipeline.runLookbackRate() > 0}>
              <MeterRow
                label="Cells waiting for data"
                value={f().inNeed}
                min={0}
                max={Math.max(1, cellCount(), f().inNeed)}
                display={`${n0(f().inNeed)} / ${n0(Math.max(cellCount(), f().inNeed))}`}
                tone="discover"
                size="sm"
                format={(v) => `${n0(v)} of ${n0(cellCount())} cells waiting for look-back data`}
              />
              <FactRow
                label="Look-back re-read"
                value={f().reread}
                unit="frames"
                title={`${n0(f().reread)} past frames re-read for ${n0(f().births)} new cells`}
              >
                <Sparkline
                  class="cala-reread-trace"
                  testid="discover-reread-trace"
                  label={`Look-back frames per second, range 0 to ${RAIL_SPEED_RANGE.max}`}
                  values={rereadHistory()}
                  range={[0, RAIL_SPEED_RANGE.max]}
                  width={110}
                  height={18}
                  color="var(--stage-discover)"
                  format={(v) => `${n0(v)} fps`}
                />
              </FactRow>
            </Show>
            <Show when={settleNote(f())}>{(note) => <p class="cala-step__note">{note()}</p>}</Show>
          </>
        )}
      </Show>
      <Show when={(props.step.state === 'running' || props.step.state === 'paused') && fps()} keyed>
        {(rate) => (
          <MeterRow
            label="Lag behind reading"
            value={snap().lag}
            min={0}
            max={LAG_RANGE_S * rate}
            tone="neutral"
            size="sm"
            display={snap().lag !== null ? n0(snap().lag!) : undefined}
            unit="frames"
            format={(v) =>
              `the cell model is ${n0(v)} frames (${(v / rate).toFixed(1)} s) behind the frames read; fixed range 0 to ${LAG_RANGE_S} s`
            }
            testid="discover-lag"
          />
        )}
      </Show>
      {props.children}
    </div>
  );
}

/** The Final settle's body: its rows (its rate over the pass is on the time strip). */
export function SettleBody(props: {
  pipeline: PipelineStore;
  cells: CellStore;
  step: StepView;
  children?: JSX.Element;
}): JSX.Element {
  const facts = createLookbackFacts(
    () => props.cells,
    () => props.step.state,
  );
  const settled = createSampled(
    () =>
      settledSummary(
        settlednessFromHints(
          Array.from(props.cells.library()?.ids ?? []),
          props.cells.stillMoving(),
          SETTLE.movingK,
        ),
      ),
    () => props.step.state,
    SAMPLE_MS,
  );
  const s = () => facts()?.settle ?? null;
  const moving = () => s()?.moving ?? null;
  return (
    <div class="cala-step__body cala-step__rows" data-testid="settle-facts">
      <MeterRow
        label="Cells still moving"
        value={movingMeasured(moving()) ? moving()!.above : null}
        min={0}
        max={Math.max(1, moving()?.cells ?? 1)}
        target={movingMeasured(moving()) ? SETTLE.movingShare * moving()!.cells : undefined}
        display={
          movingMeasured(moving())
            ? `${n0(moving()!.above)} / ${n0(moving()!.cells)}${notSettled(moving()!) ? '' : ' ✓'}`
            : undefined
        }
        tone="settle"
        size="sm"
        format={(v) =>
          `${n0(v)} of ${n0(moving()?.cells ?? 0)} cells still moving more than ${SETTLE.movingK}x their noise; settled below the tick`
        }
      />
      <MeterRow
        label="Footprints settled"
        value={settled()?.settled ?? null}
        min={0}
        max={Math.max(1, settled()?.total ?? 1)}
        display={settled() ? `${n0(settled()!.settled)} / ${n0(settled()!.total)}` : undefined}
        tone="settle"
        size="sm"
        format={(v) => `${n0(v)} of ${n0(settled()?.total ?? 0)} footprints settled`}
      />
      <Show
        when={s()?.refinesPerWindow}
        fallback={
          <MeterRow
            label="Visits per frame"
            value={s()?.visitsPerFrame ?? null}
            min={SETTLE_VISIT_RANGE.min}
            max={SETTLE_VISIT_RANGE.max}
            display={s()?.visitsPerFrame != null ? s()!.visitsPerFrame!.toFixed(2) : undefined}
            tone="settle"
            size="sm"
            format={(v) => `${v.toFixed(2)} refinement visits per settle frame`}
          />
        }
      >
        {(r) => (
          // The window engine's budget: its range is the run's setting, fixed for the run.
          <MeterRow
            label="Refining visits per window"
            value={r().made}
            min={0}
            max={r().set}
            display={r().made != null ? `${r().made!.toFixed(2)} / ${r().set}` : undefined}
            tone="settle"
            size="sm"
            format={(v) =>
              `${v.toFixed(2)} of ${r().set} refining visits per tile per factor window`
            }
          />
        )}
      </Show>
      {props.children}
    </div>
  );
}

/** Extract's body: its rate over the recording (frames solved are the stage bar) and its traces. */
export function ExtractBody(props: {
  pipeline: PipelineStore;
  pass2: Pass2Store;
  cells: CellStore;
  children?: JSX.Element;
}): JSX.Element {
  const p = () => props.pass2;
  const [samples, setSamples] = createSignal<{ x: number; fps: number }[]>([]);
  createEffect(
    on(
      () => p().status(),
      (st, prev) => {
        if (st === 'running' && prev !== 'running') setSamples([]);
      },
    ),
  );
  createEffect(
    on(
      () => p().processed(),
      (done) => {
        const tot = p().total();
        const fps = p().fps();
        if (p().status() !== 'running' || tot <= 0 || !(fps > 0)) return;
        const x = Math.min(1, done / tot);
        setSamples((prev) =>
          prev.length > 0 && x - prev[prev.length - 1].x < 0.005 ? prev : [...prev, { x, fps }],
        );
      },
      { defer: true },
    ),
  );
  const snap = createSampled(
    () => ({
      cells: p().result()?.cells ?? props.cells.library()?.ids.length ?? 0,
    }),
    () => p().status(),
    SAMPLE_MS,
  );
  return (
    <div class="cala-step__body cala-step__rows" data-testid="extract-facts">
      <RateChart samples={samples()} testid="extract-rate" />
      <div data-testid="pass2-readout">
        <FactRow
          label="Traces"
          value={snap().cells}
          unit="cells"
          title="Cells whose traces Extract solves, every frame of the recording"
        />
      </div>
      {props.children}
    </div>
  );
}

/** The step a key names. */
export const stepOf = (steps: StepView[], key: StepKey): StepView =>
  steps.find((v) => v.key === key)!;
