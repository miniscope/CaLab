/**
 * View-only choices of Data visualization: what the plots draw, never the data or any result.
 * Rows and traces are kept as a set of hidden keys, so a row that is new (another session, a
 * newly imported file) starts shown. Like the window and the cursor, these are not saved.
 */
import { createSignal } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';

/** A trace of the position plot, or a row (epoch set, frame label or marker set) by name. */
export type RowKind = 'trace' | 'epoch' | 'label' | 'marker';
export const rowKey = (kind: RowKind, name: string): string => `${kind}:${name}`;

const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set<string>());
export { hidden };

export const isShown = (key: string): boolean => !hidden().has(key);

/** Show or hide each of `keys`. */
export function setShown(keys: readonly string[], on: boolean): void {
  const next = new Set(hidden());
  for (const k of keys) {
    if (on) next.delete(k);
    else next.add(k);
  }
  setHidden(next);
}

/** The keys among `all` the plot draws. */
export const shownAmong = (all: readonly string[]): string[] => all.filter(isShown);

/**
 * Footprint ring colors: each cell its own color, or cala's accept / reject label (the default,
 * used only when the session has the labels).
 */
export type FootprintColor = 'cell' | 'cala';
export type CellVisibility = 'all' | 'hide-rejected';

const FOOTPRINT_DEFAULT = { outlines: true, selected: true };
const ARENA_DEFAULT = { full: true, window: true, cursor: true, excluded: true };

const [footprintColor, setFootprintColor] = createSignal<FootprintColor>('cala');
const [cellVisibility, setCellVisibility] = createSignal<CellVisibility>('all');
const [footprintShow, setFootprintShow] = createStore({ ...FOOTPRINT_DEFAULT });
/** Path of the animal, or the time spent in each arena bin. */
const [trajMode, setTrajMode] = createSignal<'path' | 'time'>('path');
const [arenaShow, setArenaShow] = createStore({ ...ARENA_DEFAULT });
export {
  footprintColor,
  setFootprintColor,
  cellVisibility,
  setCellVisibility,
  footprintShow,
  setFootprintShow,
  trajMode,
  setTrajMode,
  arenaShow,
  setArenaShow,
};

/**
 * Whether a cell is drawn on the footprint map. The picked cells are always drawn, so picking
 * from another plot never leaves nothing to see.
 */
export function cellDrawn(qc: string, mode: CellVisibility, isPicked: boolean): boolean {
  return isPicked || mode === 'all' || qc !== 'fail';
}

/** Back to the defaults (every row and trace shown, path, all cells). */
export function resetDisplay(): void {
  setHidden(new Set<string>());
  setFootprintColor('cala');
  setCellVisibility('all');
  setFootprintShow(reconcile({ ...FOOTPRINT_DEFAULT }));
  setTrajMode('path');
  setArenaShow(reconcile({ ...ARENA_DEFAULT }));
}
