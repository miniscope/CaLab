// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { CpuSquares } from '../components/MachineRow.tsx';

// uPlot (pulled in through @calab/ui) needs a real browser (matchMedia).
vi.mock('uplot', () => ({ default: class {} }));
vi.mock('@dschz/solid-uplot', () => ({ SolidUplot: () => null }));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
});

/** Squares drawn for `threads` with `busy` workers busy: [all, accent-filled]. */
function counts(threads: number, busy: number | null): [number, number] {
  dispose = render(() => <CpuSquares threads={threads} busy={busy} />, document.body);
  return [
    document.querySelectorAll('.cala-machine__core').length,
    document.querySelectorAll('.cala-machine__core.is-busy').length,
  ];
}

describe('CpuSquares', () => {
  it('fills round(busy) squares', () => {
    expect(counts(13, 5.6)).toEqual([13, 6]);
  });
  it('caps the filled squares at the thread count', () => {
    expect(counts(4, 11.2)).toEqual([4, 4]);
  });
  it('leaves all squares muted when no stage runs', () => {
    expect(counts(8, null)).toEqual([8, 0]);
  });
  it('marks the stage whose workers are busy', () => {
    dispose = render(() => <CpuSquares threads={4} busy={2} stage="settle" />, document.body);
    expect(document.querySelector('.cala-machine__cores')?.getAttribute('data-stage')).toBe(
      'settle',
    );
  });
  it('fills none for a near-zero reading', () => {
    expect(counts(8, 0.3)).toEqual([8, 0]);
  });
});
