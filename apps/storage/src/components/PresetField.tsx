/**
 * A form field with presets in a dropdown and "Other…" for a custom value
 * (then a text box appears), like cala's share form.
 */
import { createSignal, For, Show, untrack, type JSX } from 'solid-js';

const OTHER = '__other__';

export interface PresetFieldProps {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  /** Longest custom value, characters. */
  max?: number;
  /** Marked with * and aria-required; the form checks it. */
  required?: boolean;
}

export function PresetField(props: PresetFieldProps): JSX.Element {
  // A value that is not a preset (typed earlier) opens the text box.
  const [other, setOther] = createSignal(
    untrack(() => props.value !== '' && !props.options.includes(props.value)),
  );
  const selected = () => (other() ? OTHER : props.value);
  return (
    <label class="storage-field">
      <span class="storage-field__label">
        {props.label}
        {props.required ? ' *' : ''}
      </span>
      <span class="storage-field__preset">
        <select
          value={selected()}
          aria-label={props.label}
          aria-required={props.required ? 'true' : undefined}
          onChange={(e) => {
            const v = e.currentTarget.value;
            setOther(v === OTHER);
            props.onChange(v === OTHER ? '' : v);
          }}
        >
          <option value="">not given</option>
          <For each={props.options}>{(o) => <option value={o}>{o}</option>}</For>
          <option value={OTHER}>Other…</option>
        </select>
        <Show when={other()}>
          <input
            type="text"
            value={props.value}
            maxLength={props.max ?? 128}
            placeholder="type your own"
            aria-label={`${props.label} (other)`}
            aria-required={props.required ? 'true' : undefined}
            onInput={(e) => props.onChange(e.currentTarget.value)}
          />
        </Show>
      </span>
    </label>
  );
}
