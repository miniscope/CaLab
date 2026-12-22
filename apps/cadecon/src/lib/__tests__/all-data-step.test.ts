import { describe, expect, it } from 'vitest';
import { tauToShape } from '@calab/compute';
import {
  allDataStep,
  stepGroup,
  stepGroupCount,
  stepNote,
  sumNormals,
  STEP_FLAG_Z,
  STEP_GROUPS,
} from '../all-data-step.ts';
import type { FitMode } from '../../workers/cadecon-types.ts';

const FLOOR = 1 / 30;
const fit = (tauRise: number, tauDecay: number, fitMode: FitMode = 'TwoComponent') => ({
  tauRise,
  tauDecay,
  fitMode,
});

describe('groups', () => {
  it('deals cells in index order into at most STEP_GROUPS groups', () => {
    expect(stepGroupCount(0)).toBe(0);
    expect(stepGroupCount(1)).toBe(0);
    expect(stepGroupCount(3)).toBe(3);
    expect(stepGroupCount(400)).toBe(STEP_GROUPS);
    expect(Array.from({ length: 10 }, (_, i) => stepGroup(i, 8))).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 0, 1,
    ]);
  });

  it('sums normal equations, leaving one part out', () => {
    const part = (v: number, rows: number) => ({
      gram: Float64Array.of(v, v, v, v),
      rhs: Float64Array.of(v, 2 * v),
      validRows: rows,
    });
    const parts = [part(1, 10), part(2, 20), part(4, 40)];
    const all = sumNormals(parts);
    expect(Array.from(all.gram)).toEqual([7, 7, 7, 7]);
    expect(Array.from(all.rhs)).toEqual([7, 14]);
    expect(all.validRows).toBe(70);
    const but1 = sumNormals(parts, 1);
    expect(Array.from(but1.rhs)).toEqual([5, 10]);
    expect(but1.validRows).toBe(50);
  });
});

describe('allDataStep', () => {
  const shipped = { tauRise: 0.1, tauDecay: 1.0 };
  const shape = (r: number, d: number) => tauToShape(r, d)!;

  it('gives the step in octaves and the jackknife error of the replicates', () => {
    const full = fit(0.12, 1.1);
    const reps = [fit(0.11, 1.1), fit(0.12, 1.05), fit(0.13, 1.15), fit(0.12, 1.1)];
    const s = allDataStep(
      0,
      FLOOR,
      40,
      [10, 10, 10, 10],
      1000,
      shipped.tauRise,
      shipped.tauDecay,
      full,
      reps,
    );
    const s0 = shape(0.1, 1.0);
    const s1 = shape(0.12, 1.1);
    expect(s.t_peak_step).toBeCloseTo(Math.log2(s1.tPeak / s0.tPeak), 12);
    expect(s.fwhm_step).toBeCloseTo(Math.log2(s1.fwhm / s0.fwhm), 12);
    const x = reps.map((r) => Math.log2(shape(r.tauRise, r.tauDecay).tPeak));
    const m = x.reduce((a, b) => a + b, 0) / 4;
    const se = Math.sqrt((3 / 4) * x.reduce((a, v) => a + (v - m) ** 2, 0));
    expect(s.t_peak_se).toBeCloseTo(se, 12);
    expect(s.resolved).toBe(true);
    expect(s.tau_rise).toBe(0.12);
    expect(s.fit_mode).toBe('TwoComponent');
    expect(s.flag_z).toBe(STEP_FLAG_Z);
  });

  it('weights unequal groups by their cell counts', () => {
    const full = fit(0.12, 1.1);
    const reps = [fit(0.11, 1.1), fit(0.125, 1.05), fit(0.13, 1.15)];
    const sizes = [4, 3, 3];
    const s = allDataStep(0, FLOOR, 10, sizes, 1000, 0.1, 1.0, full, reps);
    const t = Math.log2(shape(0.12, 1.1).tPeak);
    const x = reps.map((r) => Math.log2(shape(r.tauRise, r.tauDecay).tPeak));
    const n = 10;
    const j = 3 * t - x.reduce((a, v, k) => a + (1 - sizes[k] / n) * v, 0);
    const v =
      x.reduce((a, xv, k) => {
        const h = n / sizes[k];
        const ps = h * t - (h - 1) * xv;
        return a + (ps - j) ** 2 / (h - 1);
      }, 0) / 3;
    expect(s.t_peak_se).toBeCloseTo(Math.sqrt(v), 12);
    // Equal groups give the plain delete-a-group formula (checked in the test above).
    const eq = allDataStep(0, FLOOR, 9, [3, 3, 3], 1000, 0.1, 1.0, full, reps);
    const m = x.reduce((a, b) => a + b, 0) / 3;
    expect(eq.t_peak_se).toBeCloseTo(
      Math.sqrt((2 / 3) * x.reduce((a, xv) => a + (xv - m) ** 2, 0)),
      12,
    );
  });

  it('says one cell gives no error bar', () => {
    const s = allDataStep(0, FLOOR, 1, [], 300, 0.1, 1.0, fit(0.12, 1.1), []);
    expect(s.groups).toBe(0);
    expect(s.resolved).toBe(false);
    const note = stepNote(s)!;
    expect(note.label).toMatch(/^All-data step: t_peak \+\d+\.\d %, FWHM/);
    expect(note.title).toMatch(/the one cell of the final pass/);
    expect(note.title).toMatch(/Only one cell fed it, so there is no error bar/);
    expect(note.title).not.toMatch(/0 groups/);
  });

  it('marks a step beyond its error bar as one that moves the kernel', () => {
    const full = fit(0.2, 1.0);
    const reps = [fit(0.2, 1.0), fit(0.201, 1.0), fit(0.199, 1.0)];
    const s = allDataStep(
      0,
      FLOOR,
      30,
      [10, 10, 10],
      900,
      shipped.tauRise,
      shipped.tauDecay,
      full,
      reps,
    );
    expect(s.moves).toBe(true);
    const note = stepNote(s)!;
    expect(note.moves).toBe(true);
    expect(note.label).toMatch(/^All-data step: t_peak \+\d+\.\d % ± \d+\.\d %, FWHM/);
    expect(note.title).toMatch(/larger than 2 errors/);
    const same = allDataStep(0, FLOOR, 30, [10, 10, 10], 900, 0.2, 1.0, full, reps);
    expect(same.t_peak_step).toBeCloseTo(0, 12);
    expect(same.moves).toBe(false);
  });

  it('is unresolved when a replicate changes fit mode or loses the transient', () => {
    const full = fit(0.12, 1.1);
    const mixed = [fit(0.12, 1.1), fit(0.12, 1.1, 'SlowOnly')];
    const a = allDataStep(1, FLOOR, 20, [10, 10], 500, 0.1, 1.0, full, mixed);
    expect(a.resolved).toBe(false);
    expect(a.t_peak_se).not.toBeNull();
    expect(a.moves).toBe(false);
    expect(stepNote(a, 'S2: ')!.label).toBe('S2: All-data step not resolved');
    const lost = allDataStep(1, FLOOR, 20, [10, 10], 500, 0.1, 1.0, full, [full, null]);
    expect(lost.resolved).toBe(false);
    expect(lost.t_peak_se).toBeNull();
  });

  it('is unresolved when the all-data fit or a replicate sits on the rise floor or ratio bound', () => {
    const reps = [fit(0.12, 1.1), fit(0.12, 1.1)];
    const onFloor = allDataStep(0, FLOOR, 20, [10, 10], 500, 0.1, 1.0, fit(FLOOR, 1.1), [
      fit(FLOOR, 1.1),
      fit(FLOOR, 1.2),
    ]);
    expect(onFloor.at_limit).toBe(true);
    expect(onFloor.resolved).toBe(false);
    expect(onFloor.t_peak_step).not.toBeNull();
    expect(stepNote(onFloor)!.title).toMatch(/sits on a limit/);
    const ratio = allDataStep(0, FLOOR, 20, [10, 10], 500, 0.1, 1.0, fit(0.12, 1.1), [
      ...reps.slice(1),
      fit(0.3, 0.31),
    ]);
    expect(ratio.at_limit).toBe(true);
    const clear = allDataStep(0, FLOOR, 20, [10, 10], 500, 0.1, 1.0, fit(0.12, 1.1), reps);
    expect(clear.at_limit).toBe(false);
    expect(clear.resolved).toBe(true);
  });

  it('gives no step without a trusted all-data fit', () => {
    const s = allDataStep(
      0,
      FLOOR,
      5,
      [1, 1, 1, 1, 1],
      100,
      0.1,
      1.0,
      fit(0.1, 1.0, 'Degenerate'),
      [],
    );
    expect(s.t_peak_step).toBeNull();
    expect(stepNote(s)).toBeNull();
    expect(allDataStep(0, FLOOR, 0, [], 0, 0.1, 1.0, null, []).fit_mode).toBeNull();
  });
});
