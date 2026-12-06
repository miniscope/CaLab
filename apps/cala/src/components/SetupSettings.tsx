/**
 * The setup page's settings (`ProjectView`): what every run started from this page reads when
 * its Discover starts. Config files in the header, then one card per section: Microscope and
 * cell size (the preset, the footprint it gives, the optics), Stages (the stages in order and
 * the fields that switch them), Speed (with Repeatable), and Advanced, folded. Every field is
 * rendered from the params schema (`SettingsForm`). Run is the page's action bar (`SetupRunBar`).
 */
import { createMemo, type JSX } from 'solid-js';
import { SettingsSection, StageTrack } from '@calab/ui';
import { schemaFields } from '@calab/core';
import type { CellStore } from '../lib/cell-store.ts';
import { PARAMS_SCHEMA } from '../lib/config-file.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { sectionOfBlock, stagePreview, stageWords, type StagePlan } from '../lib/setup-view.ts';
import {
  ConfigBar,
  FootprintGauge,
  SpatialBinningField,
  RepeatableField,
  ScopePresetPicker,
  SettingsForm,
  SheetSlot,
  type ProjectParams,
} from './RunSettings.tsx';
import { SpeedControl } from './SpeedControl.tsx';
import { SeedPicker, type SeedPickerSource } from './SeedPicker.tsx';

export interface SetupSettingsProps {
  pipeline: PipelineStore;
  cells: CellStore;
  /** Saving the values into the open project (absent: none can be saved). */
  projectParams?: ProjectParams;
  /** Width of the sessions' frames, px (0: unknown or not the same in all); the optics' binning may follow it. */
  frameWidth: number;
  /** Frame rate of the sessions, Hz (0: unknown or not the same in all). */
  fps: number;
  /** The project is a live stream. */
  live?: boolean;
  /** How many sessions the project has (the wording only). */
  sessions: number;
  /** The stages a run started now would have. */
  stages: StagePlan;
  /** A field starts or stops holding text that is not a valid value. */
  onInvalid?: (pointer: string, message: string | null) => void;
  /** Past results a run can start from (absent: no seed picker). */
  seeds?: SeedPickerSource;
}

const FIELDS = new Map(schemaFields(PARAMS_SCHEMA).map((f) => [f.pointer, f]));

/** The settings of the setup page, as one card per section. */
export function SetupSettings(props: SetupSettingsProps): JSX.Element {
  /** How many values of each section are not at their default. */
  const changed = createMemo(() => {
    const n = { scope: 0, run: 0, speed: 0, advanced: 0 };
    for (const ptr of Object.keys(props.pipeline.params.sources())) {
      const f = FIELDS.get(ptr);
      if (!f) continue;
      if (f.block === 'compute') n.speed++;
      else if (f.level === 'advanced') n.advanced++;
      else if (f.level === 'main') n[sectionOfBlock(f.block)]++;
    }
    return n;
  });
  const form = (section: 'scope' | 'run' | 'advanced', testid: string) => (
    <SettingsForm
      pipeline={props.pipeline}
      context="setup"
      frameWidth={props.frameWidth}
      projectParams={props.projectParams}
      section={section}
      onInvalid={props.onInvalid}
      testid={testid}
    />
  );
  return (
    <section
      class="cala-setup__settings cala-sheet"
      aria-labelledby="setup-settings-title"
      data-testid="setup-settings"
    >
      <header class="cala-setup__head">
        <h2 id="setup-settings-title" class="cala-setup__title">
          Settings
        </h2>
        <p class="cala-sheet__lede">
          {props.sessions > 1
            ? 'Every run started here reads them when its Discover starts.'
            : 'The run reads them when its Discover starts.'}
        </p>
      </header>
      <ConfigBar pipeline={props.pipeline} projectParams={props.projectParams} />
      <div class="settings-grid" data-testid="params-main">
        <SettingsSection
          title="Microscope and cell size"
          summary="How large a cell is in the recording's pixels."
          changed={changed().scope}
        >
          <ScopePresetPicker pipeline={props.pipeline} />
          <FootprintGauge pipeline={props.pipeline} frameWidth={props.frameWidth} />
          <SpatialBinningField pipeline={props.pipeline} frameWidth={props.frameWidth} />
          {form('scope', 'params-scope')}
        </SettingsSection>
        <div class="settings-grid__stack">
          <SettingsSection
            title="Stages"
            summary={stageWords(props.stages)}
            changed={changed().run}
          >
            <StageTrack stages={stagePreview(props.stages)} label="Stages of the run, in order" />
            {form('run', 'params-run')}
            <SheetSlot id="seed" title="Start from footprints of a past run">
              {props.seeds && !props.live ? (
                <SeedPicker pipeline={props.pipeline} source={props.seeds} />
              ) : undefined}
            </SheetSlot>
          </SettingsSection>
          <SettingsSection
            title="Speed"
            summary="How fast Discover reads, and whether runs repeat exactly."
            changed={changed().speed}
          >
            <section class="cala-setup__speed" aria-label="Speed" data-testid="setup-speed">
              <SpeedControl
                pipeline={props.pipeline}
                cells={props.cells}
                live={props.live}
                fps={props.fps}
                setup={true}
              />
            </section>
            <RepeatableField pipeline={props.pipeline} live={props.live} />
          </SettingsSection>
        </div>
      </div>
      <SettingsSection
        title="Advanced"
        summary="Detection, merging and look-back details. The defaults suit most recordings."
        changed={changed().advanced}
        collapsible
        testid="params-advanced"
      >
        {form('advanced', 'params-advanced-form')}
      </SettingsSection>
      <SheetSlot id="crop" title="Crop region" />
    </section>
  );
}
