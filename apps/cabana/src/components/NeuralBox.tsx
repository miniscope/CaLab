import type { Component } from 'solid-js';
import { Badge } from '@calab/ui';
import { sessionActivity } from '../lib/project-store.ts';
import { NeuralPlot } from './NeuralPlot.tsx';
import { DISPLAY_SETTINGS_SOON, VizBox } from './VizBox.tsx';

const SIGNAL_NAME = { events: 'Deconvolved events', traces: 'Fluorescence traces' } as const;

/** The neural data box: heat map of every cell and the picked cells' traces. */
export const NeuralBox: Component<{ expanded?: boolean }> = (props) => (
  <VizBox
    box="neural"
    expanded={props.expanded}
    help="Heat map: every cell on one fixed range, one row per cell. Traces: the picked cells on the same range (click a heat map row or a footprint to pick). The hover line is shared with the behavior plot below, and both use the window set under Window. CaBaNA runs no QC on neural data: that is done in cala."
    pills={
      sessionActivity() && (
        <Badge tone="neutral" testid="neural-signal">
          {SIGNAL_NAME[sessionActivity()!.signal]}
        </Badge>
      )
    }
    items={[
      {
        label: 'Display settings',
        onSelect: () => undefined,
        disabled: DISPLAY_SETTINGS_SOON,
        testid: 'neural-display',
      },
    ]}
  >
    <NeuralPlot />
  </VizBox>
);
