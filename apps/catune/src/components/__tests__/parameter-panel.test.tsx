// @vitest-environment jsdom
/**
 * CaTune Peak, FWHM and Sparsity numeric entry: displayed units, clamping,
 * slider sync, invalid input, and the Peak bound that depends on FWHM.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { render } from 'solid-js/web';
import { PARAM_RANGES } from '@calab/core';
import { ParameterPanel } from '../controls/ParameterPanel.tsx';
import { tPeak, fwhm, lambda, setTPeak, setFwhm, setLambda } from '../../lib/viz-store.ts';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  setTPeak(PARAM_RANGES.tPeak.default);
  setFwhm(PARAM_RANGES.fwhm.default);
  setLambda(PARAM_RANGES.lambda.default);
});

function mount(ui: () => import('solid-js').JSX.Element): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  dispose = render(ui, root);
  return root;
}

function typeNumber(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Type one character at a time, then commit with Enter or blur. */
function typeIncrementally(input: HTMLInputElement, value: string, commit: 'enter' | 'blur') {
  input.focus();
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  for (const ch of value) {
    input.value = `${input.value}${ch}`;
    input.dispatchEvent(
      new InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }),
    );
  }
  if (commit === 'enter') {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.blur();
}

function fields(root: HTMLElement) {
  const numbers = [...root.querySelectorAll('.param-slider__number')] as HTMLInputElement[];
  const ranges = [...root.querySelectorAll('.param-slider__range')] as HTMLInputElement[];
  return {
    peakInput: numbers[0],
    fwhmInput: numbers[1],
    sparsityInput: numbers[2],
    peakRange: ranges[0],
    fwhmRange: ranges[1],
    sparsityRange: ranges[2],
  };
}

describe('ParameterPanel numeric entry', () => {
  it('shows Peak and FWHM in milliseconds and keeps Sparsity unscaled', () => {
    const root = mount(() => <ParameterPanel />);
    const { peakInput, fwhmInput, sparsityInput } = fields(root);
    expect(peakInput.value).toBe('8.0');
    expect(peakInput.min).toBe('5');
    expect(peakInput.max).toBe('500');
    expect(peakInput.step).toBe('1');
    expect(fwhmInput.value).toBe('2080.0');
    expect(fwhmInput.min).toBe('20');
    expect(fwhmInput.max).toBe('3000');
    expect(fwhmInput.step).toBe('1');
    expect(sparsityInput.value).toBe('0.00');
  });

  it('accepts a valid Peak or FWHM in milliseconds and moves the slider', () => {
    const root = mount(() => <ParameterPanel />);
    const { peakInput, fwhmInput, peakRange, fwhmRange } = fields(root);

    typeNumber(peakInput, '12.0');
    expect(tPeak()).toBeCloseTo(0.012);
    expect(peakRange.value).toBe('0.012');
    expect(peakInput.value).toBe('12.0');

    typeNumber(fwhmInput, '100.0');
    expect(fwhm()).toBeCloseTo(0.1);
    expect(fwhmRange.value).toBe('0.1');
    expect(fwhmInput.value).toBe('100.0');
  });

  it('clamps Peak to the FWHM-dependent maximum and keeps the slider in sync', () => {
    const root = mount(() => <ParameterPanel />);
    const { peakInput, peakRange } = fields(root);
    setFwhm(0.02);
    expect(peakInput.max).toBe('10');

    typeNumber(peakInput, '15.0');
    expect(tPeak()).toBeCloseTo(0.01);
    expect(peakRange.value).toBe('0.01');
    expect(peakInput.value).toBe('10.0');
  });

  it('clamps out-of-range millisecond entry to the configured bounds', () => {
    const root = mount(() => <ParameterPanel />);
    const { peakInput, fwhmInput } = fields(root);

    typeNumber(peakInput, '1.0');
    expect(tPeak()).toBeCloseTo(PARAM_RANGES.tPeak.min);
    expect(peakInput.value).toBe('5.0');

    typeNumber(fwhmInput, '4000.0');
    expect(fwhm()).toBeCloseTo(PARAM_RANGES.fwhm.max);
    expect(fwhmInput.value).toBe('3000.0');
  });

  it('leaves the stored value unchanged when numeric input is invalid', () => {
    const root = mount(() => <ParameterPanel />);
    const { peakInput, peakRange } = fields(root);
    typeNumber(peakInput, '12.0');
    typeNumber(peakInput, 'abc');
    expect(tPeak()).toBeCloseTo(0.012);
    expect(peakRange.value).toBe('0.012');
  });

  it('keeps intermediate Peak and FWHM keystrokes so 12.0 and 100.0 can be typed', () => {
    const root = mount(() => <ParameterPanel />);
    const { peakInput, fwhmInput, peakRange, fwhmRange } = fields(root);

    peakInput.focus();
    peakInput.value = '';
    peakInput.dispatchEvent(new Event('input', { bubbles: true }));
    peakInput.value = '1';
    peakInput.dispatchEvent(
      new InputEvent('input', { bubbles: true, data: '1', inputType: 'insertText' }),
    );
    expect(peakInput.value).toBe('1');
    expect(tPeak()).toBeCloseTo(PARAM_RANGES.tPeak.default);

    // jsdom number inputs drop a trailing decimal point, so type the integer
    // keystrokes here. Complete values such as 12.0 are covered above.
    typeIncrementally(peakInput, '12', 'enter');
    expect(tPeak()).toBeCloseTo(0.012);
    expect(peakRange.value).toBe('0.012');
    expect(peakInput.value).toBe('12.0');

    fwhmInput.focus();
    fwhmInput.value = '1';
    fwhmInput.dispatchEvent(
      new InputEvent('input', { bubbles: true, data: '1', inputType: 'insertText' }),
    );
    expect(fwhmInput.value).toBe('1');
    expect(fwhm()).toBeCloseTo(PARAM_RANGES.fwhm.default);

    typeIncrementally(fwhmInput, '100', 'blur');
    expect(fwhm()).toBeCloseTo(0.1);
    expect(fwhmRange.value).toBe('0.1');
    expect(fwhmInput.value).toBe('100.0');
  });

  it('still accepts Sparsity in its native units', () => {
    const root = mount(() => <ParameterPanel />);
    const { sparsityInput, sparsityRange } = fields(root);
    typeNumber(sparsityInput, '1.25');
    expect(lambda()).toBeCloseTo(1.25);
    expect(sparsityRange.value).toBe('1.25');
    expect(sparsityInput.value).toBe('1.25');
  });
});
