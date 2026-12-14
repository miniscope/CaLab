import { describe, expect, it } from 'vitest';
import { setAt } from '@calab/core';
import { schemaDefaults } from '../../params/schema.ts';
import { changedSettings, runStatus, statusText } from '../run-status.ts';

const now = schemaDefaults() as unknown as Record<string, unknown>;
const PLACE = ['/preprocess', '/null', '/inference', '/place'];

describe('runStatus', () => {
  it('is current when every setting the analysis reads is unchanged', () => {
    expect(runStatus({ ran: now, now, deps: PLACE })).toEqual({ kind: 'current' });
  });

  it('needs a rerun and names the changed setting', () => {
    const ran = setAt(now, '/preprocess/grid/bin_cm', 9);
    const s = runStatus({ ran, now, deps: PLACE });
    expect(s).toEqual({ kind: 'needs-rerun', reason: 'Bin size changed' });
    expect(statusText(s)).toBe('Needs rerun: Bin size changed');
  });

  it('names two settings, then the first and a count', () => {
    let ran = setAt(now, '/place/smooth_sigma_cm', 7);
    ran = setAt(ran, '/null/n_shuffles', 99);
    expect(runStatus({ ran, now, deps: PLACE })).toMatchObject({
      reason: 'Shuffles and Fixed smoothing width changed',
    });
    ran = setAt(ran, '/inference/alpha', 0.01);
    expect(runStatus({ ran, now, deps: PLACE })).toMatchObject({
      reason: 'Shuffles and 2 more changed',
    });
  });

  it('ignores settings outside the analysis, the quick-look count, and settings the run lacks', () => {
    let ran = setAt(now, '/peth/pre_s', 9);
    ran = setAt(ran, '/null/quick_look_shuffles', 200);
    expect(runStatus({ ran, now, deps: PLACE }).kind).toBe('current');
    const old = JSON.parse(JSON.stringify(now)) as { null: Record<string, unknown> };
    delete old.null.min_shift_s;
    expect(changedSettings(old, setAt(now, '/null/min_shift_s', 40), PLACE)).toEqual([]);
  });

  it('needs a rerun when an input was replaced or a choice differs', () => {
    expect(runStatus({ ran: now, now, deps: PLACE, inputsReplaced: true })).toEqual({
      kind: 'needs-rerun',
      reason: 'An input was replaced',
    });
    const choices = [{ label: 'Events', ran: { set: 'a' }, now: { set: 'b' } }];
    expect(runStatus({ ran: now, now, deps: PLACE, choices })).toEqual({
      kind: 'needs-rerun',
      reason: 'Events changed',
    });
  });

  it('never calls a quick look current', () => {
    const s = runStatus({ ran: now, now, deps: PLACE, quickLook: true });
    expect(s).toEqual({ kind: 'quick-look' });
    expect(statusText(s)).toBe('Quick look');
  });
});
