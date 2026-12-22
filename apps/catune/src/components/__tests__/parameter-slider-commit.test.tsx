// @vitest-environment jsdom
/**
 * ParameterSlider onCommit runs once for a completed numeric edit, including
 * when change and blur both fire. In-range typing still updates the slider.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { ParameterSlider } from '../controls/ParameterSlider.tsx';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function mountSlider(onCommit: (value: number) => void) {
  const [value, setValue] = createSignal(0.008);
  const root = document.createElement('div');
  document.body.appendChild(root);
  dispose = render(
    () => (
      <ParameterSlider
        label="Peak"
        value={value}
        setValue={setValue}
        min={0.005}
        max={0.5}
        step={0.001}
        format={(v) => (v * 1000).toFixed(1)}
        toDisplay={(v) => v * 1000}
        fromDisplay={(v) => v / 1000}
        unit="ms"
        onCommit={onCommit}
      />
    ),
    root,
  );
  const input = root.querySelector('.param-slider__number') as HTMLInputElement;
  const range = root.querySelector('.param-slider__range') as HTMLInputElement;
  return { input, range, value };
}

describe('ParameterSlider numeric commit', () => {
  it('calls onCommit once when change then blur finish an edit', () => {
    const commits: number[] = [];
    const { input, value } = mountSlider((v) => commits.push(v));
    input.focus();
    input.value = '12';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.blur();
    expect(commits).toEqual([0.012]);
    expect(value()).toBeCloseTo(0.012);
  });

  it('calls onCommit once when blur then change finish an edit', () => {
    const commits: number[] = [];
    const { input, value } = mountSlider((v) => commits.push(v));
    input.focus();
    input.value = '12';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.blur();
    input.dispatchEvent(new Event('change', { bubbles: true }));
    expect(commits).toEqual([0.012]);
    expect(value()).toBeCloseTo(0.012);
  });

  it('calls onCommit once when Enter finishes an edit', () => {
    const commits: number[] = [];
    const { input, value } = mountSlider((v) => commits.push(v));
    input.focus();
    input.value = '12';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.blur();
    expect(commits).toEqual([0.012]);
    expect(value()).toBeCloseTo(0.012);
  });

  it('still live-updates the slider while an in-range value is typed', () => {
    const commits: number[] = [];
    const { input, range, value } = mountSlider((v) => commits.push(v));
    input.focus();
    input.value = '12';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(value()).toBeCloseTo(0.012);
    expect(range.value).toBe('0.012');
    expect(commits).toEqual([]);
  });
});
