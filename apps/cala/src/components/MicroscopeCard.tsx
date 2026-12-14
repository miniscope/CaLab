/**
 * The setup page's Microscope and cell size card. It computes one number, the footprint diameter
 * in pixels the engine uses, and leads with it as a chain: the microscope's µm per pixel, the cell
 * body × the footprint spread, the footprint, and the footprint after spatial binning when that is
 * on; the fixed-range gauge sits under it. Below: the microscope picker and the cell body
 * diameter; folded, the footprint spread (Fine-tune) and the optics (Custom optics).
 */
import { createEffect, createSignal, For, on, Show, untrack, type JSX } from 'solid-js';
import { Badge, Icon, RangeBar, SettingsSection } from '@calab/ui';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import { assumedScopeLabel, type DiameterPlan } from '../lib/param-layers.ts';
import {
  chainCause,
  FOOTPRINT_PX_RANGE,
  nativeUmPerPx,
  OPTICS_POINTERS,
  opticsEdited,
  scopeBadge,
  scopeOf,
} from '../lib/microscope.ts';
import { revealControl, showField } from '../lib/show-field.ts';
import { assumedPreset, SCOPE_PRESETS, scopePreset } from '../params/presets.ts';
import { SettingsForm, type ProjectParams } from './RunSettings.tsx';

/** Props of `MicroscopeCard`. */
export interface MicroscopeCardProps {
  pipeline: PipelineStore;
  /** Width of the sessions' frames, px (0: unknown or not the same in all). */
  frameWidth: number;
  projectParams?: ProjectParams;
  /** How many of the card's values are not at their default. */
  changed: number;
  onInvalid?: (pointer: string, message: string | null) => void;
}

const BODY = '/scales/cell_body_diameter_um';
const SPREAD = '/scales/footprint_spread';
const PX = '/scales/cell_diameter_px';
const READOUT_ID = 'footprint-readout';

const px1 = (v: number): string => (Math.round(v * 10) / 10).toString();
const um3 = (v: number): string => v.toPrecision(3);

/**
 * The footprint as one sentence (the chain's accessible description): its size, how it is found,
 * and why it cannot run when it is out of range.
 */
function footprintSentence(d: DiameterPlan): string {
  const issue = d.issues[0];
  const head = issue ? `${issue.message} ` : 'Footprint ≈ ';
  const size = `${px1(d.px)} px${d.um !== null ? ` (${Math.round(d.um)} µm)` : ''}`;
  const how =
    d.source === 'px'
      ? ', set in pixels (Advanced): the cell body and spread are not used.'
      : d.source === 'assumed'
        ? ` at ${um3(d.umPerPx!)} µm per pixel, assuming a ${assumedScopeLabel()}${
            d.partialOptics
              ? ' (the optics need both the sensor pixel size and the magnification)'
              : ''
          }.`
        : ` at ${um3(d.umPerPx!)} µm per pixel${
            d.binningPending
              ? ' (binning 1 until a recording gives the frame width)'
              : d.binningNote
                ? ` (${d.binningNote})`
                : ''
          }.`;
  return `${head}${size}${how}${d.sensorMismatch ? ` ${d.sensorMismatch}` : ''}`;
}

/** The Microscope and cell size card. */
export function MicroscopeCard(props: MicroscopeCardProps): JSX.Element {
  const params = () => props.pipeline.params;
  const d = () => params().diameter(props.frameWidth);
  const scope = () => scopeOf(params(), d());
  const badge = () => scopeBadge(params(), d());
  const cause = () => chainCause(d());
  const k = () => d().spatialBinning;
  const native = () => nativeUmPerPx(d());
  const bad = () => d().issues.length > 0;
  const num = (ptr: string) => Number(params().value(ptr));

  /** A preset or the detected microscope gives the optics: shown read-only until Edit. */
  const [unlocked, setUnlocked] = createSignal(false);
  createEffect(
    on(
      () => [params().preset()?.id, params().detectedInForce()?.preset.id],
      () => setUnlocked(false),
      { defer: true },
    ),
  );
  const named = () => params().preset() !== null || params().detectedInForce() !== null;
  /** Custom optics starts open only for optics set by hand (no preset, detection or assumption). */
  const opticsOpen = untrack(() => !named() && d().source !== 'assumed');
  const opticsLocked = () =>
    named() && !unlocked() && !opticsEdited(params())
      ? `From the ${scope()?.name ?? 'microscope'}: choose Edit optics to change it.`
      : null;
  const editOptics = () => {
    setUnlocked(true);
    queueMicrotask(() => showField(OPTICS_POINTERS[0]));
  };
  /** The optics as one line, for the fold's summary. */
  const opticsLine = () => {
    const v = (ptr: string) => params().value(ptr) as number | null;
    const parts = [
      v(OPTICS_POINTERS[0]) != null ? `${v(OPTICS_POINTERS[0])} µm pixel` : null,
      v(OPTICS_POINTERS[1]) != null ? `${v(OPTICS_POINTERS[1])}×` : null,
      `binning ${v(OPTICS_POINTERS[2]) ?? 'auto'}`,
      v(OPTICS_POINTERS[3]) != null ? `${v(OPTICS_POINTERS[3])} px sensor` : null,
    ];
    return v(OPTICS_POINTERS[0]) == null && v(OPTICS_POINTERS[1]) == null
      ? 'not set'
      : parts.filter(Boolean).join(' · ');
  };
  const fov = () =>
    native() !== null && props.frameWidth > 0
      ? ` ${props.frameWidth} px × ${um3(native()!)} µm/px: a field of view ${Math.round(props.frameWidth * native()!)} µm wide.`
      : '';

  const form = (fields: readonly string[], testid: string, locked?: () => string | null) => (
    <SettingsForm
      pipeline={props.pipeline}
      context="setup"
      frameWidth={props.frameWidth}
      projectParams={props.projectParams}
      section="scope"
      fields={fields}
      opticsLocked={locked?.()}
      onInvalid={props.onInvalid}
      testid={testid}
    />
  );

  const noneLabel = () => {
    const det = params().detectedInForce();
    if (det) return `Detected: ${det.preset.label}`;
    if (d().source === 'assumed') return 'Not identified';
    return 'None: custom optics';
  };

  return (
    <SettingsSection
      class="cala-optics"
      wide
      title="Microscope and cell size"
      summary="The footprint cala looks for, in the recording's pixels."
      changed={props.changed}
    >
      <div
        class="cala-chain"
        classList={{ 'cala-chain--bad': bad() }}
        data-testid="footprint-gauge"
        data-source={d().source}
        aria-describedby={READOUT_ID}
      >
        <div class="cala-chain__links" data-testid="footprint-chain">
          <button
            type="button"
            class="cala-chip"
            classList={{ 'cala-chip--cause': cause() === 'scope' }}
            data-testid="chain-scope"
            title={`Microscope: ${badge()?.title ?? scope()?.name ?? 'µm per pixel not set'}${fov()}`}
            onClick={() => revealControl('[data-testid="scope-preset"]')}
          >
            <Show when={cause() === 'scope'}>
              <Icon name="cross" size={12} />
            </Show>
            <span class="cala-chip__name">{scope()?.name ?? 'Microscope'}</span>
            <span class="cala-chip__value">
              {native() !== null ? `${um3(native()!)} µm/px` : 'µm/px not set'}
            </span>
            <Show when={badge()}>
              {(b) => (
                <Badge
                  tone={b().tone === 'warning' ? 'warning' : 'neutral'}
                  class="cala-chip__badge"
                >
                  {b().label}
                </Badge>
              )}
            </Show>
          </button>
          <Show
            when={d().source !== 'px'}
            fallback={
              <button
                type="button"
                class="cala-chip"
                classList={{ 'cala-chip--cause': cause() === 'px' }}
                data-testid="chain-px"
                title="The footprint is set in pixels (Advanced): the cell body and spread are not used."
                onClick={() => showField(PX)}
              >
                <Show when={cause() === 'px'}>
                  <Icon name="cross" size={12} />
                </Show>
                set in pixels
              </button>
            }
          >
            <span class="cala-chain__op" aria-hidden="true">
              ×
            </span>
            <span
              class="cala-chip cala-chip--pair"
              classList={{ 'cala-chip--cause': cause() === 'cell' }}
            >
              <Show when={cause() === 'cell'}>
                <Icon name="cross" size={12} />
              </Show>
              <button
                type="button"
                data-testid="chain-cell"
                title="Cell body diameter"
                onClick={() => showField(BODY)}
              >
                cell <b>{num(BODY)}</b> µm
              </button>
              <span class="cala-chain__op" aria-hidden="true">
                ×
              </span>
              <button
                type="button"
                data-testid="chain-spread"
                title="Footprint spread (Fine-tune)"
                onClick={() => showField(SPREAD)}
              >
                spread <b>{num(SPREAD)}</b>
              </button>
            </span>
          </Show>
          <span class="cala-chain__op" aria-hidden="true">
            →
          </span>
          <span
            class="cala-chain__result"
            classList={{ 'cala-chain__result--final': k() === 1 }}
            data-testid="chain-footprint"
          >
            footprint <b>{px1(d().px * k())}</b> px
            <Show when={k() === 1 && d().um !== null}>
              <span class="cala-chain__um"> · {Math.round(d().um!)} µm</span>
            </Show>
          </span>
          <Show when={k() > 1}>
            <span class="cala-chain__op" aria-hidden="true">
              →
            </span>
            <button
              type="button"
              class="cala-chip cala-chain__result cala-chain__result--final"
              classList={{ 'cala-chip--cause': cause() === 'binning' }}
              data-testid="chain-binning"
              title="Process at half resolution (2 × 2), under Advanced"
              onClick={() => showField('/input/spatial_binning')}
            >
              <Show when={cause() === 'binning'}>
                <Icon name="cross" size={12} />
              </Show>
              <b>{px1(d().px)}</b> px after {k()} × {k()}
            </button>
            <Show when={d().um !== null}>
              <span class="cala-chain__um">{Math.round(d().um!)} µm</span>
            </Show>
          </Show>
        </div>
        <div class="cala-chain__gauge">
          <RangeBar
            lo={d().px}
            hi={d().px}
            mark={d().px}
            min={FOOTPRINT_PX_RANGE.min}
            max={FOOTPRINT_PX_RANGE.max}
            tone={bad() ? 'critical' : 'neutral'}
            label="Footprint diameter"
            format={(v) => `${px1(v)} px`}
          />
          <div class="cala-chain__ends" aria-hidden="true">
            <span>{FOOTPRINT_PX_RANGE.min} px</span>
            <span>{FOOTPRINT_PX_RANGE.max} px</span>
          </div>
        </div>
        <Show when={d().issues[0]}>
          {(issue) => (
            <p class="cala-chain__issue" data-testid="footprint-issue">
              <Icon name="cross" size={12} /> {issue().message}
            </p>
          )}
        </Show>
        <span
          id={READOUT_ID}
          class="cala-visually-hidden"
          data-testid="footprint-readout"
          data-source={d().source}
        >
          {footprintSentence(d())}
        </span>
      </div>

      <div class="cala-optics__inputs">
        <div class="cala-sheet__preset" data-testid="scope-preset-row">
          <div class="cala-sheet__preset-head">
            <label class="cala-sheet__preset-label">
              <span>Microscope</span>
              <select
                class="param-form__select"
                data-testid="scope-preset"
                value={params().preset()?.id ?? ''}
                onChange={(e) => params().pickPreset(scopePreset(e.currentTarget.value) ?? null)}
              >
                <option value="">{noneLabel()}</option>
                <For each={SCOPE_PRESETS}>{(p) => <option value={p.id}>{p.label}</option>}</For>
              </select>
            </label>
            <Show when={badge()}>
              {(b) => (
                <Badge
                  tone={b().tone === 'warning' ? 'warning' : 'neutral'}
                  title={b().title}
                  testid="scope-badge"
                >
                  {b().label}
                </Badge>
              )}
            </Show>
          </div>
          <Show when={params().preset()}>
            {(p) => (
              <p class="cala-visually-hidden" data-testid="scope-preset-note">
                {p().description} Its optics are read-only until Edit optics.
              </p>
            )}
          </Show>
          <Show when={params().preset() === null ? params().detectedInForce() : null}>
            {(det) => (
              <p
                class="cala-visually-hidden"
                data-testid="scope-detected-note"
                data-scope={det().preset.id}
              >
                Detected {det().preset.label} from the recording ({det().evidence}). Change it if
                this is wrong.
              </p>
            )}
          </Show>
          <Show when={scope()?.source.startsWith('assumed:')}>
            <p
              class="cala-visually-hidden"
              data-testid="scope-assumed-note"
              data-scope={assumedPreset().id}
            >
              Microscope not identified — assuming {assumedScopeLabel()}. Change it if this is
              wrong.
            </p>
          </Show>
          <details class="cala-fold" open={opticsOpen} data-testid="scope-optics">
            <summary>
              Custom optics <span class="cala-fold__value">{opticsLine()}</span>
            </summary>
            <Show when={opticsLocked()}>
              <p class="cala-fold__lock">
                <span>From the {scope()?.name}.</span>
                <button
                  type="button"
                  class="btn-secondary btn-small"
                  data-testid="scope-optics-edit"
                  onClick={editOptics}
                >
                  Edit optics
                </button>
              </p>
            </Show>
            {form(OPTICS_POINTERS, 'params-optics', opticsLocked)}
          </details>
        </div>
        <div class="cala-optics__cell">
          {form([BODY], 'params-scope')}
          <details class="cala-fold" data-testid="scope-fine-tune">
            <summary>
              Fine-tune <span class="cala-fold__value">spread {num(SPREAD)}</span>
            </summary>
            {form([SPREAD], 'params-fine-tune')}
          </details>
        </div>
      </div>
    </SettingsSection>
  );
}
