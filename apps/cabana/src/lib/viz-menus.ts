/**
 * The "Display settings" entries of each Data visualization box's Actions menu. They only set the
 * view state of `viz-display.ts`, so they change what is drawn and never the data or a result.
 */
import type { MenuEntry, MenuMany, MenuOne } from '@calab/ui';
import type { NeuralSignal } from './session-data.ts';
import { behaviorRows, TRACES } from './behavior-rows.ts';
import {
  arenaShow,
  cellVisibility,
  footprintColor,
  footprintShow,
  isShown,
  rowKey,
  setArenaShow,
  setCellVisibility,
  setFootprintColor,
  setFootprintShow,
  setShown,
  setTrajMode,
  trajMode,
} from './viz-display.ts';

const one = (
  label: string,
  checked: boolean,
  onSelect: () => void,
  disabled?: string,
): MenuOne => ({
  kind: 'one',
  label,
  checked,
  onSelect,
  disabled,
});
const many = (
  label: string,
  checked: boolean,
  onToggle: (on: boolean) => void,
  disabled?: string,
): MenuMany => ({
  kind: 'many',
  label,
  checked,
  onToggle,
  disabled,
});
const category = (label: string, items: MenuEntry[], testid?: string): MenuEntry => ({
  kind: 'category',
  label,
  items,
  testid,
});
/** The one entry a box adds to its Actions menu. */
const display = (box: string, items: MenuEntry[]): MenuEntry =>
  category('Display settings', items, `${box}-display`);

const NOT_LOADED = 'not loaded';

/** Neural data: the heat map signal. Only the signal the session loaded can be chosen. */
export function neuralDisplay(signal: NeuralSignal | null): MenuEntry {
  const sig = (label: string, which: NeuralSignal | null) =>
    one(
      label,
      which !== null && signal === which,
      () => undefined,
      signal === which && which ? undefined : NOT_LOADED,
    );
  return display('neural', [
    category('Heat map signal', [
      sig('Deconvolved events', 'events'),
      sig('Fluorescence traces', 'traces'),
      sig('Raw fluorescence', null),
    ]),
  ]);
}

/** Behavior and position: which rows and traces are drawn. */
export function behaviorDisplay(rows: ReturnType<typeof behaviorRows>): MenuEntry {
  const lanes = rows.filter((r) => r.kind === 'epoch' || r.kind === 'label');
  const markers = rows.filter((r) => r.kind === 'marker');
  const toggles = [...lanes, ...markers];
  const toggle = (r: (typeof rows)[number]) =>
    many(r.name, isShown(r.key), (on) => setShown([r.key], on));
  const shownRows: MenuEntry[] = [
    {
      label: 'Show all',
      keepOpen: true,
      onSelect: () =>
        setShown(
          toggles.map((r) => r.key),
          true,
        ),
    },
    {
      label: 'Hide all',
      keepOpen: true,
      onSelect: () =>
        setShown(
          toggles.map((r) => r.key),
          false,
        ),
    },
    ...(lanes.length > 0
      ? [{ kind: 'header', label: 'Epochs and frame labels' } as const, ...lanes.map(toggle)]
      : []),
    ...(markers.length > 0
      ? [{ kind: 'header', label: 'Time markers' } as const, ...markers.map(toggle)]
      : []),
  ];
  return display('behavior', [
    category(
      'Shown rows',
      toggles.length > 0
        ? shownRows
        : [
            {
              label: 'No epochs, frame labels or time markers loaded',
              disabled: 'Import behavior in Data setup',
              onSelect: () => undefined,
            },
          ],
    ),
    category(
      'Traces',
      rows.some((r) => r.kind === 'trace')
        ? TRACES.map((t) =>
            many(t.title, isShown(rowKey('trace', t.name)), (on) =>
              setShown([rowKey('trace', t.name)], on),
            ),
          )
        : [
            {
              label: 'No position loaded',
              disabled: 'Import position in Data setup',
              onSelect: () => undefined,
            },
          ],
    ),
  ]);
}

/** Footprints: the cala accept / reject labels drive the color and the visibility choices. */
export function footprintDisplay(hasCalaLabels: boolean): MenuEntry {
  return display('footprints', [
    category('Color', [
      one('By cell', footprintColor() === 'cell', () => setFootprintColor('cell')),
      one(
        'By cala label',
        footprintColor() === 'cala',
        () => setFootprintColor('cala'),
        hasCalaLabels ? undefined : 'No cala labels in this session',
      ),
    ]),
    ...(hasCalaLabels
      ? [
          category('Cell visibility', [
            one('All cells', cellVisibility() === 'all', () => setCellVisibility('all')),
            one('Hide rejected cells', cellVisibility() === 'hide-rejected', () =>
              setCellVisibility('hide-rejected'),
            ),
          ]),
        ]
      : []),
    { kind: 'separator' },
    many('Cell outlines', footprintShow.outlines, (on) => setFootprintShow('outlines', on)),
    many('Selected cell', footprintShow.selected, (on) => setFootprintShow('selected', on)),
  ]);
}

/** Arena: the path or the time in each bin, and which layers are drawn. */
export function arenaDisplay(arenaSet: boolean): MenuEntry {
  const needsArena = arenaSet ? undefined : 'Needs the arena set up';
  return display('arena', [
    category('Trajectory', [
      one('Path', trajMode() === 'path', () => setTrajMode('path')),
      one('Time in bin', trajMode() === 'time', () => setTrajMode('time'), needsArena),
    ]),
    category('Show', [
      many('Full session path', arenaShow.full, (on) => setArenaShow('full', on)),
      many('Selected window', arenaShow.window, (on) => setArenaShow('window', on)),
      many('Cursor', arenaShow.cursor, (on) => setArenaShow('cursor', on)),
      many(
        'Excluded regions',
        arenaShow.excluded,
        (on) => setArenaShow('excluded', on),
        needsArena,
      ),
    ]),
  ]);
}
