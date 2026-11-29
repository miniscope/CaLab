import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_ALPHA,
  activityAlpha,
  activityColor,
  activityPeakLevel,
  activityRange,
  candyColor,
  FUN_MODES,
  hsl,
  isFunMode,
  neonColor,
  rainbowColor,
} from '../lib/fun-colors.ts';
import { renderOverlay, type CellGeometry } from '../lib/cell-overlay.ts';

/** One 3x3 cell in the middle of a 9x9 field. */
function oneCell(): CellGeometry {
  const width = 9;
  const height = 9;
  const inside: number[] = [];
  const contour: number[] = [];
  for (let y = 3; y < 6; y++)
    for (let x = 3; x < 6; x++) {
      inside.push(y * width + x);
      if (x !== 4 || y !== 4) contour.push(y * width + x);
    }
  return {
    version: 1,
    width,
    height,
    label: new Int32Array(width * height).fill(-1),
    shapes: [
      {
        id: 3,
        inside: Uint32Array.from(inside),
        contour: Uint32Array.from(contour),
        y0: 3,
        x0: 3,
        y1: 6,
        x1: 6,
        peak: 1,
        support: Uint32Array.from(inside),
        rel: new Float32Array(inside.length).fill(1),
      },
    ],
  };
}

describe('display colour schemes', () => {
  it('hsl gives the primaries', () => {
    expect(hsl(0, 1, 0.5)).toEqual([255, 0, 0]);
    expect(hsl(1 / 3, 1, 0.5)).toEqual([0, 255, 0]);
  });

  it('give neighbouring IDs different colours, the same ID always the same', () => {
    for (const f of [rainbowColor, neonColor, candyColor]) {
      expect(f(4)).toEqual(f(4));
      expect(f(4)).not.toEqual(f(5));
    }
  });

  it('live activity runs quiet blue to hot, its opacity linear in the level', () => {
    const q = activityColor(0);
    const h = activityColor(1);
    expect(q[2]).toBeGreaterThan(q[0]);
    expect(h[0]).toBeGreaterThan(200);
    expect(activityAlpha(0)).toBe(0);
    expect(activityAlpha(0.25)).toBeCloseTo(0.25 * ACTIVITY_ALPHA);
    expect(activityAlpha(2)).toBe(ACTIVITY_ALPHA);
  });

  it("live activity level is the cell's light over the display range span, no per-cell scale", () => {
    const range = { lo: -5, hi: 15 };
    // Trace 4 x footprint peak 2.5 = 10 image units over a span of 20.
    expect(activityPeakLevel(4, 2.5, range)).toBeCloseTo(0.5);
    // Dim and bright cells differ by their light, whatever their own history.
    expect(activityPeakLevel(1, 2.5, range)).toBeCloseTo(0.125);
    // The offset of the range does not matter, its span does: twice the span, half the level.
    expect(activityPeakLevel(4, 2.5, { lo: 100, hi: 120 })).toBeCloseTo(0.5);
    expect(activityPeakLevel(4, 2.5, { lo: -5, hi: 35 })).toBeCloseTo(0.25);
    // Not clamped (pixels clamp); nothing for no range, a negative trace or an empty footprint.
    expect(activityPeakLevel(40, 2.5, range)).toBeCloseTo(5);
    expect(activityPeakLevel(4, 2.5, null)).toBe(0);
    expect(activityPeakLevel(-1, 2.5, range)).toBe(0);
    expect(activityPeakLevel(4, 0, range)).toBe(0);
  });

  it('Live activity stays when the switch is off; the playful ones go', () => {
    expect(FUN_MODES.activity.playful).toBe(false);
    expect(FUN_MODES.rainbow.playful && FUN_MODES.neon.playful && FUN_MODES.candy.playful).toBe(
      true,
    );
    expect(isFunMode('neon')).toBe(true);
    expect(isFunMode('pass')).toBe(false);
  });
});

describe('overlay glow', () => {
  const style = {
    color: () => [10, 200, 30] as [number, number, number],
    fill: () => 0,
    selected: null,
  };

  it('draws a halo outside the outline only with glow, never inside the cell', () => {
    const g = oneCell();
    const plain = renderOverlay(g, style);
    const glow = renderOverlay(g, { ...style, glow: true });
    const alpha = (rgba: Uint8ClampedArray, x: number, y: number) => rgba[(y * 9 + x) * 4 + 3];
    // Outline pixels are identical; one and two pixels out glow, fading.
    expect(alpha(glow, 3, 3)).toBe(alpha(plain, 3, 3));
    expect(alpha(plain, 2, 4)).toBe(0);
    expect(alpha(glow, 2, 4)).toBeGreaterThan(alpha(glow, 1, 4));
    expect(alpha(glow, 1, 4)).toBeGreaterThan(0);
    expect(alpha(glow, 0, 4)).toBe(0);
    // The centre (inside, not on the outline) stays clear.
    expect(alpha(glow, 4, 4)).toBe(0);
  });

  it('keeps the selected cell white and unglowed', () => {
    const g = oneCell();
    const rgba = renderOverlay(g, { ...style, selected: 3, glow: true });
    expect(rgba[(3 * 9 + 3) * 4]).toBe(255);
    expect(rgba[(4 * 9 + 1) * 4 + 3]).toBe(0);
  });
});

describe('live activity scale', () => {
  it('switching views does not change the level: the Bg-removed range sets it', () => {
    const ranges: Record<string, { lo: number; hi: number } | null> = {
      raw: { lo: 400, hi: 2400 },
      corrected: { lo: 300, hi: 2000 },
      residual: { lo: -3, hi: 3 },
      output: { lo: 0, hi: 26 },
    };
    const asked: string[] = [];
    const rangeOf = (v: string) => {
      asked.push(v);
      return ranges[v] ?? null;
    };
    const levels = Object.keys(ranges).map(() => activityPeakLevel(13, 1, activityRange(rangeOf)));
    expect(new Set(levels).size).toBe(1);
    expect(levels[0]).toBeCloseTo(0.5);
    expect(new Set(asked)).toEqual(new Set(['output']));
    // Not fitted yet: nothing lit.
    expect(
      activityPeakLevel(
        13,
        1,
        activityRange(() => null),
      ),
    ).toBe(0);
  });
});

describe('live activity overlay (per-pixel fill)', () => {
  /** Two 3x3 cells side by side in a 9x5 field; footprint value 1 at the centre, 0.5 around. */
  function twoCells(): CellGeometry {
    const width = 9;
    const height = 5;
    const shape = (id: number, cx: number) => {
      const px: number[] = [];
      const rel: number[] = [];
      for (let y = 1; y < 4; y++)
        for (let x = cx - 1; x <= cx + 1; x++) {
          px.push(y * width + x);
          rel.push(x === cx && y === 2 ? 1 : 0.5);
        }
      return {
        id,
        inside: Uint32Array.from(px),
        contour: Uint32Array.from(px.filter((_, k) => rel[k] < 1)),
        y0: 1,
        x0: cx - 1,
        y1: 4,
        x1: cx + 2,
        peak: 1,
        support: Uint32Array.from(px),
        rel: Float32Array.from(rel),
      };
    };
    return {
      version: 1,
      width,
      height,
      label: new Int32Array(width * height).fill(-1),
      shapes: [shape(1, 2), shape(2, 6)],
    };
  }
  const alphaAt = (rgba: Uint8ClampedArray, x: number, y: number) => rgba[(y * 9 + x) * 4 + 3];
  const render = (levels: Record<number, number>, mode?: 'contours' | 'footprints' | 'off') =>
    renderOverlay(twoCells(), {
      color: () => [0, 0, 0],
      fill: () => 0.9,
      selected: null,
      mode,
      pixelFill: { level: (id) => levels[id] ?? 0, color: activityColor, alpha: activityAlpha },
    });

  it('a dim cell is drawn dim and a bright one bright, in proportion', () => {
    const rgba = render({ 1: 0.2, 2: 0.8 }, 'footprints');
    const dim = alphaAt(rgba, 2, 2);
    const bright = alphaAt(rgba, 6, 2);
    expect(dim).toBeGreaterThan(0);
    expect(bright / dim).toBeCloseTo(4, 0);
  });

  it('follows the footprint value pixel by pixel, clamped at the full span', () => {
    const rgba = render({ 1: 0.6, 2: 3 }, 'footprints');
    expect(alphaAt(rgba, 1, 2) / alphaAt(rgba, 2, 2)).toBeCloseTo(0.5, 1);
    // Cell 2 is past the full span at its centre and at its edge (3 x 0.5): both at the cap.
    expect(alphaAt(rgba, 6, 2)).toBe(Math.round(255 * ACTIVITY_ALPHA));
    expect(alphaAt(rgba, 5, 2)).toBe(Math.round(255 * ACTIVITY_ALPHA));
  });

  it('replaces the uniform fill, draws nothing for a quiet cell, and nothing with Off', () => {
    const rgba = render({ 1: 0, 2: 0.5 });
    // Quiet cell: its centre (not an outline pixel) stays clear despite fill() = 0.9.
    expect(alphaAt(rgba, 2, 2)).toBe(0);
    expect(alphaAt(rgba, 6, 2)).toBe(Math.round(255 * activityAlpha(0.5)));
    expect(render({ 1: 1, 2: 1 }, 'off').some((v) => v !== 0)).toBe(false);
  });
});
