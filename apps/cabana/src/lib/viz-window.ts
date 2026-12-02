/**
 * The Data visualization page's shared view state: the time window, the hovered time and the
 * picked cells. The timeline, the arena box and the footprint box read and set the same signals,
 * so a window, a cursor or a cell chosen in one box shows in all of them. View state only: never
 * saved, reset when another session's activity is read.
 */
import { createSignal } from 'solid-js';
import { placeWindow, type TimeWindow } from './timeline-model.ts';

/** Most cells the timeline draws as traces at once. */
export const MAX_PICKED = 6;

const [lenS, setLenS] = createSignal<number | 'all'>(60);
const [start, setStart] = createSignal(0);
const [hover, setHover] = createSignal<number | null>(null);
const [picked, setPicked] = createSignal<number[]>([0, 1, 2]);

export { lenS, setLenS, start, setStart, hover, setHover, picked };

/** Back to the defaults: one minute from the start, the first three cells. */
export function resetWindow(): void {
  setLenS(60);
  setStart(0);
  setHover(null);
  setPicked([0, 1, 2]);
}

/**
 * `picked` with `row` toggled: removed when present, else added, dropping the oldest pick when
 * `MAX_PICKED` are already shown.
 */
export function togglePicked(picks: readonly number[], row: number): number[] {
  if (picks.includes(row)) return picks.filter((x) => x !== row);
  return picks.length < MAX_PICKED ? [...picks, row] : [...picks.slice(1), row];
}

/** Toggle one cell (a row of the activity) in the picked set. */
export function toggleCell(row: number): void {
  setPicked((p) => togglePicked(p, row));
}

/** Make `row` the first picked cell, keeping the others after it (Prev / Next, a footprint click). */
export function focusCell(row: number): void {
  setPicked((p) => [row, ...p.filter((x) => x !== row)].slice(0, MAX_PICKED));
}

/** The window on screen for a session spanning `[lo, hi]` s: the chosen length from `start`. */
export function sessionWindow(lo: number, hi: number): TimeWindow {
  const len = lenS() === 'all' ? hi - lo : (lenS() as number);
  return placeWindow(len, start() || lo, lo, hi);
}
