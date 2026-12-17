import type { Component } from 'solid-js';
import { Show, createEffect, createSignal, on } from 'solid-js';
import { Badge } from '@calab/ui';
import { prepared, sessionActivity } from '../lib/project-store.ts';
import { changes } from '../lib/settings-store.ts';
import { focusCell, picked, resetWindow, sessionWindow } from '../lib/viz-window.ts';
import { Box } from './Box.tsx';
import { ReviewButton } from './ReviewButton.tsx';
import { NeuralPlot } from './NeuralPlot.tsx';
import { BehaviorPlot } from './BehaviorPlot.tsx';
import { WindowMenu } from './WindowMenu.tsx';
import { FootprintBox } from './FootprintBox.tsx';
import { ArenaBox } from './ArenaBox.tsx';
import { TimingChecks, timingRows } from './qc/TimingChecks.tsx';
import { BehaviorChecks } from './qc/BehaviorChecks.tsx';
import { behaviorRows } from '../lib/behavior-checks.ts';
import { ExperimentSetup } from './ExperimentSetup.tsx';
import { PositionChecks, positionCorrections, positionRows } from './qc/PositionChecks.tsx';
import { QcPill } from './qc/QcPill.tsx';
import { PositionPrepPopup } from './PositionPrepPopup.tsx';
import { ChangesDrawer } from './ChangesDrawer.tsx';

type Popup = 'qc' | 'prep' | 'timing' | 'behavior' | 'setup' | 'changes' | null;

/**
 * Data visualization: the session's footprints, neural activity, arena and behavior on one
 * shared time window and cursor. The pills in each box title open its checks (amber or green)
 * and its preprocessing (purple); "Changes" lists every setting changed over the project's.
 */
export const DataViz: Component = () => {
  const [popup, setPopup] = createSignal<Popup>(null);
  const activity = sessionActivity;
  createEffect(on(activity, resetWindow));
  const nCells = () => activity()?.cellIds.length ?? 0;
  const cell = () => picked()[0] ?? 0;
  const posRows = () => {
    const q = prepared()?.qc;
    return q ? positionRows(q) : [];
  };
  const prepChanged = () => changes().filter((c) => c.pointer.startsWith('/preprocess/')).length;
  const win = () => {
    const a = activity();
    return a ? sessionWindow(a.frameTimes[0], a.frameTimes[a.frames - 1]) : { t0: 0, t1: 1 };
  };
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
        <WindowMenu />
        <button
          type="button"
          class="btn-secondary btn-small cabana-viz__changes"
          data-testid="changes-open"
          onClick={() => setPopup('changes')}
        >
          Changes · {changes().length}
        </button>
      </div>
      <div class="cabana-viz__grid">
        <div class="cabana-viz__left">
          <FootprintBox />
          <ArenaBox window={win} />
        </div>
        <Box
          title="Neural data and behavior"
          class="cabana-viz__main"
          testid="neural-box"
          actions={<ReviewButton box="neural" />}
          help="Heat map: every cell on one fixed range. Traces: the picked cells (click the heat map or a footprint). Below: position, speed, epochs and time markers on the same time axis."
          pills={
            <>
              <Show when={prepared()?.series}>
                <QcPill
                  group="position"
                  label="QC position"
                  rows={posRows()}
                  corrections={positionCorrections()}
                  onOpen={() => setPopup('qc')}
                  testid="pill-qc-position"
                />
                <Badge tone="prep" onClick={() => setPopup('prep')} testid="pill-prep-position">
                  Preprocess: {prepChanged() > 0 ? `${prepChanged()} changed` : 'project settings'}
                </Badge>
                <QcPill
                  group="timing"
                  label="QC timing"
                  rows={prepared()?.timing ? timingRows(prepared()!.timing!) : []}
                  onOpen={() => setPopup('timing')}
                  testid="pill-timing"
                />
              </Show>
              <Show when={prepared()?.behaviorQc}>
                {(q) => (
                  <QcPill
                    group="behavior"
                    label="QC behavior"
                    rows={behaviorRows(q())}
                    onOpen={() => setPopup('behavior')}
                    testid="pill-behavior"
                  />
                )}
              </Show>
            </>
          }
        >
          <NeuralPlot />
          <BehaviorPlot />
        </Box>
      </div>
      <Show when={popup() === 'qc'}>
        <PositionChecks onClose={() => setPopup(null)} />
      </Show>
      <Show when={popup() === 'prep'}>
        <PositionPrepPopup onClose={() => setPopup(null)} />
      </Show>
      <Show when={popup() === 'timing'}>
        <TimingChecks onClose={() => setPopup(null)} onOpenSetup={() => setPopup('setup')} />
      </Show>
      <Show when={popup() === 'behavior'}>
        <BehaviorChecks onClose={() => setPopup(null)} />
      </Show>
      <Show when={popup() === 'setup'}>
        <ExperimentSetup onClose={() => setPopup(null)} />
      </Show>
      <Show when={popup() === 'changes'}>
        <ChangesDrawer onClose={() => setPopup(null)} />
      </Show>
    </div>
  );
};
