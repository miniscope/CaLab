import { describe, it, expect } from 'vitest';
import { createSignal } from 'solid-js';
import { assertRange, rangePosition } from '../range.ts';
import { Meter, MeterRow } from '../Meter.tsx';
import { cleanupAfterEach, mount, q } from './instruments-helpers.ts';

cleanupAfterEach();

describe('range contract', () => {
  it('maps a value onto the declared range and names the clamped end', () => {
    expect(rangePosition(5, { min: 0, max: 10 })).toEqual({ t: 0.5, clamped: null });
    expect(rangePosition(-3, { min: 0, max: 10 })).toEqual({ t: 0, clamped: 'under' });
    expect(rangePosition(1e9, { min: 0, max: 10 })).toEqual({ t: 1, clamped: 'over' });
    expect(rangePosition(10, { min: 0, max: 10 })).toEqual({ t: 1, clamped: null });
  });

  it('returns null for missing or non-finite values', () => {
    for (const v of [null, undefined, NaN, Infinity, -Infinity]) {
      expect(rangePosition(v, { min: 0, max: 1 })).toBeNull();
    }
  });

  it('maps a log range by decades and clamps non-positive values under', () => {
    const r = { min: 10, max: 1000, scale: 'log' as const };
    expect(rangePosition(100, r)!.t).toBeCloseTo(0.5, 12);
    expect(rangePosition(0, r)).toEqual({ t: 0, clamped: 'under' });
    expect(rangePosition(-5, r)).toEqual({ t: 0, clamped: 'under' });
  });

  it('rejects ranges that are not declared properly', () => {
    expect(() => assertRange({ min: 1, max: 1 })).toThrow(RangeError);
    expect(() => assertRange({ min: 2, max: 1 })).toThrow(RangeError);
    expect(() => assertRange({ min: NaN, max: 1 })).toThrow(RangeError);
    expect(() => assertRange({ min: 0, max: 100, scale: 'log' })).toThrow(RangeError);
    expect(() => assertRange({ min: 0, max: 1 })).not.toThrow();
  });
});

describe('Meter', () => {
  it('is a named meter with min, max, now and valuetext', () => {
    const host = mount(() => (
      <Meter value={3} min={0} max={9} label="Workers busy" format={(v) => `${v} of 9`} />
    ));
    const m = q(host, '[role="meter"]');
    expect(m.getAttribute('aria-label')).toBe('Workers busy');
    expect(m.getAttribute('aria-valuemin')).toBe('0');
    expect(m.getAttribute('aria-valuemax')).toBe('9');
    expect(m.getAttribute('aria-valuenow')).toBe('3');
    expect(m.getAttribute('aria-valuetext')).toBe('3 of 9');
    expect(q(host, '.meter__fill').style.width).toBe('33.333%');
  });

  it('never rescales: a value past either end fills to that end and is flagged', () => {
    const [v, setV] = createSignal<number>(50);
    const host = mount(() => <Meter value={v()} min={0} max={100} target={80} label="x" />);
    const m = q(host, '[role="meter"]');
    const tick = () => q(host, '.meter__tick').style.left;
    expect(tick()).toBe('80%');
    expect(m.dataset.clamped).toBeUndefined();

    setV(1e6);
    expect(q(host, '.meter__fill').style.width).toBe('100%');
    expect(m.dataset.clamped).toBe('over');
    expect(m.getAttribute('aria-valuenow')).toBe('100');
    expect(m.getAttribute('aria-valuetext')).toBe('1000000');
    expect(tick()).toBe('80%');

    setV(-20);
    expect(q(host, '.meter__fill').style.width).toBe('0%');
    expect(m.dataset.clamped).toBe('under');
    expect(m.getAttribute('aria-valuenow')).toBe('0');
    expect(tick()).toBe('80%');
  });

  it('draws "not measured" for a missing value: no fill, no valuenow', () => {
    const host = mount(() => <Meter value={NaN} min={0} max={1} label="Lag" />);
    const m = q(host, '[role="meter"]');
    expect(m.classList.contains('meter--empty')).toBe(true);
    expect(m.hasAttribute('aria-valuenow')).toBe(false);
    expect(m.getAttribute('aria-valuetext')).toBe('not measured');
    expect(host.querySelector('.meter__fill')).toBeNull();
  });

  it('places the band and log ticks on the declared range only', () => {
    const host = mount(() => (
      <Meter
        value={100}
        min={10}
        max={1000}
        scale="log"
        target={1000}
        band={[0.1, 100]}
        label="Speed"
      />
    ));
    expect(q(host, '.meter__fill').style.width).toBe('50%');
    expect(q(host, '.meter__tick').style.left).toBe('100%');
    const band = q(host, '.meter__band');
    expect(band.style.left).toBe('0%');
    expect(band.style.width).toBe('50%');
  });

  it('draws secondary marks on the declared range, clamped, beside the target tick', () => {
    const host = mount(() => (
      <Meter
        value={50}
        min={10}
        max={1000}
        scale="log"
        target={100}
        marks={[10, 1e6, NaN]}
        label="Speed"
      />
    ));
    const marks = Array.from(host.querySelectorAll<HTMLElement>('.meter__mark'));
    expect(marks.map((m) => m.style.left)).toEqual(['0%', '100%']);
    expect(q(host, '.meter__tick').style.left).toBe('50%');
  });

  it('colours the fill by tone through a token', () => {
    const host = mount(() => <Meter value={1} min={0} max={2} label="x" tone="settle" />);
    expect(q(host, '.meter').style.getPropertyValue('--meter-color')).toBe('var(--stage-settle)');
  });
});

describe('MeterRow', () => {
  it('shows the label, meter and figure with unit', () => {
    const host = mount(() => (
      <MeterRow label="Look-back re-read" value={187} min={0} max={1000} unit="fr" />
    ));
    expect(q(host, '.meter-row__label').textContent).toBe('Look-back re-read');
    expect(q(host, '[role="meter"]').getAttribute('aria-label')).toBe('Look-back re-read');
    expect(q(host, '.meter-row__value').textContent).toBe('187 fr');
    expect(q(host, '.meter-row__value').classList.contains('num')).toBe(true);
  });

  it('shows a grey dash when not measured', () => {
    const host = mount(() => <MeterRow label="Lag" value={undefined} min={0} max={10} unit="fr" />);
    expect(q(host, '.meter-row__value').textContent).toBe('–');
    expect(host.querySelector('.meter-row__dash')).not.toBeNull();
  });
});
