import type { Component } from 'solid-js';
import { Show, createEffect, on, onCleanup } from 'solid-js';
import { sessionActivity } from '../lib/project-store.ts';
import { changes } from '../lib/settings-store.ts';
import { expandedBox, popup, setExpandedBox, setPopup } from '../lib/viz-popups.ts';
import { focusCell, picked, resetWindow, sessionWindow } from '../lib/viz-window.ts';
import { ArenaBox } from './ArenaBox.tsx';
import { BehaviorBox } from './BehaviorBox.tsx';
import { ChangesDrawer } from './ChangesDrawer.tsx';
import { ExperimentSetup } from './ExperimentSetup.tsx';
import { FootprintBox } from './FootprintBox.tsx';
import { NeuralBox } from './NeuralBox.tsx';
import { PositionPrepPopup } from './PositionPrepPopup.tsx';
import { BehaviorChecks } from './qc/BehaviorChecks.tsx';
import { PositionChecks } from './qc/PositionChecks.tsx';
import { TimingChecks } from './qc/TimingChecks.tsx';
import { WindowMenu } from './WindowMenu.tsx';

/**
 * Data visualization: four boxes on one shared time window, cursor and cell. Footprints and the
 * arena are on the left; the neural data and the behavior and position plots, with aligned time
 * axes, on the right. The pills in each box header open its checks; "Changes" lists every setting
 * changed over the project's.
 */
export const DataViz: Component = () => {
  const activity = sessionActivity;
  createEffect(on(activity, resetWindow));
  onCleanup(() => {
    setPopup(null);
    setExpandedBox(null);
  });
  const nCells = () => activity()?.cellIds.length ?? 0;
  const cell = () => picked()[0] ?? 0;
  const win = () => {
    const a = activity();
    return a ? sessionWindow(a.frameTimes[0], a.frameTimes[a.frames - 1]) : { t0: 0, t1: 1 };
  };
  const close = () => setPopup(null);
  return (
    <div class="cabana-viz" data-testid="data-viz">
      <div class="cabana-viz__bar">
        <h2 class="cabana-page__title">Data visualization</h2>
        <Show when={nCells() > 0}>
          <span class="cabana-viz__cell">
            Cell
            <button
              type="button"
              class="btn-secondary btn-small"
              data-testid="cell-prev"
              disabled={cell() <= 0}
              onClick={() => focusCell(cell() - 1)}
            >
              Prev
            </button>
            <span class="cabana-mono" data-testid="cell-current">
              {activity()!.cellIds[cell()]} ({cell() + 1} / {nCells()})
            </span>
            <button
              type="button"
              class="btn-secondary btn-small"
              data-testid="cell-next"
              disabled={cell() >= nCells() - 1}
              onClick={() => focusCell(cell() + 1)}
            >
              Next
            </button>
          </span>
        </Show>
        <span class="cabana-viz__tools">
          <WindowMenu />
          <button
            type="button"
            class="btn-secondary btn-small"
            data-testid="changes-open"
            onClick={() => setPopup('changes')}
          >
            Changes · {changes().length}
          </button>
        </span>
      </div>
      <div class="cabana-viz__grid">
        <FootprintBox />
        <NeuralBox />
        <ArenaBox window={win} />
        <BehaviorBox />
      </div>
      <Show when={expandedBox() === 'footprints'}>
        <FootprintBox expanded />
      </Show>
      <Show when={expandedBox() === 'neural'}>
        <NeuralBox expanded />
      </Show>
      <Show when={expandedBox() === 'arena'}>
        <ArenaBox window={win} expanded />
      </Show>
      <Show when={expandedBox() === 'behavior'}>
        <BehaviorBox expanded />
      </Show>
      <Show when={popup() === 'qc'}>
        <PositionChecks onClose={close} />
      </Show>
      <Show when={popup() === 'prep'}>
        <PositionPrepPopup onClose={close} />
      </Show>
      <Show when={popup() === 'timing'}>
        <TimingChecks onClose={close} onOpenSetup={() => setPopup('setup')} />
      </Show>
      <Show when={popup() === 'behavior'}>
        <BehaviorChecks onClose={close} />
      </Show>
      <Show when={popup() === 'setup'}>
        <ExperimentSetup onClose={close} />
      </Show>
      <Show when={popup() === 'changes'}>
        <ChangesDrawer onClose={close} />
      </Show>
    </div>
  );
};
