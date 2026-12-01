/**
 * The run rail: always in view, the one place for the run's live figures and its buttons. A
 * stage track (Discover, Final settle, Extract); the status line with the run's buttons (pause,
 * end or stop the running stage, restart), whose slot holds the Export menu once no stage runs;
 * a one-line alert only while there is an error or warning; then Cells and Speed, each on a
 * declared range, and the machine block (`MachineRow`: CPU threads, Memory, GPU). Apart from
 * the session ribbon and the alert, the rail keeps one height through every stage. Exact
 * numbers are in each figure's tooltip. The figures are sampled at most twice a second and on
 * every change of stage, never per batch.
 */
import {
  children,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
import type { JSX } from 'solid-js';
import { Icon, Meter, Sparkline, StageTrack, type StageSegment, type StageState } from '@calab/ui';
import type { CellStore } from '../lib/cell-store.ts';
import type { CompressStore } from '../lib/compress-store.ts';
import type { Pass2Store } from '../lib/pass2-store.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import type { ConvergenceState } from '../lib/qc.ts';
import { totalWasmHeapBytes } from '../lib/memory-telemetry.ts';
import {
  RAIL_SPEED_RANGE,
  RailHistory,
  railAlert,
  railKey,
  railLabel,
  railStages,
  railStatus,
  trackPosition,
  type RailTrackInput,
} from '../lib/rail-view.ts';
import { StepClock, type StepKey } from '../lib/step-view.ts';
import { createSampled } from '../lib/sampled.ts';
import { achievedSpeed } from '../lib/speed-track.ts';
import { visitHoldText } from '../lib/visit-rate.ts';
import { squareWork } from '../lib/work-meter.ts';
import { busyWorkers, plannedSettleFrames } from '../lib/work-display.ts';
import { createSteps } from './Steps.tsx';
import { MachineRow, type BusyStage } from './MachineRow.tsx';
import { createMilestoneTracker, delight, milestoneNote } from '../lib/delight.ts';
import { clock, soul } from '../lib/soul.ts';
import { isHot, trackEdges } from '../lib/juice.ts';

/** What a stage taking over says over the field of view (short, and true to what it does). */
const HANDOFF: Record<string, { title: string; note: string }> = {
  settle: { title: 'Final settle', note: 'the cell set is frozen; footprints refine once more' },
  extract: { title: 'Extract', note: 'traces for every cell, against the final footprints' },
};

/** Live figures refresh at most this often, ms (2 Hz). */
const SAMPLE_MS = 500;

const CONV_LABEL: Record<ConvergenceState, string> = {
  waiting: 'Waiting for cells',
  discovering: 'Discovering cells',
  settling: 'Cells still changing',
  converged: 'Converged',
};

/** One session of a multi-session run on the rail's session ribbon. */
export interface RailSession {
  name: string;
  state: StageState;
  /** The record's status word (pending, written, skipped, failed) and its note. */
  status: string;
}

export interface RunRailProps {
  pipeline: PipelineStore;
  pass2: Pass2Store;
  cells: CellStore;
  live?: boolean;
  /** The recording's frame rate, Hz (0: unknown): the Speed figure's "x real time". */
  fps?: number;
  /** A multi-session run: "Session 2/3" and each session's state (null: not one). */
  sessions?: { label: string; items: RailSession[] } | null;
  /** Stop the Final settle now (the footprints refined so far become the final library). */
  onStopSettling?: () => void;
  /** The export (`ExportMenu`): in the buttons' slot once no stage runs. Mounted once. */
  export?: JSX.Element;
  /** The recording's warnings (a missing frame rate, gaps in the numbering): the alert line. */
  warnings?: readonly string[];
  /** Run again from frame 0 (absent: Discover again in place). */
  onRestart?: () => void;
  /** CPU threads as the browser reports them (undefined: not reported). */
  cores?: number;
  /** Present when the run compresses its frames: its GPU route, for the machine block. */
  compress?: CompressStore;
}

const n0 = (v: number): string => Math.round(v).toLocaleString('en-US');

interface Snapshot {
  track: RailTrackInput & { discover: string };
  cells: number | null;
  /** The run's key (the cell store's session; negative: no run, or a saved result). */
  run: number;
  libraryVersion: number;
  lag: number | null;
  conv: { state: ConvergenceState; reason: string };
  speed: { fps: number | null; read: number | null; target: number | null; floor: number | null };
  /** cala's busy workers over the last second, while a stage runs (null: none runs). */
  busy: number | null;
  /** The Discover visit rate holds the run's speed (the ⚠ on Speed), and at which fps. */
  hold: { holding: boolean; fps: number | null };
  memory: number;
}

/** The run rail (see the module comment). Testids `run-strip*` and `run-step-*` are kept. */
export function RunRail(props: RunRailProps): JSX.Element {
  const s = () => props.pipeline;
  const p = () => props.pass2;
  const c = () => props.cells;
  const steps = createSteps(() => ({
    pipeline: s(),
    cells: c(),
    pass2: p(),
    live: props.live,
  }));

  const phase = () =>
    railKey({
      discover: s().status(),
      extract: p().status(),
      settling: c().status()?.lookback?.settling === true,
      finalLibrary: c().status()?.final === true,
      setupPhase: s().setup()?.phase ?? '',
      noFrames: s().processed() === 0,
      libraryVersion: c().library()?.version ?? -1,
      hasWork: s().work() !== null,
      hasVisits: s().visitAchieved() !== null,
    });

  /**
   * The running stage's last rate above 0, fps: the figure shows it until the stage changes or
   * pauses, so a reading of 0 within a running stage is not drawn as "not measured".
   */
  let lastRate: { stage: StepKey; fps: number } | null = null;
  const read = (): Snapshot => {
    const lb = c().status()?.lookback;
    const total = s().plan()?.frameCount ?? 0;
    const settleFrames = plannedSettleFrames(
      total,
      s().runParams()?.engine.settle.final_max_frames ?? 0,
    );
    const st = steps();
    const running = s().status() === 'running' || s().status() === 'paused';
    const target = s().paceTarget();
    const gov = c().status()?.lookback?.csettle?.governor ?? null;
    const cur = st.find((v) => v.state === 'running' || v.state === 'paused');
    const discoverNow = cur?.key === 'discover';
    const achieved = discoverNow
      ? achievedSpeed({ running, target, governor: gov, maxFps: s().workMaxFps() })
      : null;
    const work = s().work();
    const by = work ? squareWork(work) : null;
    const visitOn = discoverNow && s().visitMode() === 'on';
    const hold = s().visitHold();
    const lag = c().metrics().lag.at(-1);
    const now = achieved ?? cur?.fps ?? null;
    if (!cur || cur.state === 'paused') lastRate = null;
    else if (now !== null && now > 0) lastRate = { stage: cur.key, fps: now };
    else if (lastRate?.stage !== cur.key) lastRate = null;
    const fps = now !== null && now > 0 ? now : (lastRate?.fps ?? null);
    return {
      track: {
        steps: st,
        live: props.live === true,
        total,
        settleFrames,
        setup: s().setup(),
        processed: s().processed(),
        settleFed: lb?.settle?.fed ?? 0,
        // The settle reports its total once it starts; the plan's until then.
        settleTotal: lb?.settle?.total || settleFrames,
        extractDone: p().processed(),
        // Extract reports its total after its first batch; the recording's until then.
        extractTotal: p().total() || total,
        discover: s().status(),
      },
      // Zero until the first library of a run; a dash only before any run.
      cells: c().library()?.ids.length ?? (s().status() === 'idle' ? null : 0),
      run: c().session(),
      libraryVersion: c().version(),
      lag: lag === null || lag === undefined ? null : lag,
      conv: c().convergence(),
      speed: {
        fps,
        read: cur?.fps ?? null,
        target: discoverNow && !props.live ? target : null,
        floor: discoverNow && !props.live ? Math.round(s().floor().fps) : null,
      },
      // Busy only while a stage runs: after the run the last reading is not a measurement.
      busy: by && cur ? busyWorkers(by.totals, by.count) : null,
      hold: { holding: visitOn && visitHoldText(hold, target) !== null, fps: hold },
      memory: totalWasmHeapBytes(),
    };
  };

  // One snapshot per beat or change of stage; nothing else here reads the fast stores.
  const snap = createSampled(read, phase, SAMPLE_MS);

  const history = new RailHistory();
  const [hist, setHist] = createSignal(
    { x: [] as number[], cells: [] as number[], cellsMax: 10 },
    { equals: false },
  );
  createEffect(
    on(
      () => s().status(),
      (st) => {
        if (st === 'starting') {
          history.reset();
          setHist({ x: [], cells: [], cellsMax: history.cellsMax });
        }
      },
    ),
  );

  const stages = createMemo(() => railStages(snap().track));
  createEffect(() => {
    const v = snap();
    const x = trackPosition(stages());
    // Not while starting: the last run's library is still loaded then.
    const sampling = v.track.discover !== 'idle' && v.track.discover !== 'starting';
    if (v.cells !== null && sampling) history.addCells(x, v.cells);
    setHist({
      x: history.x.slice(),
      cells: history.cells.slice(),
      cellsMax: history.cellsMax,
    });
  });

  // ---- Fun touches (`delight.ts`) and the run's moments (`soul.ts`): all fed by the 2 Hz
  // snapshot, none touch the run. ----
  const fun = delight();
  const life = soul();
  /** A cell-count milestone of this run, shown for about 2 s (null: none). */
  const [moment, setMoment] = createSignal<{ at: number; note: string } | null>(null);
  const milestones = createMilestoneTracker();
  let momentTimer: ReturnType<typeof setTimeout> | undefined;
  /** Wall-clock start of this run (null: started before this rail was mounted). */
  let runStart: number | null = null;
  // The status at once (a run start may fall between two 2 Hz readings), the count at 2 Hz.
  createEffect(
    on(
      () => s().status(),
      (st) => {
        if (st !== 'starting') return;
        milestones.observe(st, null, -1);
        runStart = performance.now();
        life.resetRun();
      },
    ),
  );
  createEffect(() => {
    const v = snap();
    const at = milestones.observe(v.track.discover, v.cells, v.run);
    if (at === null || !untrack(fun.on)) return;
    setMoment({ at, note: milestoneNote(at) });
    clearTimeout(momentTimer);
    momentTimer = setTimeout(() => setMoment(null), 2400);
    const fps = props.fps ?? 0;
    const into =
      fps > 0 && v.track.processed > 0
        ? `${clock(v.track.processed / fps)} into the recording`
        : '';
    life.say('milestone', milestoneNote(at), into);
  });
  onCleanup(() => clearTimeout(momentTimer));

  // Converged while Discover runs: the cells stopped changing (once per run).
  let convSaid = -1;
  createEffect(() => {
    const v = snap();
    if (v.conv.state !== 'converged' || v.run < 0 || convSaid === v.run) return;
    if (v.track.steps[0].state !== 'running' || !untrack(fun.on)) return;
    convSaid = v.run;
    life.say('converged', 'Converged', 'the cells have stopped changing');
  });

  /** A stage that just finished in this session (its check eases in), or 'all' when Extract did. */
  const [flash, setFlash] = createSignal<string | null>(null);
  /** Where the sparks of a finished stage fly from (track shares), while `flash` holds. */
  const [bursts, setBursts] = createSignal<number[]>([]);
  /** A stage that just took over from the one before (its segment lights up). */
  const [handoff, setHandoff] = createSignal<string | null>(null);
  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  let handoffTimer: ReturnType<typeof setTimeout> | undefined;
  let lastStates: Record<string, string> | null = null;
  createEffect(() => {
    const now: Record<string, string> = {};
    for (const st of snap().track.steps) now[st.key] = st.state;
    const prev = lastStates;
    lastStates = now;
    if (!prev || !untrack(fun.on)) return;
    const done = Object.keys(now).filter(
      (k) => now[k] === 'done' && (prev[k] === 'running' || prev[k] === 'paused'),
    );
    // A later stage taking over (Discover starts the run; it is no handoff).
    const started = Object.keys(now).filter(
      (k) =>
        k !== 'discover' && now[k] === 'running' && prev[k] !== 'running' && prev[k] !== 'paused',
    );
    if (started.length > 0) {
      setHandoff(started[0]);
      const said = HANDOFF[started[0]];
      if (said) life.say('handoff', said.title, said.note);
      clearTimeout(handoffTimer);
      handoffTimer = setTimeout(() => setHandoff(null), 1800);
    }
    if (done.length === 0) return;
    const all = done.includes('extract');
    const f = all ? 'all' : done[done.length - 1];
    setFlash(f);
    // Sparks from the finished segments' ends, placed once (the 2 Hz figures never restart them).
    const ends = untrack(edges).ends;
    setBursts((all ? ends : ends.filter((e) => e.id === f)).map((e) => e.at));
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      setFlash(null);
      setBursts([]);
    }, 2600);
    if (all) {
      const n = untrack(snap).cells;
      if (n !== null) life.say('finished', `Done: ${n0(n)} cells`, 'ready to export');
      life.showPortrait(runStart === null ? null : performance.now() - runStart);
    }
  });
  onCleanup(() => {
    clearTimeout(flashTimer);
    clearTimeout(handoffTimer);
  });

  // Each stage's wall time, noted on every change of a stage's state; their sum is the run time.
  const stepClock = new StepClock();
  const [runSeconds, setRunSeconds] = createSignal<number | null>(null);
  createEffect(
    on(
      () =>
        steps()
          .map((v) => v.state)
          .join('|'),
      () => {
        if (s().status() === 'starting') stepClock.reset();
        stepClock.note(steps(), performance.now());
        const d = stepClock.seconds('discover');
        setRunSeconds(
          d === null
            ? null
            : d + (stepClock.seconds('settle') ?? 0) + (stepClock.seconds('extract') ?? 0),
        );
      },
    ),
  );

  const status = createMemo(() => railStatus(snap().track));
  const label = () => railLabel({ ...snap().track, runSeconds: runSeconds() });
  const alert = createMemo(() =>
    railAlert({
      runError: s().error(),
      cellError: c().error(),
      reservoir: c().status()?.reservoirWarning ?? null,
      recording: props.warnings ?? [],
    }),
  );
  // The export is built once and only hidden while a stage runs, so an export in flight keeps
  // its progress and errors.
  const exportMenu = children(() => props.export);
  const segments = (): StageSegment[] => stages().map((x) => x.segment);
  const stepNow = () =>
    snap().track.steps.find((v) => v.state === 'running' || v.state === 'paused')?.key ?? null;

  createEffect(() => life.setStage(stepNow()));
  onCleanup(() => life.setStage(null));
  // The Cala mark is lit while a stage runs; its heartbeat comes from the cells (`ThemeMenu`).
  createEffect(() => {
    const step = stepNow();
    const running = step !== null && s().status() !== 'paused';
    const root = document.documentElement;
    if (running) root.setAttribute('data-cala-run', step);
    else root.removeAttribute('data-cala-run');
  });
  onCleanup(() => document.documentElement.removeAttribute('data-cala-run'));

  /** Running fast (at or near the target, or a fast unpaced run): the bar runs hot. */
  /** The stage whose workers fill the CPU squares (null: none runs). */
  const busyStage = (): BusyStage | null => stepNow();
  const hot = () => isHot(stepNow(), snap().speed.fps, snap().speed.target);
  /** Where the running segment's fill ends, and each segment's right end, in track shares. */
  const edges = createMemo(() => trackEdges(segments()));

  return (
    <section
      class="cala-rail"
      aria-label="Run"
      data-testid="run-strip"
      data-state={status().state}
      data-flash={flash() ?? undefined}
      data-handoff={handoff() ?? undefined}
      data-hot={hot() ? '' : undefined}
    >
      {/* The live region: only the stage word, so the 2 Hz figures are not announced. */}
      <strong class="cala-visually-hidden" role="status" data-testid="run-strip-stage">
        {status().stage}
      </strong>
      <Show when={props.sessions}>
        {(ses) => (
          <div class="cala-rail__sessions">
            <span class="cala-rail__session-label cala-num" data-testid="run-strip-session">
              {ses().label}
            </span>
            <StageTrack
              class="cala-rail__ribbon"
              label="Sessions"
              testid="run-session"
              stages={ses().items.map((it, i) => ({
                id: String(i + 1),
                label: String(i + 1),
                hue: {
                  color: 'var(--ink-2)',
                  tint: 'var(--inset)',
                  ink: 'var(--surface)',
                },
                weight: 1,
                state: it.state,
                title: `Session ${i + 1}: ${it.name} · ${it.status}`,
              }))}
            />
          </div>
        )}
      </Show>
      <div class="cala-rail__track">
        <StageTrack stages={segments()} testid="run-step" label="Run stages" />
        {/* Decoration over the track: embers at the running edge, sparks where a stage ended. */}
        <div class="cala-track-fx" aria-hidden="true">
          <Show when={hot() && edges().lead !== null}>
            <span class="cala-embers" style={{ left: `${(edges().lead ?? 0) * 100}%` }}>
              <i />
              <i />
              <i />
            </span>
          </Show>
          <For each={bursts()}>
            {(at, i) => (
              <span
                class="cala-burst"
                style={{ left: `${at * 100}%`, 'animation-delay': `${i() * 160}ms` }}
              >
                <i />
                <i />
                <i />
                <i />
                <i />
                <i />
              </span>
            )}
          </For>
        </div>
      </div>
      <div class="cala-rail__line">
        <span class="cala-rail__label cala-num" data-testid="pipeline-readout" title={label()}>
          {label()}
        </span>
        <span class="cala-rail__controls">
          <Show when={stepNow() === 'discover'}>
            <button
              type="button"
              class="btn-secondary btn-small cala-icon-btn"
              aria-label={s().status() === 'paused' ? 'Resume' : 'Pause'}
              title={s().status() === 'paused' ? 'Resume' : 'Pause'}
              data-testid="strip-pause"
              onClick={() => s().togglePause()}
            >
              <Icon name={s().status() === 'paused' ? 'play' : 'pause'} size={14} />
            </button>
            <button
              type="button"
              class="btn-secondary btn-small cala-icon-btn"
              aria-label={props.live ? 'Stop the live run' : 'End Discover'}
              title={
                props.live
                  ? 'Stop the live run: the cells found so far become the final library.'
                  : 'End Discover here: the cells found so far become the final library.'
              }
              data-testid="strip-discover-end"
              onClick={() => void s().finishEarly()}
            >
              <Icon name="stop" size={14} />
            </button>
          </Show>
          <Show when={stepNow() === 'settle' && props.onStopSettling}>
            <button
              type="button"
              class="btn-secondary btn-small cala-icon-btn"
              aria-label="Stop Final settle"
              title="Stop the Final settle now: the footprints refined so far become the final library."
              data-testid="strip-settle-stop"
              onClick={() => props.onStopSettling?.()}
            >
              <Icon name="stop" size={14} />
            </button>
          </Show>
          <Show when={stepNow() === 'extract'}>
            <button
              type="button"
              class="btn-secondary btn-small cala-icon-btn"
              aria-label="Cancel Extract"
              title="Cancel Extract."
              data-testid="strip-extract-cancel"
              onClick={() => p().cancel()}
            >
              <Icon name="stop" size={14} />
            </button>
          </Show>
          <span class="cala-rail__export" hidden={stepNow() !== null}>
            {exportMenu()}
          </span>
          <button
            type="button"
            class="btn-secondary btn-small cala-icon-btn"
            aria-label="Restart"
            title="Run again from frame 0 with the same settings (a new run: Extract starts over). To change them: the Settings tab, Change settings and run again."
            data-testid="strip-restart"
            onClick={() => (props.onRestart ? props.onRestart() : void s().start())}
          >
            <Icon name="restart" size={14} />
          </button>
        </span>
      </div>
      <Show when={alert()}>
        {(a) => (
          <p
            class="cala-rail__alert cala-status"
            data-state={a().tone}
            data-testid="run-rail-alert"
            title={a().title}
          >
            <Icon name={a().tone === 'error' ? 'cross' : 'warning'} size={14} />
            <span class="cala-rail__alert-text">
              <span class="cala-visually-hidden">
                {a().tone === 'error' ? 'Error: ' : 'Warning: '}
              </span>
              {a().text}
            </span>
          </p>
        )}
      </Show>
      <div class="cala-rail__figs">
        <CellsFigure snap={snap()} hist={hist()} moment={moment()} />
        <SpeedFigure snap={snap()} stepNow={stepNow()} recordingFps={props.fps ?? 0} />
      </div>
      <MachineRow
        pipeline={s()}
        cores={props.cores}
        busy={snap().busy}
        stage={busyStage()}
        memory={snap().memory}
        compress={props.compress}
      />
    </section>
  );
}

function Fig(p: {
  name: JSX.Element;
  value: JSX.Element;
  unit?: string;
  title: string;
  testid: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <div class="cala-fig" title={p.title} data-testid={p.testid}>
      <span class="cala-fig__name">{p.name}</span>
      <span class="cala-fig__value num">
        {p.value}
        <Show when={p.unit}>
          <span class="unit"> {p.unit}</span>
        </Show>
      </span>
      <div class="cala-fig__mark">{p.children}</div>
    </div>
  );
}

/** "Not measured": a grey dash (a fresh node per use). */
const dash = (): JSX.Element => (
  <span class="cala-fig__dash" aria-label="not measured">
    –
  </span>
);

function CellsFigure(p: {
  snap: Snapshot;
  hist: { x: number[]; cells: number[]; cellsMax: number };
  /** A milestone just reached (a pop and a short note), or null. */
  moment: { at: number; note: string } | null;
}): JSX.Element {
  const conv = () => p.snap.conv;
  /**
   * After Discover only Converged stays a status (the ok check); a run that ended while cells
   * were still changing shows a neutral dot, so the dot never reads as live work.
   */
  const dotState = (): string =>
    p.snap.track.steps[0].state === 'done' && conv().state !== 'converged'
      ? 'waiting'
      : conv().state;
  const dotWord = (): string =>
    p.snap.track.steps[0].state === 'done' && conv().state !== 'converged'
      ? `${CONV_LABEL[conv().state]} at the end of Discover`
      : CONV_LABEL[conv().state];
  /**
   * The state in two words beside the mark: still finding (or waiting) while Discover runs,
   * converged, then "set frozen" during the Final settle and "final" once the final library is out.
   */
  const word = (): string => {
    const [d, st] = p.snap.track.steps;
    if (d.state === 'running' || d.state === 'paused')
      return conv().state === 'converged'
        ? 'converged'
        : conv().state === 'waiting'
          ? 'waiting'
          : 'still finding';
    if (st.state === 'running') return 'set frozen';
    if (d.state === 'done') return 'final';
    return '';
  };
  /** Frozen or final: a neutral check (done is not "ok"); converged keeps the ok check. */
  const settled = () => word() === 'set frozen' || word() === 'final';
  const title = () => {
    const n = p.snap.cells;
    const lib =
      n === null
        ? 'no library yet'
        : `${n0(n)} cells in library v${p.snap.libraryVersion}` +
          (p.snap.lag !== null ? ` · lag ${n0(p.snap.lag)} frames` : '');
    return `${lib}. ${dotWord()}: ${conv().reason}. Sparkline: cells along the run, fixed range 0 to ${n0(p.hist.cellsMax)}.`;
  };
  return (
    <Fig
      name={
        <>
          Cells
          <span
            class={`cala-fig__status cala-fig__status--${settled() ? 'final' : dotState()}`}
            data-testid="convergence-status"
          >
            <Show
              when={conv().state === 'converged' || settled()}
              fallback={<i aria-hidden="true" />}
            >
              <Icon name="check" size={12} />
            </Show>
            <Show when={word()}>
              <span class="cala-fig__status-word" aria-hidden="true">
                {word()}
              </span>
            </Show>
            <span class="cala-visually-hidden">{dotWord()}</span>
          </span>
          <span
            class="cala-fig__axis cala-num"
            title="The sparkline's fixed range: 0 to this, rounded up; it never shrinks in a run."
          >
            0–{n0(p.hist.cellsMax)}
          </span>
        </>
      }
      value={
        <>
          <span
            class="cala-fig__count"
            classList={{ 'cala-pop': p.moment !== null }}
            data-testid="cells-readout"
            aria-label={`${p.snap.cells ?? 0} cells`}
          >
            {p.snap.cells === null ? dash() : n0(p.snap.cells)}
          </span>
          <Show when={p.moment} keyed>
            {(m) => (
              <span class="cala-moment" data-testid="cells-milestone" data-at={m.at}>
                {m.note}
              </span>
            )}
          </Show>
        </>
      }
      title={title()}
      testid="run-rail-cells"
    >
      <span class="cala-fig__spark">
        <Sparkline
          values={p.hist.cells}
          x={p.hist.x}
          xMax={1}
          range={[0, p.hist.cellsMax]}
          width={160}
          height={22}
          color="var(--stage-discover)"
          label="Cells along the run"
          format={(v) => `${n0(v)} cells`}
        />
      </span>
    </Fig>
  );
}

function SpeedFigure(p: {
  snap: Snapshot;
  stepNow: string | null;
  recordingFps: number;
}): JSX.Element {
  const sp = () => p.snap.speed;
  const targetWord = () => {
    const t = sp().target;
    return t === null ? '' : t > 0 ? `target ${n0(t)}` : 'target Max';
  };
  const title = () => {
    const parts: string[] = [];
    const f = sp().fps;
    parts.push(f !== null ? `${f.toFixed(1)} fps achieved` : 'not running');
    if (f !== null && p.recordingFps > 0)
      parts.push(`${(f / p.recordingFps).toFixed(1)}× real time`);
    if (sp().read !== null && sp().read !== f) parts.push(`${sp().read!.toFixed(1)} frames/s read`);
    if (sp().target !== null)
      parts.push(sp().target! > 0 ? `target ${sp().target} fps` : 'target Max (unpaced)');
    if (sp().floor !== null && sp().floor! > 0)
      parts.push(
        `floor ${sp().floor} fps (the slowest speed that still gains anything; grey tick)`,
      );
    const h = p.snap.hold;
    if (h.holding && h.fps !== null)
      parts.push(`held at ${n0(h.fps)} fps to keep the Discover visit rate up (amber ⚠)`);
    parts.push('fixed range 10 to 500 fps, log');
    return parts.join(' · ');
  };
  const tone = () =>
    p.stepNow === 'settle' ? 'settle' : p.stepNow === 'extract' ? 'extract' : 'discover';
  return (
    <Fig
      name={
        <>
          Speed
          <Show when={p.snap.hold.holding}>
            <span class="cala-fig__warn" data-testid="run-rail-visit-hold">
              <Icon name="warning" size={12} />
              <span class="cala-visually-hidden">held to keep the visit rate up</span>
            </span>
          </Show>
          <span class="cala-fig__sub">{targetWord()}</span>
        </>
      }
      value={sp().fps !== null ? n0(sp().fps!) : dash()}
      unit="fps"
      title={title()}
      testid="speed-headline"
    >
      <Meter
        value={sp().fps}
        min={RAIL_SPEED_RANGE.min}
        max={RAIL_SPEED_RANGE.max}
        scale="log"
        target={sp().target !== null && sp().target! > 0 ? sp().target! : undefined}
        marks={sp().floor !== null && sp().floor! > 0 ? [sp().floor!] : undefined}
        tone={p.snap.hold.holding ? 'warning' : tone()}
        label="Speed"
        format={(v) => `${v.toFixed(1)} fps`}
      />
    </Fig>
  );
}
