// Reusable parameter slider + numeric input component.
// Supports both linear (tau) and log-scale (lambda) modes
// via optional fromSlider/toSlider transform functions.

import { Show, createSignal } from 'solid-js';
import type { Accessor } from 'solid-js';
import { notifyTutorialAction, isTutorialActive } from '@calab/tutorials';

// Mirrors the range-input thumb size in controls.css — required for accurate
// true-value marker positioning (the thumb center insets from the track edges
// by half its own width).
const THUMB_WIDTH_PX = 14;
const THUMB_HALF_WIDTH_PX = THUMB_WIDTH_PX / 2;
const THUMB_OFFSET_SLOPE = THUMB_WIDTH_PX / 100;

export interface ParameterSliderProps {
  label: string;
  value: Accessor<number>;
  setValue: (value: number) => void;
  min: number;
  max: number;
  step: number;
  /** Called on final commit (mouse release / blur), not every tick. */
  onCommit?: (value: number) => void;
  /** Transform slider position to display value (for log scale). */
  fromSlider?: (position: number) => number;
  /** Transform display value to slider position (for log scale). */
  toSlider?: (value: number) => number;
  /** Format value for display in the numeric input. */
  format?: (value: number) => string;
  /**
   * Convert an internal value to the numeric-input display units.
   * Defaults to the identity. Peak and FWHM store seconds and display milliseconds.
   */
  toDisplay?: (value: number) => number;
  /**
   * Convert a numeric-input display value back to the internal units.
   * Defaults to the identity. Must invert `toDisplay` when both are set.
   */
  fromDisplay?: (displayed: number) => number;
  /** Unit label shown after the numeric input. */
  unit?: string;
  /** Tutorial targeting attribute for driver.js tour steps. */
  'data-tutorial'?: string;
  trueValue?: number;
}

export function ParameterSlider(props: ParameterSliderProps) {
  // When toSlider is provided, the range input operates in [0, 1] normalized space.
  // Otherwise it uses the raw min/max/step values.
  const sliderValue = () => (props.toSlider ? props.toSlider(props.value()) : props.value());

  const displayValue = () =>
    props.format ? props.format(props.value()) : props.value().toString();

  // While the box is focused, show the typed text. Reformatting or clamping on
  // every keystroke would rewrite a prefix such as "1" and block values like 12.
  const [draft, setDraft] = createSignal<string | null>(null);
  const inputValue = () => draft() ?? displayValue();

  const toDisplay = (value: number) => (props.toDisplay ? props.toDisplay(value) : value);
  const fromDisplay = (displayed: number) =>
    props.fromDisplay ? props.fromDisplay(displayed) : displayed;

  /** Parse the numeric input in display units, convert, then clamp to [min, max]. */
  const parseNumericInput = (text: string): number | null => {
    const displayed = parseFloat(text);
    if (isNaN(displayed)) return null;
    const raw = fromDisplay(displayed);
    return Math.max(props.min, Math.min(props.max, raw));
  };

  const commitNumericInput = (text: string) => {
    const clamped = parseNumericInput(text);
    setDraft(null);
    if (clamped === null) return;
    props.setValue(clamped);
    props.onCommit?.(clamped);
  };

  // Range input: live feedback on every tick (triggers reactive solver dispatch)
  const handleRangeInput = (e: Event) => {
    const raw = parseFloat((e.target as HTMLInputElement).value);
    if (isNaN(raw)) return;
    const val = props.fromSlider ? props.fromSlider(raw) : raw;
    setDraft(null);
    props.setValue(val);
  };

  // Range input: commit on mouse release (pushes to undo history)
  const handleRangeChange = (e: Event) => {
    const raw = parseFloat((e.target as HTMLInputElement).value);
    if (isNaN(raw)) return;
    const val = props.fromSlider ? props.fromSlider(raw) : raw;
    props.onCommit?.(val);
    if (isTutorialActive()) notifyTutorialAction();
  };

  // Numeric input: keep the typed text; live-update only when already in range.
  const handleNumericInput = (e: Event) => {
    const text = (e.target as HTMLInputElement).value;
    setDraft(text);
    const displayed = parseFloat(text);
    if (isNaN(displayed)) return;
    const raw = fromDisplay(displayed);
    if (raw < props.min || raw > props.max) return;
    props.setValue(raw);
  };

  // Numeric input: commit on blur/enter. change and blur can both fire for one
  // edit; the first commit clears the draft so onCommit runs once.
  const handleNumericChange = (e: Event) => {
    if (draft() === null) return;
    commitNumericInput((e.target as HTMLInputElement).value);
  };

  const handleNumericBlur = (e: FocusEvent) => {
    if (draft() === null) return;
    commitNumericInput((e.currentTarget as HTMLInputElement).value);
  };

  const handleNumericKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    (e.currentTarget as HTMLInputElement).blur();
  };

  return (
    <div class="param-slider" data-tutorial={props['data-tutorial']}>
      <div class="param-slider__header">
        <label class="param-slider__label">{props.label}</label>
        <span class="param-slider__inline-value">
          <input
            type="number"
            class="param-slider__number"
            value={inputValue()}
            min={toDisplay(props.min)}
            max={toDisplay(props.max)}
            step={toDisplay(props.step)}
            onInput={handleNumericInput}
            onChange={handleNumericChange}
            onBlur={handleNumericBlur}
            onKeyDown={handleNumericKeyDown}
          />
          <span class="param-slider__unit">{props.unit ?? ''}</span>
        </span>
      </div>
      <div class="param-slider__track-container">
        <input
          type="range"
          class="param-slider__range"
          min={props.toSlider ? 0 : props.min}
          max={props.toSlider ? 1 : props.max}
          step={props.toSlider ? 0.001 : props.step}
          value={sliderValue()}
          onInput={handleRangeInput}
          onChange={handleRangeChange}
        />
        <Show when={props.trueValue !== undefined}>
          {(() => {
            const sliderMin = () => (props.toSlider ? 0 : props.min);
            const sliderMax = () => (props.toSlider ? 1 : props.max);
            const mappedValue = () =>
              props.toSlider ? props.toSlider(props.trueValue!) : props.trueValue!;
            const pct = () => ((mappedValue() - sliderMin()) / (sliderMax() - sliderMin())) * 100;
            // Thumb center insets by half-thumb-width at each end of the track,
            // so at pct=0 the thumb is at +7px, at pct=100 it's at -7px. Offset
            // the marker so it aligns with the thumb center at the same value.
            const thumbOffsetPx = () => THUMB_HALF_WIDTH_PX - pct() * THUMB_OFFSET_SLOPE;
            const formattedValue = () =>
              props.format ? props.format(props.trueValue!) : props.trueValue!.toString();
            return (
              <div
                class="param-slider__true-marker"
                style={{ left: `calc(${pct()}% + ${thumbOffsetPx()}px)` }}
                title={`True value: ${formattedValue()}${props.unit ? ' ' + props.unit : ''}`}
              />
            );
          })()}
        </Show>
      </div>
    </div>
  );
}
