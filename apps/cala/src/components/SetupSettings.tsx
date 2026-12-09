/** Settings for the next run. Each main field belongs to a stage or the microscope. */
import { createMemo, Show, type JSX } from 'solid-js';
import { Meter, SettingsSection } from '@calab/ui';
import { schemaFields } from '@calab/core';
import type { CellStore } from '../lib/cell-store.ts';
import { PARAMS_SCHEMA } from '../lib/config-file.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { sectionOfBlock, type StagePlan } from '../lib/setup-view.ts';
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
import { FINAL_SETTLE_LEVELS } from '../lib/settle.ts';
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
  const canSettle = createMemo(() => props.stages.finalSettle);
  const hasSeed = () => {
    const source = props.pipeline.params.value('/seed/from') as {
      run?: string;
      file?: string;
    } | null;
    return !props.live && !!(source?.run || source?.file);
  };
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
  const form = (
    section: 'scope' | 'run' | 'advanced',
    testid: string,
    stage?: 'discover' | 'settle' | 'extract',
  ) => (
    <SettingsForm
      pipeline={props.pipeline}
      context="setup"
      stage={stage}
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
          Run settings
        </h2>
        <ConfigBar pipeline={props.pipeline} projectParams={props.projectParams} />
      </header>
      <div class="settings-grid" data-testid="params-main">
        <SettingsSection
          title="Processing stages"
          class="cala-stage-sheet"
          changed={changed().run}
          summary={
            props.live && canSettle()
              ? 'Final settle and Extract start after the last frame.'
              : undefined
          }
        >
          <div class="cala-stages" data-testid="params-run">
            <section class="cala-setup-step cala-setup-step--discover">
              <h3>
                Discover
                <svg viewBox="0 0 84 30" aria-hidden="true">
                  <g stroke-dasharray="3 2">
                    <circle cx="16" cy="15" r="11" />
                    <circle cx="43" cy="10" r="7" />
                    <circle cx="66" cy="19" r="9" />
                  </g>
                  <g fill="currentColor">
                    <circle cx="16" cy="15" r="3" />
                    <circle cx="43" cy="10" r="2" />
                    <circle cx="66" cy="19" r="3" />
                  </g>
                </svg>
              </h3>

              {form('run', 'params-discover', 'discover')}
              <Show when={!props.pipeline.discover() && !hasSeed()}>
                <p class="cala-no-cells" role="status">
                  No starting footprints. Turn on Find new cells to detect cells.
                </p>
              </Show>
              <Show when={!props.live && props.seeds}>
                {(source) => (
                  <SheetSlot id="seed" title="Starting footprints">
                    <SeedPicker pipeline={props.pipeline} source={source()} />
                  </SheetSlot>
                )}
              </Show>
            </section>
            <svg class="cala-flow-arrow" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M2 12h19m-7-7 7 7-7 7" />
            </svg>
            <section
              class="cala-setup-step cala-setup-step--settle"
              data-off={!props.stages.finalSettle}
            >
              <h3>
                Final settle
                <svg viewBox="0 0 84 30" aria-hidden="true">
                  <g fill="currentColor" fill-opacity=".16">
                    <path d="M4 16C0 4 22 0 26 11S19 28 12 26Q5 24 4 16ZM36 9C35 1 52 1 51 11S37 19 36 9ZM57 17Q63 4 73 12T70 28Q53 28 57 17Z" />
                    <circle cx="16" cy="15" r="6" />
                    <circle cx="43" cy="10" r="4" />
                    <circle cx="66" cy="19" r="5" />
                  </g>
                </svg>
              </h3>
              <Show when={props.stages.finalSettle} fallback={<p>Skipped for this run.</p>}>
                {form('run', 'params-settle', 'settle')}
                <Meter
                  label="Fraction of Final settle"
                  class="cala-pass"
                  min={0}
                  max={1}
                  tone="settle"
                  value={FINAL_SETTLE_LEVELS[props.pipeline.finalSettleLevel()].fraction}
                  format={(v) => Math.round(v * 100) + '%'}
                />
                <span class="cala-help">
                  {FINAL_SETTLE_LEVELS[props.pipeline.finalSettleLevel()].help}
                </span>
              </Show>
            </section>
            <svg class="cala-flow-arrow" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M2 12h19m-7-7 7 7-7 7" />
            </svg>
            <section
              class="cala-setup-step cala-setup-step--extract"
              data-off={!props.stages.extract}
            >
              <h3>
                Extract
                <svg viewBox="0 0 84 30" aria-hidden="true">
                  <path d="M0 10h7l3-8 3 6 6 2h25l3-6 4 5 7 1h22M0 19h21l4-11 3 7 6 4h30l3-8 4 6 5 2h5M0 28h12l4-6 4 5 10 1h16l3-9 4 6 5 3h23" />
                </svg>
              </h3>
              <Show when={!props.live}>{form('run', 'params-extract', 'extract')}</Show>
              <p>
                {props.live
                  ? props.stages.extract
                    ? 'Solve traces from saved factors when the stream ends.'
                    : 'Keep the live traces.'
                  : props.stages.extract
                    ? 'Full traces from the first frame using the final footprints.'
                    : 'Keep traces from Discover.'}
              </p>
            </section>
          </div>
        </SettingsSection>
        <SettingsSection
          class="cala-optics"
          wide
          title="Microscope and cell size"
          summary="How large a cell is in the recording's pixels."
          changed={changed().scope}
        >
          <div class="cala-optics__preview">
            <ScopePresetPicker pipeline={props.pipeline} />
            <FootprintGauge pipeline={props.pipeline} frameWidth={props.frameWidth} />
          </div>
          <div class="cala-optics__fields">
            <SpatialBinningField pipeline={props.pipeline} frameWidth={props.frameWidth} />
            {form('scope', 'params-scope')}
          </div>
        </SettingsSection>
      </div>
      <SettingsSection
        title="Advanced"
        summary={
          props.live ? 'Detection and merging' : 'Speed, repeatability, detection and merging'
        }
        changed={changed().advanced + (props.live ? 0 : changed().speed)}
        collapsible
        testid="params-advanced"
      >
        <Show when={!props.live}>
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
        </Show>
        {form('advanced', 'params-advanced-form')}
      </SettingsSection>
    </section>
  );
}
