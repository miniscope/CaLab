/**
 * The Settings tab: what the run was asked to do. Settings used (opened, each asked-for value
 * with its source, Find new cells, Change settings and run again), the seed line of a seeded
 * run, and the recording's facts.
 */
import type { JSX } from 'solid-js';
import type { CellStore } from '../lib/cell-store.ts';
import type { FrameSourceInfo } from '../lib/frame-source.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import type { LibraryMode } from '../lib/session-run.ts';
import type { SettingsContext } from './DiscoverSettings.tsx';
import { InfoPanel } from './InfoPanel.tsx';
import { SettingsSummary } from './RunSettings.tsx';
import { SeedRunLine } from './SeedPicker.tsx';

export interface SettingsTabProps {
  pipeline: PipelineStore;
  cells: CellStore;
  /** The open recording's facts. */
  info: FrameSourceInfo;
  /** The kind of the plan step whose run this is (null: no run has started). */
  sessionMode: LibraryMode | null;
  /** How many sessions that run has (1: a single recording or a stream). */
  sessions: number;
  /** Extract is running (Find new cells is then fixed). */
  extractRunning: boolean;
  /** Back to the setup page with these settings, to change them and run again (absent: none). */
  onChangeSettings?: () => void;
}

/** The Settings tab (see the module comment). */
export function SettingsTab(props: SettingsTabProps): JSX.Element {
  /** When a change to a start-time setting takes effect (`DiscoverSettings`). */
  const context = (): SettingsContext =>
    props.sessions < 2
      ? 'single'
      : props.sessionMode === 'separate'
        ? 'separate'
        : props.sessionMode
          ? 'joint'
          : 'single';
  return (
    <div class="cala-settings-tab" data-testid="settings-tab">
      <SettingsSummary
        pipeline={props.pipeline}
        context={context()}
        extractRunning={props.extractRunning}
        frameWidth={props.info.width}
        live={props.info.live !== undefined}
        onChangeSettings={props.onChangeSettings}
        open
      />
      <SeedRunLine pipeline={props.pipeline} report={() => props.cells.seedReport()} />
      <InfoPanel info={props.info} />
    </div>
  );
}
