import { beforeEach, describe, expect, it } from 'vitest';
import { createRoot } from 'solid-js';
import { applyChoices, type JumpChoice } from '../position-jumps.ts';
import { resetDraft, restoreChanges, shownChoice } from '../restore-preview.ts';
import { createBoutDrafts } from '../../components/qc/BoutFixes.tsx';
import { emptyLayers, resolveLayers, setValue } from '../param-layers.ts';
import { setParams, useProjectDefaults } from '../settings-store.ts';
import { CABANA_PARAMS_SCHEMA } from '../../params/schema.ts';

describe('Restore original data (position QC)', () => {
  const saved: (JumpChoice | undefined)[] = ['leave_out', undefined, 'keep'];
  const draft = new Map<number, JumpChoice | undefined>([[1, 'keep']]);

  it('previews no choice on any jump, and unticking returns to the draft', () => {
    expect(saved.map((_, i) => shownChoice(true, draft, saved, i))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(saved.map((_, i) => shownChoice(false, draft, saved, i))).toEqual([
      'leave_out',
      'keep',
      'keep',
    ]);
  });

  it('writes nothing until applied; applying clears the saved choices of the jumps', () => {
    const jumps = [[10, 11], [20], [30, 31]];
    expect(restoreChanges(saved)).toEqual(
      new Map([
        [0, undefined],
        [2, undefined],
      ]),
    );
    const after = applyChoices(jumps, restoreChanges(saved), [10, 11, 99], [30, 31]);
    // The jump's frames are no longer left out or kept; an excluded frame of no jump stays.
    expect(after).toEqual({ excluded: [99], kept: [] });
  });
});

describe('Reset to defaults (Preprocess)', () => {
  const prefixes = ['/preprocess/tracking', '/preprocess/speed'];

  it('lists the settings under the prefixes that differ from the project defaults', () => {
    const defaults = resolveLayers(emptyLayers());
    const now = resolveLayers(
      setValue(setValue(emptyLayers(), '/preprocess/speed/min_cm_s', 7), '/qc/max_speed_cm_s', 99),
    );
    const draft = resetDraft(now, defaults, prefixes, CABANA_PARAMS_SCHEMA);
    // Only the preprocess setting: /qc is outside the pop-up's settings.
    expect([...draft.keys()]).toEqual(['/preprocess/speed/min_cm_s']);
    expect(draft.get('/preprocess/speed/min_cm_s')).toBe(defaults.preprocess.speed.min_cm_s);
  });

  it('lists nothing when the settings already are the defaults', () => {
    const p = resolveLayers(emptyLayers());
    expect(resetDraft(p, p, prefixes, CABANA_PARAMS_SCHEMA).size).toBe(0);
  });
});

describe('Restore original data (bout fixes)', () => {
  beforeEach(() => useProjectDefaults(null));

  it('previews both fixes off, then back to the draft; applying writes zeros', () => {
    createRoot((dispose) => {
      setParams({ '/preprocess/bouts/merge_gap_s': 0.5, '/preprocess/bouts/min_bout_s': 0.25 });
      const d = createBoutDrafts();
      expect(d.canRestore()).toBe(true);
      expect([d.fix('merge_gap_s').on, d.changed()]).toEqual([true, 0]);
      d.setRestoring(true);
      expect([d.fix('merge_gap_s').on, d.fix('min_bout_s').on, d.changed()]).toEqual([
        false,
        false,
        2,
      ]);
      d.setRestoring(false);
      expect([d.fix('merge_gap_s').on, d.changed()]).toEqual([true, 0]);
      d.setRestoring(true);
      d.apply();
      expect(d.restoring()).toBe(false);
      expect(d.canRestore()).toBe(false);
      dispose();
    });
  });
});
