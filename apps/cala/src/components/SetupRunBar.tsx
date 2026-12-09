/**
 * The setup page's action bar: Run (one session) or Run plan (several), always on screen, with
 * what it would run (sessions, frames, recording length, the stages, the speed, the footprint)
 * and, when it is held, the reason beside the button.
 */
import { For, Show, type JSX } from 'solid-js';
import { ActionBar, Badge, Icon, StatusNote } from '@calab/ui';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { assumedShort } from '../lib/scale-bar.ts';
import {
  fmtClock,
  runTitle,
  stagePreview,
  type RunHold,
  type RunScope,
  type StagePlan,
} from '../lib/setup-view.ts';

export interface SetupRunBarProps {
  pipeline: PipelineStore;
  /** A project of one session: Run. Several: Run plan. */
  single: boolean;
  scope: RunScope;
  stages: StagePlan;
  /** Width of the frames the footprint chip is for, px (0: unknown or several). */
  frameWidth: number;
  /** Why Run cannot start now (null: it can). */
  hold: RunHold | null;
  /** Why the last Run did not start (null: none). */
  runError: string | null;
  starting: boolean;
  /** The plan has steps (Clear plan is offered). */
  hasPlan: boolean;
  onRun: () => void;
  onClearPlan: () => void;
  onClose: () => void;
}

const HOLD_ID = 'setup-run-hold';

/**
 * Scroll to the setup page's field at `pointer` (in the settings, opening Advanced if it is in
 * it, or beside the Data card's facts) and focus it.
 */
function showField(pointer: string): void {
  const el = document.querySelector<HTMLElement>(
    ['setup-settings', 'setup-data']
      .map((id) => `[data-testid="${id}"] [data-pointer="${pointer}"]`)
      .join(', '),
  );
  if (!el) return;
  const fold = el.closest('details');
  if (fold) fold.open = true;
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView?.({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
  el.querySelector<HTMLElement>('input, select, button')?.focus({ preventScroll: true });
}

const plural = (n: number, word: string) => `${word}${n === 1 ? '' : 's'}`;

/** The run bar of the setup page: what will run, why it is held, and Run or Run plan. */
export function SetupRunBar(props: SetupRunBarProps): JSX.Element {
  const s = () => props.pipeline;
  const on = () => stagePreview(props.stages).filter((x) => x.state !== 'off');
  const speed = (): string =>
    props.stages.live
      ? 'Live'
      : s().autoBudget() !== null
        ? 'Auto'
        : s().speedCurve()
          ? 'Curve'
          : s().paceTarget() > 0
            ? `${s().paceTarget()} fps`
            : 'Max';
  const footprint = () => s().params.diameter(props.frameWidth);
  return (
    <ActionBar
      label="Run"
      class="cala-runbar"
      testid="setup-run-bar"
      accent={
        <div class="cala-runbar__stages" aria-hidden="true">
          <For each={stagePreview(props.stages)}>
            {(x) => <span data-stage={x.id} data-off={x.state === 'off' ? '' : undefined} />}
          </For>
        </div>
      }
      summary={
        <>
          <span class="cala-mode" data-testid="run-mode">
            {props.stages.live ? 'Live stream' : 'Recording'}
          </span>
          <Show when={!props.single}>
            <span class="cala-runbar__fact" data-testid="run-fact-steps">
              <b>{props.scope.steps}</b> {plural(props.scope.steps, 'step')}
            </span>
          </Show>
          <span class="cala-runbar__fact" data-testid="run-fact-sessions">
            <b>{props.scope.sessions}</b> {plural(props.scope.sessions, 'session')}
          </span>
          <Show when={props.scope.frames !== null}>
            <span class="cala-runbar__fact" data-testid="run-fact-frames">
              <b>{props.scope.frames!.toLocaleString()}</b> frames
            </span>
          </Show>
          <Show when={props.scope.seconds !== null}>
            <span class="cala-runbar__fact" title="Length of the recording, not of the run">
              <b>{fmtClock(props.scope.seconds!)}</b> recorded
            </span>
          </Show>
          <span class="cala-runbar__flow" data-testid="run-fact-stages">
            <For each={on()}>
              {(x, i) => (
                <>
                  <Show when={i() > 0}>
                    <span class="cala-runbar__arrow" aria-hidden="true">
                      →
                    </span>
                  </Show>
                  <Badge tone={x.hue as 'discover' | 'settle' | 'extract'}>{x.label}</Badge>
                </>
              )}
            </For>
            <Show when={on().length === 1 && !props.stages.live}>
              <span class="cala-muted">only</span>
            </Show>
          </span>
          <Show when={!props.stages.live}>
            <span class="cala-runbar__fact cala-runbar__fact--extra">
              Speed <b>{speed()}</b>
            </span>
          </Show>
          <span
            class="cala-runbar__fact cala-runbar__fact--extra"
            hidden={props.scope.widths.length > 1}
          >
            Footprint <b>{Math.round(footprint().px * 10) / 10} px</b>
            {footprint().source === 'assumed' ? ` (assumed ${assumedShort()})` : ''}
          </span>
        </>
      }
      status={
        <>
          <Show when={props.runError}>
            {(m) => (
              <StatusNote tone="critical" role="alert" testid="run-refused">
                {m()}
              </StatusNote>
            )}
          </Show>
          <Show when={props.hold}>
            {(h) => (
              <span
                id={HOLD_ID}
                class="cala-runbar__hold"
                classList={{ 'cala-runbar__hold--wait': h().kind !== 'blocked' }}
                role="status"
                data-testid="run-hold"
                data-kind={h().kind}
              >
                <Show when={h().kind === 'blocked'}>
                  <Icon name="cross" size={14} />
                </Show>
                <span>{h().message}</span>
                <Show when={h().pointer}>
                  {(ptr) => (
                    <button
                      type="button"
                      class="btn-secondary btn-small"
                      data-testid="run-hold-show"
                      onClick={() => showField(ptr())}
                    >
                      Show
                    </button>
                  )}
                </Show>
              </span>
            )}
          </Show>
        </>
      }
      actions={
        <>
          <Show when={!props.single && props.hasPlan}>
            <button type="button" class="btn-secondary" onClick={() => props.onClearPlan()}>
              Clear plan
            </button>
          </Show>
          <button
            type="button"
            class="btn-secondary"
            data-testid="project-close"
            onClick={() => props.onClose()}
          >
            Close project
          </button>
        </>
      }
      primary={
        <button
          type="button"
          class="btn-primary btn-large cala-runbar__run"
          data-testid={props.single ? 'run-start' : 'plan-start'}
          disabled={props.hold !== null}
          aria-describedby={props.hold ? HOLD_ID : undefined}
          title={props.single ? runTitle(props.stages) : 'Run the plan, one step after another'}
          onClick={() => props.onRun()}
        >
          <Icon name="play" size={16} />
          {props.starting ? 'Opening...' : props.single ? 'Run' : 'Run plan'}
        </button>
      }
    />
  );
}
