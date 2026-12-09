/**
 * The run's settings. The setup page (`SetupSettings`) edits them before Run: one schema-rendered
 * form per section (`SettingsForm`), the footprint the cell size gives (`FootprintGauge`), the
 * microscope preset and config files. The Run tab shows
 * what the run started with, read-only (`SettingsSummary`): one line of chips that opens to each
 * value asked for and where it came from.
 */
import { createSignal, For, Show, type JSX } from 'solid-js';
import {
  Badge,
  formatParam,
  Icon,
  ParamForm,
  RangeBar,
  SegmentedControl,
  type ParamFieldExtras,
} from '@calab/ui';
import { getAt, layerEntries, schemaFields, type ParamField } from '@calab/core';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { FINAL_SETTLE_LEVELS, type FinalSettleLevel } from '../lib/settle.ts';
import {
  LOOKBACK_LEVELS,
  lookbackLevelLabel,
  lookbackLevelParams,
  type LookbackLevel,
} from '../lib/lookback-level.ts';
import { appliesText, type SettingsContext } from './DiscoverSettings.tsx';
import {
  isRefusal,
  PARAMS_SCHEMA,
  readConfigFile,
  type ConfigRefusal,
} from '../lib/config-file.ts';
import { mergeLayers, NOT_APPLIED, type ParamsLayer } from '../lib/run-params.ts';
import { SET_AT_START, sheetShows } from '../lib/sheet-fields.ts';
import { FPS_OVERRIDE_POINTER, sectionOfBlock, type SetupSection } from '../lib/setup-view.ts';
import { assumedPreset, SCOPE_PRESETS, scopePreset } from '../params/presets.ts';
import { assumedScopeLabel, diameterPlan, layerIssue, pixelScale } from '../lib/param-layers.ts';
import type { CalaParams } from '../params/cala-params.d.ts';

/**
 * Why a loaded file's value at `ptr` is not used: a setting of the app sets it at each start
 * (`setAtStart`), or the app does not apply it (`notApplied`). Null: it is used.
 */
const notUsed = (ptr: string): { setAtStart: string } | { notApplied: string } | null => {
  if (SET_AT_START[ptr]) return { setAtStart: SET_AT_START[ptr] };
  const why = Object.entries(NOT_APPLIED).find(([p]) => ptr === p || ptr.startsWith(`${p}/`));
  return why ? { notApplied: why[1] } : null;
};

const EMPTY_OPTICS = {
  sensor_pixel_um: null,
  magnification: null,
  binning: null,
  sensor_width_px: null,
};

export interface RunSettingsProps {
  pipeline: PipelineStore;
  context: SettingsContext;
  /** Extract is running: Find new cells cannot change under it. */
  extractRunning?: boolean;
  /** Width of the recording's frames, px (0: none open); the optics' binning may follow it. */
  frameWidth: number;
  /** Saving the sheet's values into the open project (absent: no project). */
  projectParams?: ProjectParams;
}

export interface SettingsFormProps extends RunSettingsProps {
  /** The fields rendered: a section of the main level (`sectionOfBlock`), or the advanced level. */
  section: SetupSection | 'advanced';
  /** A field starts or stops holding text that is not a valid value (`ParamForm.onInvalid`). */
  onInvalid?: (pointer: string, message: string | null) => void;
  testid: string;
}

/** Saving the sheet's values into the project file (`docs/projects.md`, "Settings layers"). */
export interface ProjectParams {
  /** The values can be saved (a project is open and can be changed). */
  canSave: () => boolean;
  /** The session "This session only" saves to (null: the run has several streams). */
  session: () => string | null;
  /** Save `layer` as project defaults, or as the session's own values. */
  save: (scope: 'project' | 'stream', layer: ParamsLayer) => Promise<boolean>;
}

const GROUP_TITLES = { scales: 'Cell size', optics: 'Microscope', stages: 'Stages' };
const GROUP_ORDER = ['scales', 'optics', 'lookback', 'settle', 'stages'];
const DIAMETER_PX = '/scales/cell_diameter_px';
const SPREAD = '/scales/footprint_spread';

const px1 = (v: number): string => (Math.round(v * 10) / 10).toString();
const whole = (v: number): string => Math.round(v).toString();

const FIELDS = new Map(schemaFields(PARAMS_SCHEMA).map((f) => [f.pointer, f]));

const LOOKBACK_ENABLED = '/lookback/enabled';
const LOOKBACK_RATE = '/lookback/rate';
const LOOKBACK_LEVEL_KEYS = Object.keys(LOOKBACK_LEVELS) as LookbackLevel[];

/**
 * The fields of one section of the setup page, rendered from the schema. Every field the sheet
 * shows (`sheetShows`) is in exactly one section.
 */
export function SettingsForm(props: SettingsFormProps): JSX.Element {
  const s = () => props.pipeline;
  const params = () => s().params;
  const blocked = () => (props.context === 'setup' ? null : s().lookbackBlocked());
  const lookbackOn = () => s().lookback() && blocked() === null;
  /** Why the Look-back level cannot be changed (null: it can). */
  const lookbackFixed = () => s().lookbackForcedOff() ?? blocked();
  const running = () =>
    props.context !== 'setup' &&
    (s().status() === 'running' || s().status() === 'paused' || s().status() === 'starting');
  /** The run in progress started with another Look-back level than the one chosen now. */
  const lookbackPending = () =>
    running() &&
    (s().runLookbackLevel() !== s().lookbackLevel() ||
      s().runLookbackRate() !== s().lookbackRate() ||
      s().runLookbackEnabled() !== s().lookback());
  /** The Look-back level's field: one level of `LOOKBACK_LEVELS`, written as `enabled` and `rate`. */
  const lookbackPicker = (f: ParamField): JSX.Element => (
    <>
      <span class="param-form__label">{f.title}</span>
      <SegmentedControl
        size="sm"
        aria-label={f.title}
        testid="lookback-level"
        value={s().lookbackLevel()}
        options={LOOKBACK_LEVEL_KEYS.map((k) => ({
          value: k,
          label: LOOKBACK_LEVELS[k].label,
          title: LOOKBACK_LEVELS[k].help,
          disabled: lookbackFixed() !== null,
          testid: `lookback-level-${k}`,
        }))}
        onChange={(k) => {
          const p = lookbackLevelParams(k as LookbackLevel);
          params().set(LOOKBACK_ENABLED, p.enabled);
          params().set(LOOKBACK_RATE, p.rate);
        }}
      />
    </>
  );
  /**
   * The level's source: `enabled`'s, or the rate's when only the rate is asked for; none while
   * `?lookback=0` holds it (its note says so).
   */
  const fieldSource = (ptr: string): ReturnType<PipelineStore['params']['source']> => {
    if (ptr === LOOKBACK_ENABLED && s().lookbackForcedOff() !== null) return 'default';
    const src = params().source(ptr);
    return ptr === LOOKBACK_ENABLED && src === 'default' ? params().source(LOOKBACK_RATE) : src;
  };
  const fieldReset = (ptr: string): void => {
    params().reset(ptr);
    if (ptr === LOOKBACK_ENABLED) params().reset(LOOKBACK_RATE);
  };
  const applies = () => appliesText(props.context);
  const plan = () => params().diameter(props.frameWidth);
  /** The run in progress started with another level than the one chosen now. */
  const pending = () =>
    running() && s().lookbackRun() && s().runFinalSettleLevel() !== s().finalSettleLevel();

  const value = (ptr: string): unknown => params().value(ptr);

  /** The footprint the run uses, shown under the cell body and spread (`diameterPlan`). */
  const footprintNote = (): JSX.Element => {
    const d = plan();
    const issue = d.issues[0];
    return (
      <span data-testid="footprint-readout" data-source={d.source}>
        <Show when={issue} fallback={<>Footprint ≈ </>}>
          <span class="cala-sheet__issue">{issue?.message}</span>{' '}
        </Show>
        <b>{px1(d.px)} px</b>
        <Show when={d.um !== null}> ({whole(d.um!)} µm)</Show>
        {d.source === 'px'
          ? ', set in pixels (Advanced): the cell body and spread are not used.'
          : d.source === 'assumed'
            ? ` at ${d.umPerPx!.toPrecision(3)} µm per pixel, assuming a ${assumedScopeLabel()}${
                d.partialOptics
                  ? ' (the optics need both the sensor pixel size and the magnification)'
                  : ''
              }.`
            : ` at ${d.umPerPx!.toPrecision(3)} µm per pixel${
                d.binningPending
                  ? ' (binning 1 until a recording gives the frame width)'
                  : d.binningNote
                    ? ` (${d.binningNote})`
                    : ''
              }.`}
        <Show when={d.sensorMismatch}>
          {' '}
          <span class="cala-sheet__issue" data-testid="footprint-sensor-mismatch">
            {d.sensorMismatch}
          </span>
        </Show>
      </span>
    );
  };

  const extras = (f: ParamField): ParamFieldExtras | undefined => {
    switch (f.pointer) {
      case LOOKBACK_ENABLED:
        return {
          disabled: lookbackFixed(),
          note: (
            <Show
              when={s().lookbackForcedOff()}
              fallback={
                <Show
                  when={s().lookback() ? blocked() : null}
                  fallback={
                    <>
                      <span data-testid="lookback-level-help">
                        {s().lookbackLevel() !== 'custom'
                          ? LOOKBACK_LEVELS[s().lookbackLevel() as LookbackLevel].help
                          : s().lookback()
                            ? `${s().lookbackRate()} look-back frames per Discover frame, as asked for (no level has this rate).`
                            : 'No look-back and no Final settle, as asked for (lookback.enabled off).'}
                      </span>
                      <Show when={lookbackPending()}>
                        {' '}
                        <span data-testid="lookback-level-pending" title={applies()}>
                          this run:{' '}
                          {lookbackLevelLabel(
                            s().runLookbackLevel(),
                            s().runLookbackRate(),
                            s().runLookbackEnabled(),
                          )}
                          {props.context === 'separate' ? ', next session: ' : ', next start: '}
                          {lookbackLevelLabel(
                            s().lookbackLevel(),
                            s().lookbackRate(),
                            s().lookback(),
                          )}
                        </span>
                      </Show>
                    </>
                  }
                >
                  {(why) => (
                    <span data-testid="lookback-note">
                      Look-back off: {why()} Footprints get no refinement after Discover.
                    </span>
                  )}
                </Show>
              }
            >
              {(why) => <span data-testid="lookback-note">{why()}</span>}
            </Show>
          ),
        };
      case '/settle/final/level':
        return {
          testid: 'final-settle-level',
          disabled: lookbackOn() ? null : 'Needs Look-back.',
          note: (
            <Show when={pending()}>
              <span data-testid="final-settle-pending" title={applies()}>
                this run: {FINAL_SETTLE_LEVELS[s().runFinalSettleLevel() as FinalSettleLevel].label}
                {props.context === 'separate' ? ', next session: ' : ', next start: '}
                {FINAL_SETTLE_LEVELS[s().finalSettleLevel()].label}
              </span>
            </Show>
          ),
        };
      case '/stages/extract':
        return {
          testid: 'extract-after-discover',
          note: (
            <Show when={!s().params.value('/stages/extract')}>
              <span data-testid="discover-only-note">
                Discover only: the run writes the footprints with the traces Discover solved as it
                read, and no Extract.
              </span>
            </Show>
          ),
        };
      case '/stages/find_new_cells':
        return {
          testid: 'run-more-settings',
          disabled: props.extractRunning === true ? 'Extract is running.' : null,
        };
      case SPREAD:
        return { testid: 'footprint-spread', note: footprintNote() };
      case '/scales/cell_body_diameter_um':
        return { testid: 'cell-body-diameter' };
      case DIAMETER_PX: {
        const d = plan();
        return {
          testid: 'cell-diameter-px',
          note:
            d.source === 'px' ? undefined : (
              <span>
                Empty: {px1(d.px)} px from the cell body and spread
                {d.source === 'assumed' ? ` (assuming a ${assumedScopeLabel()}).` : '.'}
              </span>
            ),
        };
      }
      default:
        return undefined;
    }
  };

  /** The badge's tooltip: the source, and the preset's value when an edit sits over one. */
  const sourceTitle = (ptr: string, tag: string): string => {
    const pr = tag === 'ui' ? params().preset() : null;
    const pv = pr ? getAt(pr.layer, ptr) : undefined;
    const f = FIELDS.get(ptr);
    return pr && pv !== undefined && f
      ? `Set here, over the ${pr.label} preset's ${formatParam(f, pv)}`
      : sourceText(tag);
  };

  return (
    <ParamForm
      schema={PARAMS_SCHEMA}
      level={props.section === 'advanced' ? 'advanced' : 'main'}
      value={value}
      source={fieldSource}
      sourceTitle={sourceTitle}
      onChange={(ptr, v) => params().set(ptr, v)}
      onReset={fieldReset}
      onInvalid={(ptr, m) => props.onInvalid?.(ptr, m)}
      include={(f) =>
        sheetShows(f, lookbackOn()) &&
        (props.section === 'advanced' || sectionOfBlock(f.block) === props.section)
      }
      groupTitles={GROUP_TITLES}
      groupOrder={GROUP_ORDER}
      flat={props.section === 'run'}
      extras={extras}
      widgets={{ [LOOKBACK_ENABLED]: lookbackPicker }}
      testid={props.testid}
    />
  );
}

const PX_FIELD = FIELDS.get(DIAMETER_PX);
/** The footprint diameter's declared range, px (the schema's). */
const PX_RANGE = { min: PX_FIELD?.minimum ?? 4, max: PX_FIELD?.maximum ?? 64 };

/**
 * The footprint diameter the run will use, as a figure on the schema's range, with how it is
 * found: the cell body × the spread through the optics, a value set in pixels, or the default
 * when the microscope is not set (said so, never shown as measured).
 */
export function FootprintGauge(props: {
  pipeline: PipelineStore;
  frameWidth: number;
}): JSX.Element {
  const params = () => props.pipeline.params;
  const d = () => params().diameter(props.frameWidth);
  const num = (ptr: string) => Number(params().value(ptr));
  return (
    <div
      class="cala-fpgauge"
      classList={{ 'cala-fpgauge--bad': d().issues.length > 0 }}
      data-testid="footprint-gauge"
      data-source={d().source}
    >
      <div class="cala-fpgauge__figure">
        <span class="cala-fpgauge__label">Footprint</span>
        <span class="cala-fpgauge__value">
          {px1(d().px)} <small>px</small>
        </span>
        <Show when={d().um !== null}>
          <span class="cala-fpgauge__um">{whole(d().um!)} µm at the sample</span>
        </Show>
      </div>
      <div class="cala-fpgauge__scale">
        <RangeBar
          lo={d().px}
          hi={d().px}
          mark={d().px}
          min={PX_RANGE.min}
          max={PX_RANGE.max}
          tone={d().issues.length > 0 ? 'critical' : 'neutral'}
          label="Footprint diameter"
          format={(v) => `${px1(v)} px`}
        />
        <div class="cala-fpgauge__ends" aria-hidden="true">
          <span>{PX_RANGE.min} px</span>
          <span>{PX_RANGE.max} px</span>
        </div>
      </div>
      <div class="cala-fpgauge__how">
        {d().source === 'px' ? (
          'Set in pixels (Advanced)'
        ) : (
          <>
            <b>{num('/scales/cell_body_diameter_um')} µm</b> body × <b>{num(SPREAD)}</b> spread ÷{' '}
            <b>{d().umPerPx!.toPrecision(3)} µm/px</b>
            {d().binningPending
              ? ' (binning 1 until a recording gives the frame width)'
              : d().binningNote
                ? ` (${d().binningNote})`
                : ''}
            <Show when={d().source === 'assumed'}>
              {' '}
              <Badge
                tone="warning"
                title={
                  d().sensorMismatch ??
                  'No microscope is named by the recording or set here: this one sizes the footprint.'
                }
              >
                {d().sensorMismatch ? 'Check: ' : 'Assumed: '}
                {assumedScopeLabel()}
              </Badge>
            </Show>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The frame rate override (`time.fps_override`), rendered from the schema under the setup page's
 * Frame rate tile for every recording: it replaces the files' rate, and a recording whose files
 * record none needs it before Run (marked while it is empty).
 */
export function FpsOverrideField(props: {
  pipeline: PipelineStore;
  /** A recording in the project has no frame rate of its own: marked until the override is set. */
  missing: boolean;
  /** The project is a live stream: its source reports the rate when it connects. */
  live?: boolean;
  onInvalid?: (pointer: string, message: string | null) => void;
}): JSX.Element {
  const params = () => props.pipeline.params;
  const needed = () => props.missing && params().value(FPS_OVERRIDE_POINTER) == null;
  return (
    <section
      class="cala-setup__fps-override"
      classList={{ 'cala-setup__fps-override--needed': needed() }}
      aria-label="Frame rate override"
      data-testid="fps-override"
    >
      <ParamForm
        schema={PARAMS_SCHEMA}
        level="advanced"
        value={(ptr) => params().value(ptr)}
        source={(ptr) => params().source(ptr)}
        onChange={(ptr, v) => params().set(ptr, v)}
        onReset={(ptr) => params().reset(ptr)}
        onInvalid={(ptr, m) => props.onInvalid?.(ptr, m)}
        include={(f) => f.pointer === FPS_OVERRIDE_POINTER}
        groupTitles={{ time: 'Frame rate' }}
        extras={(f) =>
          f.pointer === FPS_OVERRIDE_POINTER
            ? {
                testid: 'fps-override-input',
                note: props.missing
                  ? "The files don't record the frame rate: set the rate the recording was made at."
                  : props.live
                    ? 'Only needed when the live source reports no frame rate; used instead of its rate when set.'
                    : 'Used instead of the frame rate the files record.',
              }
            : undefined
        }
        flat
      />
    </section>
  );
}

const REPEATABLE = '/compute/repeatable';

/**
 * Repeatable (`compute.repeatable`, off by default), rendered from the schema under the Speed
 * block: saved and loaded with config files and project defaults like every other field.
 */
export function RepeatableField(props: { pipeline: PipelineStore; live?: boolean }): JSX.Element {
  const params = () => props.pipeline.params;
  return (
    <section class="cala-sheet__slot" aria-label="Repeatable runs" data-slot="repeatable">
      <ParamForm
        schema={PARAMS_SCHEMA}
        level="main"
        value={(ptr) => params().value(ptr)}
        source={(ptr) => params().source(ptr)}
        onChange={(ptr, v) => params().set(ptr, v)}
        onReset={(ptr) => params().reset(ptr)}
        include={(f) => f.pointer === REPEATABLE}
        groupTitles={{ compute: 'Repeatable runs' }}
        extras={(f) =>
          f.pointer === REPEATABLE
            ? {
                testid: 'repeatable-toggle',
                disabled: props.live ? 'A live stream is never repeatable.' : null,
                note: (
                  <span data-testid="repeatable-note">
                    Identical results run to run at a target speed. The Final settle can be
                    noticeably slower on long recordings. No effect at Max or on a live stream.
                  </span>
                ),
              }
            : undefined
        }
        testid="params-repeatable"
      />
    </section>
  );
}

const SPATIAL_BINNING = '/input/spatial_binning';

/**
 * Why 2 × 2 spatial binning cannot run on a recording saved `frameWidth` px wide with the
 * request's other settings (null: it can): the engine's refusal of the binned scales (footprint
 * diameter, point-spread σ, background ring), as `resolve` gives it.
 */
export function spatialBinningRefusal(requested: ParamsLayer, frameWidth: number): string | null {
  const at2 = mergeLayers(requested, { input: { spatial_binning: 2 } } as ParamsLayer);
  const d = diameterPlan(at2, frameWidth);
  return (d.issues[0] ?? layerIssue(at2, frameWidth))?.message ?? null;
}

/**
 * Spatial binning (`input.spatial_binning`): Off or 2 × 2. 2 × 2 is offered when the binned
 * scales stay in the engine's range (`spatialBinningRefusal`); a request already at 2 × 2 keeps
 * the control so it can go back to Off.
 */
export function SpatialBinningField(props: {
  pipeline: PipelineStore;
  frameWidth: number;
}): JSX.Element {
  const params = () => props.pipeline.params;
  const on = () => params().value(SPATIAL_BINNING) === 2;
  const refusal = () => spatialBinningRefusal(params().requested(), props.frameWidth);
  const d = () => params().diameter(props.frameWidth);
  return (
    <section class="cala-sheet__slot" aria-label="Spatial binning" data-slot="spatial-binning">
      <ParamForm
        schema={PARAMS_SCHEMA}
        level="main"
        value={(ptr) => params().value(ptr)}
        source={(ptr) => params().source(ptr)}
        onChange={(ptr, v) => params().set(ptr, v)}
        onReset={(ptr) => params().reset(ptr)}
        include={(f) => f.pointer === SPATIAL_BINNING}
        groupTitles={{ input: 'Spatial binning' }}
        extras={(f) =>
          f.pointer === SPATIAL_BINNING
            ? {
                testid: 'spatial-binning',
                disabled:
                  !on() && refusal() !== null ? `Not for this recording: ${refusal()}` : null,
                note: (
                  <span data-testid="spatial-binning-note">
                    {on() && refusal() !== null
                      ? `Too coarse for this recording: ${refusal()}`
                      : on()
                        ? `Every stage reads the frames averaged 2 × 2: about 4× fewer pixels, faster and lighter. Footprints and exports are on the binned grid${
                            d().umPerPx !== null
                              ? ` (${d().umPerPx!.toPrecision(3)} µm per pixel)`
                              : ''
                          }.`
                        : 'Average 2 × 2 pixels before every stage, for speed and memory.'}
                  </span>
                ),
              }
            : undefined
        }
        testid="params-spatial-binning"
      />
    </section>
  );
}

/** The label of preset `id` (the id itself when no preset has it). */
function presetLabel(id: string): string {
  return scopePreset(id)?.label ?? id;
}

/**
 * The microscope preset: picking one fills the optics and the cell body diameter (each stays
 * editable); the run file records those values' source as `preset:<id>`. With none picked, the
 * microscope the recording names fills them (`detected:<id>`), unless the optics are set some
 * other way; with neither, Miniscope V4 is assumed, and the page says so.
 */
export function ScopePresetPicker(props: { pipeline: PipelineStore }): JSX.Element {
  const params = () => props.pipeline.params;
  const current = () => params().preset();
  const detected = () => params().detectedInForce();
  /** No preset, no detection and no optics from any layer: the assumed microscope sizes cells. */
  const assumed = () => {
    if (current() !== null || detected() !== null) return false;
    const o = params().requested().optics ?? {};
    return pixelScale({ ...EMPTY_OPTICS, ...o } as CalaParams['optics'], 0).assumed;
  };
  const noneLabel = () => {
    const d = detected();
    if (d) return `Detected: ${d.preset.label}`;
    if (assumed()) return `Not identified: assuming ${assumedScopeLabel()}`;
    return 'None: give the optics below';
  };
  return (
    <div class="cala-sheet__preset" data-testid="scope-preset-row">
      <label class="cala-sheet__preset-label">
        <span>Microscope</span>
        <select
          class="param-form__select"
          data-testid="scope-preset"
          value={current()?.id ?? ''}
          onChange={(e) => params().pickPreset(scopePreset(e.currentTarget.value) ?? null)}
        >
          <option value="">{noneLabel()}</option>
          <For each={SCOPE_PRESETS}>{(p) => <option value={p.id}>{p.label}</option>}</For>
        </select>
      </label>
      <Show when={current()}>
        {(p) => (
          <p class="cala-sheet__preset-note" data-testid="scope-preset-note">
            {p().description} Every value stays editable.
          </p>
        )}
      </Show>
      <Show when={current() === null ? detected() : null}>
        {(d) => (
          <p
            class="cala-sheet__preset-note"
            data-testid="scope-detected-note"
            data-scope={d().preset.id}
          >
            Detected {d().preset.label} from the recording ({d().evidence}). Change it if this is
            wrong.
          </p>
        )}
      </Show>
      <Show when={assumed()}>
        <p
          class="cala-sheet__preset-note cala-sheet__preset-note--assumed"
          data-testid="scope-assumed-note"
          data-scope={assumedPreset().id}
        >
          Microscope not identified — assuming {assumedScopeLabel()}. Change it if this is wrong.
        </p>
      </Show>
    </div>
  );
}

/**
 * Load config / Save config, the loaded file, and what Load found in it; with a project, Save as
 * project defaults (or for this session only).
 */
export function ConfigBar(props: {
  pipeline: PipelineStore;
  projectParams?: ProjectParams;
}): JSX.Element {
  const params = () => props.pipeline.params;
  const [refusal, setRefusal] = createSignal<ConfigRefusal | null>(null);
  /** The run file or export loaded last, to load again with or without the data's values. */
  const [lastFile, setLastFile] = createSignal<File | null>(null);
  const [pin, setPin] = createSignal(false);
  const [sessionOnly, setSessionOnly] = createSignal(false);
  let input: HTMLInputElement | undefined;
  const load = async (file: File, pinDerived = false) => {
    const r = await readConfigFile(file, { pinDerived });
    if (isRefusal(r)) {
      setRefusal({ ...r, message: `${file.name}: ${r.message}` });
      return;
    }
    setRefusal(null);
    setLastFile(r.derived ? file : null);
    setPin(pinDerived);
    params().load(r);
  };
  const edits = () => Object.keys(params().edits()).length;
  const pp = () => props.projectParams;
  const saveToProject = async () => {
    const p = pp();
    if (!p) return;
    const scope = sessionOnly() && p.session() !== null ? 'stream' : 'project';
    if (await p.save(scope, params().edits())) params().dropEdits();
  };
  const save = () => {
    const blob = new Blob([params().saveText()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'cala-config.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 0);
  };
  const count = () => Object.keys(params().sources()).length;
  /** The loaded file's values that the app's own settings replace at each start. */
  const appSet = () => {
    const f = params().file();
    if (!f) return [];
    return [...layerEntries(PARAMS_SCHEMA, f.layer).keys()]
      .map((ptr) => ({ ptr, why: notUsed(ptr) }))
      .filter((a) => a.why !== null);
  };
  return (
    <div class="cala-sheet__config" data-testid="config-bar">
      <div class="cala-sheet__config-row">
        <button
          type="button"
          class="btn-secondary btn-small"
          data-testid="config-load"
          title="Load settings from a config file (calab-config JSON), a run file (calab-run.json) or a past export (.npz): what that run asked for."
          onClick={() => input?.click()}
        >
          Load config…
        </button>
        <input
          ref={input}
          type="file"
          accept=".json,.npz,application/json"
          hidden
          data-testid="config-load-input"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (f) void load(f);
          }}
        />
        <button
          type="button"
          class="btn-secondary btn-small"
          data-testid="config-save"
          title="Save the values set here (not the defaults) as a config file."
          onClick={save}
        >
          Save config…
        </button>
        <Show when={params().file()}>
          {(f) => (
            <span class="cala-sheet__config-file" data-testid="config-file">
              {f().name}
              <button
                type="button"
                class="cala-sheet__config-clear"
                title="Back to the defaults: forget the file and every value set here."
                onClick={() => {
                  setRefusal(null);
                  params().clear();
                }}
              >
                Clear
              </button>
            </span>
          )}
        </Show>
        <span class="cala-sheet__config-count" data-testid="config-count">
          {count() === 0 ? 'All defaults' : `${count()} set`}
        </span>
      </div>
      <Show when={lastFile() && params().file()?.derived}>
        {(derived) => (
          <div class="cala-sheet__config-row">
            <label
              class="param-form__check"
              title="Off: the run measures these again from its own data. On: they are set to the values the loaded run measured (an exact repeat)."
            >
              <input
                type="checkbox"
                data-testid="config-pin-derived"
                checked={pin()}
                onChange={(e) => void load(lastFile()!, e.currentTarget.checked)}
              />
              Also pin what the data set ({Object.keys(derived()).join(', ')})
            </label>
          </div>
        )}
      </Show>
      <Show when={pp()?.canSave()}>
        <div class="cala-sheet__config-row">
          <button
            type="button"
            class="btn-secondary btn-small"
            data-testid="config-save-defaults"
            disabled={edits() === 0}
            title={
              sessionOnly()
                ? "Save the values set here (and the loaded file's) as this session's own: they apply to its runs only."
                : "Save the values set here (and the loaded file's) as the project's defaults: every run of the project starts from them."
            }
            onClick={() => void saveToProject()}
          >
            {sessionOnly() ? 'Save for this session' : 'Save as project defaults'}
          </button>
          <Show when={pp()!.session() !== null}>
            <label class="param-form__check">
              <input
                type="checkbox"
                data-testid="config-session-only"
                checked={sessionOnly()}
                onChange={(e) => setSessionOnly(e.currentTarget.checked)}
              />
              This session only
            </label>
          </Show>
        </div>
      </Show>
      <Show when={appSet().length > 0}>
        <ul class="cala-sheet__config-warn" data-testid="config-app-set" role="status">
          <For each={appSet()}>
            {(a) => (
              <li>
                <Icon name="warning" size={12} /> <code>{a.ptr}</code>{' '}
                {a.why && 'setAtStart' in a.why
                  ? `is set by ${a.why.setAtStart} at each start; the file's value is not used.`
                  : `is not applied by the app (${a.why?.notApplied}); the file's value is not used.`}
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={params().unknown().length > 0}>
        <ul class="cala-sheet__config-warn" data-testid="config-warnings" role="status">
          <For each={params().unknown()}>
            {(u) => (
              <li>
                <Icon name="warning" size={12} /> <code>{u.pointer}</code> is not a setting
                {u.suggestion ? (
                  <>
                    {' '}
                    (did you mean <code>{u.suggestion}</code>?)
                  </>
                ) : null}
                ; kept in the file, not used.
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={refusal()}>
        {(r) => (
          <div class="cala-sheet__config-error" data-testid="config-error" role="alert">
            <Icon name="cross" size={12} /> {r().message}
            <For each={r().errors}>
              {(e) => (
                <div>
                  <code>{e.pointer}</code> {e.message}
                </div>
              )}
            </For>
          </div>
        )}
      </Show>
    </div>
  );
}

/**
 * A labelled mount point on the setup page for one more pre-run choice. It is in the DOM
 * (hidden) until it gets content, so the sheet's order and spacing do not depend on it.
 */
export function SheetSlot(props: {
  id: string;
  title: string;
  children?: JSX.Element;
}): JSX.Element {
  const filled = () => props.children !== undefined && props.children !== null;
  return (
    <section
      class="cala-sheet__slot"
      data-slot={props.id}
      data-testid={`prerun-slot-${props.id}`}
      aria-label={props.title}
      hidden={!filled()}
    >
      <h4 class="cala-sheet__slot-title">{props.title}</h4>
      {props.children}
    </section>
  );
}

/** Where a requested value came from, for a chip's tooltip. */
export function sourceText(src: string): string {
  if (src.startsWith('file:')) return `From ${src.slice(5)}`;
  if (src.startsWith('preset:')) return `From the microscope preset ${presetLabel(src.slice(7))}`;
  if (src.startsWith('detected:'))
    return `From the microscope the recording names: ${presetLabel(src.slice(9))}`;
  if (src === 'project') return "From the project's defaults";
  if (src === 'seed') return "The seed run's cell diameter";
  if (src === 'step') return 'From the plan step';
  if (src === 'stream') return "This session's own value";
  return 'Set on the setup page';
}

/** The fields the summary line names with chips of its own. */
const SUMMARY_OWN = new Set([
  '/lookback/enabled',
  '/lookback/rate',
  '/settle/final/level',
  '/stages/extract',
  '/stages/find_new_cells',
]);

/**
 * The settings the run started with, read-only: chips on one line (one per further value it
 * asked for), opening to each asked-for value with its source. They are changed on the setup
 * page (`onChangeSettings`); only Find new cells applies to the running pipeline at once.
 */
export function SettingsSummary(
  props: RunSettingsProps & {
    /** A live stream: its Extract (if any) is the factor run's, so no Extract chip. */
    live?: boolean;
    /** Back to the setup page with these settings, to change them and run again. */
    onChangeSettings?: () => void;
    /** Start opened (the chips line still folds it). */
    open?: boolean;
  },
): JSX.Element {
  const s = () => props.pipeline;
  const lookbackOn = () => s().lookbackRun();
  const lookbackLevelText = () =>
    lookbackLevelLabel(s().runLookbackLevel(), s().runLookbackRate(), s().runLookbackEnabled());
  const level = () =>
    FINAL_SETTLE_LEVELS[s().runFinalSettleLevel() as FinalSettleLevel]?.label ?? '';
  const fields = new Map(schemaFields(PARAMS_SCHEMA).map((f) => [f.pointer, f]));
  /** Every value the run asked for (not a default), with where it came from. */
  const asked = () => {
    const r = s().runRequest();
    if (!r) return [];
    return Object.keys(r.sources)
      .filter((ptr) => fields.has(ptr))
      .map((ptr) => {
        const f = fields.get(ptr)!;
        return {
          ptr,
          own: SUMMARY_OWN.has(ptr),
          title: f.title,
          value: formatParam(f, getAt(r.requested, ptr)),
          source: sourceText(r.sources[ptr]),
        };
      });
  };
  return (
    <details
      class="cala-run__section cala-run__summary"
      aria-label="Settings used"
      data-testid="run-settings"
      open={props.open}
    >
      <summary class="cala-run__summary-line" data-testid="settings-summary">
        <span class="cala-run__summary-name">Settings used</span>
        <Badge tone="neutral" testid="settings-chip-lookback">
          Look-back {lookbackOn() ? lookbackLevelText() : 'off'}
        </Badge>
        <Show when={lookbackOn()}>
          <Badge tone="neutral">Final settle {level()}</Badge>
        </Show>
        <Show when={!props.live}>
          <Badge tone="neutral" testid="settings-chip-extract">
            {s().extractRun() ? 'Extract after Discover' : 'Discover only'}
          </Badge>
        </Show>
        <Show when={!s().discover()}>
          <Badge tone="neutral">No new cells</Badge>
        </Show>
        <For each={asked().filter((a) => !a.own)}>
          {(c) => (
            <span class="cala-run__summary-param" title={c.source}>
              <Badge tone="neutral" testid="settings-chip-param">
                {c.title} {c.value}
              </Badge>
            </span>
          )}
        </For>
      </summary>
      <div class="cala-run__summary-body" data-testid="settings-used">
        <Show
          when={asked().length > 0}
          fallback={<p class="cala-muted">Every setting at its default.</p>}
        >
          <dl class="cala-run__used">
            <For each={asked()}>
              {(a) => (
                <div class="cala-run__used-row" data-testid="settings-used-row" data-ptr={a.ptr}>
                  <dt>{a.title}</dt>
                  <dd>
                    {a.value} <span class="cala-muted">({a.source})</span>
                  </dd>
                </div>
              )}
            </For>
          </dl>
        </Show>
        <div class="cala-run__footer">
          <label
            class="cala-check"
            title={
              props.extractRunning
                ? 'Extract is running.'
                : 'Applies to the running Discover at once: off, no new cells are added.'
            }
          >
            <input
              type="checkbox"
              data-testid="run-more-settings"
              disabled={props.extractRunning === true}
              checked={s().discover()}
              onChange={(e) => s().setDiscover(e.currentTarget.checked)}
            />
            Find new cells
          </label>
          <Show when={props.onChangeSettings}>
            <button
              type="button"
              class="btn-secondary btn-small"
              data-testid="change-settings"
              title="Back to the setup page with these settings, to change them and run again (a running run stops)"
              onClick={() => props.onChangeSettings?.()}
            >
              Change settings and run again
            </button>
          </Show>
        </div>
      </div>
    </details>
  );
}
