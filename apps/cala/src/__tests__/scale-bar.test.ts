import { describe, expect, it } from 'vitest';
import { roundLength, scaleBar, scaleOfCellDiameter } from '../lib/scale-bar.ts';

const known = (umPerPx: number) => ({ umPerPx, assumed: false });

describe('roundLength', () => {
  it('picks 1-2-5 lengths within 10-20 % of the span, nearest 15 %', () => {
    expect(roundLength(1000)).toBe(200);
    expect(roundLength(973)).toBe(100);
    expect(roundLength(400)).toBe(50);
    for (const span of [37, 123, 450, 973, 2500, 7300]) {
      const f = roundLength(span) / span;
      expect(f).toBeGreaterThanOrEqual(0.09);
      expect(f).toBeLessThanOrEqual(0.21);
    }
    expect(roundLength(1200)).toBe(200);
    expect(roundLength(100)).toBe(20);
    expect(roundLength(30)).toBe(5);
  });
  it('falls back to 1 for a degenerate span', () => {
    expect(roundLength(0)).toBe(1);
    expect(roundLength(NaN)).toBe(1);
  });
});

describe('scaleBar', () => {
  it('V4 full frame: 608 px at 1.6 µm/px is 973 µm across, a 100 µm bar', () => {
    const b = scaleBar(608, known(1.6))!;
    expect(b.unit).toBe('um');
    expect(b.length).toBe(100);
    expect(b.label).toBe('100 µm');
    expect(b.fraction).toBeCloseTo(100 / 972.8, 6);
    expect(b.fraction).toBeGreaterThan(0.08);
    expect(b.fraction).toBeLessThan(0.22);
  });
  it('stays accurate under zoom: fewer visible pixels, a shorter bar, same width share', () => {
    const full = scaleBar(608, known(1.6))!;
    const zoomed = scaleBar(608 / 8, known(1.6))!;
    expect(zoomed.length).toBeLessThan(full.length);
    expect(zoomed.length).toBe(20);
    expect(zoomed.fraction * (608 / 8) * 1.6).toBeCloseTo(20, 6);
  });
  it('uses mm for 1000 µm and up', () => {
    expect(scaleBar(4000, known(1))!.label).toBe('500 µm');
    expect(scaleBar(10000, known(1))!.label).toBe('2 mm');
  });
  it('without µm per pixel the bar is in pixels and says so', () => {
    const b = scaleBar(608, null)!;
    expect(b.unit).toBe('px');
    expect(b.label).toBe('100 px · µm per pixel not set');
  });
  it('treats a non-positive or non-finite scale as unknown, and no width as no bar', () => {
    expect(scaleBar(608, known(0))!.unit).toBe('px');
    expect(scaleBar(608, known(NaN))!.unit).toBe('px');
    expect(scaleBar(0, known(1.6))).toBeNull();
  });
});

describe('the scale bar says when the µm per pixel is assumed', () => {
  it('labels an assumed V4 scale, not a known one', () => {
    expect(scaleBar(608, { umPerPx: 1.6, assumed: true })!.label).toBe('100 µm (assumed V4)');
    expect(scaleBar(608, known(1.6))!.label).toBe('100 µm');
  });
  it('reads the provenance from a resolved cell_diameter (engine or saved run)', () => {
    expect(scaleOfCellDiameter({ px: 10, source: 'assumed:miniscope-v4', um_per_px: 1.6 })).toEqual(
      { umPerPx: 1.6, assumed: true },
    );
    expect(scaleOfCellDiameter({ px: 16, source: 'optics', um_per_px: 1 })).toEqual(known(1));
    // A pixel diameter without optics, an older record's `default`, or nothing: no scale.
    expect(scaleOfCellDiameter({ px: 12, source: 'px', um_per_px: null })).toBeNull();
    expect(scaleOfCellDiameter({ px: 10, source: 'default', um_per_px: null })).toBeNull();
    expect(scaleOfCellDiameter(undefined)).toBeNull();
  });
});
