import { describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { BUSY_MESSAGE, UNSAVED_MESSAGE, leaveMessage } from '@calab/ui';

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

const { APP_GUARD, SESSION_GUARD, ANALYSIS_BUSY_MESSAGE } = await import('../leave.ts');

describe('CaBaNA leave guards', () => {
  it('ask about a running analysis, then unsaved runs; imported behaviour only when leaving the project', () => {
    expect(leaveMessage(APP_GUARD)).toBeNull();
    expect(leaveMessage(SESSION_GUARD)).toBeNull();

    // A quick look is a preview, never saved: nothing to lose.
    setPlaceRun({ savedAs: null, quickLook: true });
    expect(leaveMessage(APP_GUARD)).toBeNull();

    setPlaceRun({ savedAs: null });
    expect(leaveMessage(SESSION_GUARD)).toBe(UNSAVED_MESSAGE);
    setPlaceRun({ savedAs: 'r1' });
    expect(leaveMessage(SESSION_GUARD)).toBeNull();

    // Behaviour imported but not saved stays when going back to the project page.
    setImported(new Map([['s1', {}]]));
    expect(leaveMessage(SESSION_GUARD)).toBeNull();
    expect(leaveMessage(APP_GUARD)).toBe(UNSAVED_MESSAGE);

    setRunning(true);
    expect(leaveMessage(SESSION_GUARD)).toBe(ANALYSIS_BUSY_MESSAGE);
    expect(ANALYSIS_BUSY_MESSAGE).not.toBe(BUSY_MESSAGE);
  });
});
