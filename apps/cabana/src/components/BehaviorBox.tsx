import type { Component } from 'solid-js';
import { Show } from 'solid-js';
import { Badge } from '@calab/ui';
import { behaviorRows } from '../lib/behavior-checks.ts';
import { prepared } from '../lib/project-store.ts';
import { setPopup } from '../lib/viz-popups.ts';
import { BehaviorPlot } from './BehaviorPlot.tsx';
import { positionCorrections } from './qc/PositionChecks.tsx';
import { QcPill } from './qc/QcPill.tsx';
import { timingRows } from './qc/TimingChecks.tsx';
import { DISPLAY_SETTINGS_SOON, VizBox } from './VizBox.tsx';

/**
 * Behavior and position: x, y, speed, epochs and time markers. Its pills are the behavior and
 * timing checks (amber or green) and, in blue and apart from them, the corrections applied.
 */
export const BehaviorBox: Component<{ expanded?: boolean }> = (props) => (
  <VizBox
    box="behavior"
    expanded={props.expanded}
    help="Position, speed, epochs and time markers on the same time axis as the neural data. Hover over either plot to place the line on both. Untracked frames are shaded in the position lane. The speed range is set at load and changes only by Fit or Reset; the dashed line is the speed floor of moving. Amber pills count QC flags still open; the blue pill counts corrections applied."
    pills={
      <>
        <Show when={prepared()?.series}>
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
        <Show when={positionCorrections() > 0}>
          <Badge tone="accent" onClick={() => setPopup('qc')} testid="behavior-corrections">
            {positionCorrections()} {positionCorrections() === 1 ? 'correction' : 'corrections'}{' '}
            applied
          </Badge>
        </Show>
      </>
    }
    items={[
      {
        label: 'Review QC issues: Behavior',
        onSelect: () => setPopup('behavior'),
        disabled: prepared()?.behaviorQc ? null : 'No behavior annotations to check',
        testid: 'behavior-review-behavior',
      },
      {
        label: 'Review QC issues: Timing',
        onSelect: () => setPopup('timing'),
        disabled: prepared()?.series ? null : 'No position to check the timing of',
        testid: 'behavior-review-timing',
      },
      {
        label: 'Preprocess',
        onSelect: () => setPopup('prep'),
        disabled: prepared()?.series ? null : 'No position to preprocess',
        separatorBefore: true,
        testid: 'behavior-preprocess',
      },
      {
        label: 'Display settings',
        onSelect: () => undefined,
        disabled: DISPLAY_SETTINGS_SOON,
        testid: 'behavior-display',
      },
    ]}
  >
    <BehaviorPlot />
  </VizBox>
);
