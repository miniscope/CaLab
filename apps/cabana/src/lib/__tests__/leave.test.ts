import { describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';

type Run = { savedAs: string | null; quickLook?: boolean } | null;
const [placeRun, setPlaceRun] = createSignal<Run>(null);
const [running, setRunning] = createSignal(false);
const [imported, setImported] = createSignal<ReadonlyMap<string, unknown>>(new Map());

vi.mock('../analyses.ts', () => ({
  ANALYSIS_IDS: ['place', 'auroc'],
  ANALYSES: { place: { run: () => placeRun() }, auroc: { run: () => null } },
  anyRunning: () => running(),
}));
vi.mock('../project-store.ts', () => ({ unsaved: () => imported() }));

const { appAtRisk, sessionAtRisk } = await import('../leave.ts');

describe('CaBaNA leave guards', () => {
  it('count a running analysis and unsaved runs; imported behaviour only when leaving the project', () => {
    expect(appAtRisk()).toBe(false);
    expect(sessionAtRisk()).toBe(false);

    // A quick look is a preview, never saved: nothing to lose.
    setPlaceRun({ savedAs: null, quickLook: true });
    expect(appAtRisk()).toBe(false);

    setPlaceRun({ savedAs: null });
    expect(sessionAtRisk()).toBe(true);
    setPlaceRun({ savedAs: 'r1' });
    expect(sessionAtRisk()).toBe(false);

    // Behaviour imported but not saved stays when going back to the project page.
    setImported(new Map([['s1', {}]]));
    expect(sessionAtRisk()).toBe(false);
    expect(appAtRisk()).toBe(true);
    setImported(new Map());

    setRunning(true);
    expect(sessionAtRisk()).toBe(true);
    expect(appAtRisk()).toBe(true);
  });
});
