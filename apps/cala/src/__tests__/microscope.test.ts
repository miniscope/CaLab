import { describe, expect, it } from 'vitest';
import { createRoot } from 'solid-js';
import { createParamLayers } from '../lib/param-layers.ts';
import { detectScope } from '../lib/scope-detect.ts';
import { chainCause, nativeUmPerPx, opticsEdited, scopeBadge, scopeOf } from '../lib/microscope.ts';
import { scopePreset } from '../params/presets.ts';

/** Run `fn` on a fresh sheet of params inside a reactive root. */
function withParams(fn: (p: ReturnType<typeof createParamLayers>) => void): void {
  createRoot((dispose) => {
    fn(createParamLayers());
    dispose();
  });
}

describe('scopeOf and scopeBadge', () => {
  it('names the assumed microscope with an amber badge', () =>
    withParams((p) => {
      const d = p.diameter(608);
      expect(scopeOf(p, d)).toEqual({ name: 'Miniscope V4', source: 'assumed:miniscope-v4' });
      expect(scopeBadge(p, d)).toMatchObject({ label: 'assumed V4', tone: 'warning' });
      // A frame that is 1/2 of the assumed sensor: check it, the µm per pixel may be wrong.
      expect(scopeBadge(p, p.diameter(304))).toMatchObject({
        label: 'check frame',
        tone: 'warning',
      });
    }));

  it('a detected microscope is neutral; a cropped or binned frame is amber', () =>
    withParams((p) => {
      p.setDetected(detectScope({ device: { deviceType: 'Miniscope_V4_BNO' } }));
      const full = p.diameter(608);
      expect(scopeOf(p, full)?.source).toBe('detected:miniscope-v4');
      expect(scopeBadge(p, full)).toMatchObject({ label: 'detected', tone: 'neutral' });
      expect(scopeBadge(p, full)?.title).toContain('deviceType');
      // Detection gives binning 1: a half-width frame is a crop or a binned read-out.
      expect(scopeBadge(p, p.diameter(304))).toMatchObject({
        label: 'binned or cropped?',
        tone: 'warning',
      });
    }));

  it('a picked preset has no badge until an optics value is set over it', () =>
    withParams((p) => {
      p.pickPreset(scopePreset('miniscope-v4')!);
      expect(scopeBadge(p, p.diameter(608))).toBeNull();
      expect(scopeBadge(p, p.diameter(304))?.label).toBe('binned frame');
      expect(scopeBadge(p, p.diameter(400))?.label).toBe('cropped frame');
      expect(opticsEdited(p)).toBe(false);
      p.set('/optics/magnification', 4);
      expect(opticsEdited(p)).toBe(true);
      expect(scopeBadge(p, p.diameter(608))).toMatchObject({ label: 'edited', tone: 'neutral' });
      expect(scopeOf(p, p.diameter(608))?.name).toBe('Miniscope V4');
    }));

  it('optics set by hand are Custom optics, with no badge', () =>
    withParams((p) => {
      p.set('/optics/sensor_pixel_um', 4);
      p.set('/optics/magnification', 2);
      const d = p.diameter(600);
      expect(scopeOf(p, d)).toEqual({ name: 'Custom optics', source: 'ui' });
      expect(scopeBadge(p, d)).toBeNull();
      expect(opticsEdited(p)).toBe(false);
    }));
});

describe('chainCause', () => {
  it('is null for a footprint in range', () =>
    withParams((p) => expect(chainCause(p.diameter(608))).toBeNull()));

  it('marks the cell when a cell of the default size fits', () =>
    withParams((p) => {
      p.set('/scales/cell_body_diameter_um', 100);
      expect(chainCause(p.diameter(608))).toBe('cell');
    }));

  it('marks the microscope when no cell of the default size fits its pixels', () =>
    withParams((p) => {
      p.set('/optics/sensor_pixel_um', 4.8);
      p.set('/optics/magnification', 0.5);
      expect(chainCause(p.diameter(608))).toBe('scope');
    }));

  it('marks spatial binning when only the binned footprint is too small', () =>
    withParams((p) => {
      p.set('/scales/cell_body_diameter_um', 4);
      p.set('/scales/footprint_spread', 1.75);
      p.set('/input/spatial_binning', 2);
      const d = p.diameter(608);
      expect(d.issues[0]?.pointer).toBe('/input/spatial_binning');
      expect(chainCause(d)).toBe('binning');
    }));

  it('marks a footprint set in pixels', () =>
    withParams((p) => {
      p.set('/scales/cell_diameter_px', 2);
      expect(chainCause(p.diameter(608))).toBe('px');
    }));
});

describe('nativeUmPerPx', () => {
  it("is the recording's own pixel, whatever cala's spatial binning", () =>
    withParams((p) => {
      p.pickPreset(scopePreset('miniscope-v4')!);
      expect(nativeUmPerPx(p.diameter(608))).toBeCloseTo(1.6, 6);
      p.set('/input/spatial_binning', 2);
      expect(p.diameter(608).umPerPx).toBeCloseTo(3.2, 6);
      expect(nativeUmPerPx(p.diameter(608))).toBeCloseTo(1.6, 6);
    }));
});
