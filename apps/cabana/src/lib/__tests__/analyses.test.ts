import { describe, expect, it } from 'vitest';
import { inputChips, type ChipFacts } from '../analyses.ts';

const all: ChipFacts = {
  activity: 'CaDecon deconvolved events',
  position: true,
  arenaScale: true,
  stateSources: 2,
  eventSources: 3,
};

describe('inputChips', () => {
  it('lists what each analysis reads, found', () => {
    expect(inputChips('place', all)).toEqual([
      { label: 'CaDecon deconvolved events', ok: true },
      { label: 'Position', ok: true },
      { label: 'Arena scale', ok: true },
    ]);
    expect(inputChips('auroc', all).map((c) => c.ok)).toEqual([true, true]);
    expect(inputChips('peth', all).map((c) => c.ok)).toEqual([true, true]);
  });

  it('marks what the session lacks', () => {
    const none: ChipFacts = {
      activity: null,
      position: false,
      arenaScale: false,
      stateSources: 0,
      eventSources: 0,
    };
    expect(inputChips('place', none)).toEqual([
      { label: 'Neural data', ok: false },
      { label: 'Position', ok: false },
      { label: 'Arena scale', ok: false },
    ]);
    expect(inputChips('auroc', none)[1]).toEqual({
      label: 'Behaviors (epochs or frame labels)',
      ok: false,
    });
  });
});
