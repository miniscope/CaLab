import { beforeEach, describe, expect, it } from 'vitest';
import type { MenuCategory, MenuEntry, MenuMany, MenuOne } from '@calab/ui';
import type { PreparedBehavior } from '../prepare-behavior.ts';
import { frameLabelBouts, frameLabelLanes, legendItems, plotRows } from '../behavior-rows.ts';
import {
  arenaShow,
  cellDrawn,
  cellVisibility,
  footprintColor,
  hidden,
  isShown,
  resetDisplay,
  rowKey,
  setShown,
  trajMode,
} from '../viz-display.ts';
import { arenaDisplay, behaviorDisplay, footprintDisplay, neuralDisplay } from '../viz-menus.ts';

const labels = {
  frames: [0, 1, 2, 3, 4, 5],
  timesS: Float64Array.from([0, 1, 2, 3, 4, 5]),
  columns: [
    { name: 'moving', kind: 'binary' as const, values: [0, 1, 1, 0, 1, null] },
    { name: 'zone', kind: 'categorical' as const, values: ['a', 'a', 'b', 'b', null, 'a'] },
    { name: 'dff', kind: 'signal' as const, values: [0, 0, 0, 0, 0, 0] },
  ],
};
const prepared = {
  pre: {},
  epochs: [{ name: 'bouts', exclusive: true, bouts: [{ label: 'x', start_s: 0, stop_s: 1 }] }],
  markers: [{ name: 'cues', events: [{ label: 'tone', time_s: 2 }] }],
  frameLabels: labels,
} as unknown as PreparedBehavior;

/** The entries of the category named `path` in a Display settings entry. */
function inside(entry: MenuEntry, ...path: string[]): readonly MenuEntry[] {
  let items = (entry as MenuCategory).items;
  for (const name of path)
    items = (items.find((e) => e.kind === 'category' && e.label === name) as MenuCategory).items;
  return items;
}
const named = <T extends MenuEntry>(items: readonly MenuEntry[], label: string): T =>
  items.find((e) => 'label' in e && e.label === label) as T;

beforeEach(resetDisplay);

describe('frame label rows', () => {
  it('turns a binary column into bouts of "on" rows', () => {
    expect(frameLabelBouts(labels, 'moving')).toEqual([
      { label: 'moving', start_s: 1, stop_s: 3 },
      { label: 'moving', start_s: 4, stop_s: 5 },
    ]);
  });

  it('turns a categorical column into one bout per run of a value, broken by missing rows', () => {
    expect(frameLabelBouts(labels, 'zone')).toEqual([
      { label: 'a', start_s: 0, stop_s: 2 },
      { label: 'b', start_s: 2, stop_s: 4 },
      { label: 'a', start_s: 5, stop_s: 6 },
    ]);
  });

  it('draws binary and categorical columns as lanes and leaves signal columns out', () => {
    expect(frameLabelLanes(prepared).map((l) => l.name)).toEqual(['moving', 'zone']);
    expect(frameLabelLanes(null)).toEqual([]);
  });

  it('lists traces, epoch sets, frame labels and markers in drawing order', () => {
    expect(plotRows(prepared).map((r) => r.key)).toEqual([
      'trace:x',
      'trace:y',
      'trace:speed',
      'epoch:bouts',
      'label:moving',
      'label:zone',
      'marker:cues',
    ]);
  });
});

describe('display state', () => {
  it('starts with every row shown and hides a key until it is shown again', () => {
    expect(isShown('epoch:bouts')).toBe(true);
    setShown(['epoch:bouts', 'trace:y'], false);
    expect(isShown('epoch:bouts')).toBe(false);
    expect(isShown('label:new')).toBe(true);
    setShown(['epoch:bouts'], true);
    expect([...hidden()]).toEqual(['trace:y']);
  });

  it('drops a rejected cell only when hiding rejected cells, and never a picked one', () => {
    expect(cellDrawn('fail', 'all', false)).toBe(true);
    expect(cellDrawn('fail', 'hide-rejected', false)).toBe(false);
    expect(cellDrawn('fail', 'hide-rejected', true)).toBe(true);
    expect(cellDrawn('pass', 'hide-rejected', false)).toBe(true);
  });
});

describe('Display settings menus bind to the state', () => {
  it('Shown rows: Hide all and Show all drive the same keys as the row checkboxes', () => {
    const rows = plotRows(prepared);
    const items = () => inside(behaviorDisplay(rows), 'Shown rows');
    expect(items().map((e) => ('label' in e ? e.label : e.kind))).toEqual([
      'Show all',
      'Hide all',
      'Epochs and frame labels',
      'bouts',
      'moving',
      'zone',
      'Time markers',
      'cues',
    ]);
    (named(items(), 'Hide all') as { onSelect: () => void }).onSelect();
    expect(named<MenuMany>(items(), 'moving').checked).toBe(false);
    expect(isShown(rowKey('trace', 'x'))).toBe(true);
    named<MenuMany>(items(), 'moving').onToggle(true);
    expect(named<MenuMany>(items(), 'moving').checked).toBe(true);
    expect(isShown('label:zone')).toBe(false);
    (named(items(), 'Show all') as { onSelect: () => void }).onSelect();
    expect(hidden().size).toBe(0);
  });

  it('Traces: x, y and speed checkboxes', () => {
    const t = () => inside(behaviorDisplay(plotRows(prepared)), 'Traces');
    expect(t().map((e) => ('label' in e ? e.label : ''))).toEqual([
      'x (cm)',
      'y (cm)',
      'speed (cm/s)',
    ]);
    named<MenuMany>(t(), 'speed (cm/s)').onToggle(false);
    expect(isShown('trace:speed')).toBe(false);
  });

  it('Heat map signal: only the loaded signal can be chosen', () => {
    const items = inside(neuralDisplay('events'), 'Heat map signal') as MenuOne[];
    expect(items.map((i) => [i.label, i.checked, i.disabled ?? null])).toEqual([
      ['Deconvolved events', true, null],
      ['Fluorescence traces', false, 'not loaded'],
      ['Raw fluorescence', false, 'not loaded'],
    ]);
  });

  it('Footprints: cala label choices are disabled or absent without cala labels', () => {
    const none = footprintDisplay(false);
    expect(named<MenuOne>(inside(none, 'Color'), 'By cala label').disabled).toMatch(
      /No cala labels/,
    );
    expect(
      (none as MenuCategory).items.some(
        (e) => e.kind === 'category' && e.label === 'Cell visibility',
      ),
    ).toBe(false);
    const some = footprintDisplay(true);
    named<MenuOne>(inside(some, 'Color'), 'By cala label').onSelect();
    named<MenuOne>(inside(some, 'Cell visibility'), 'Hide rejected cells').onSelect();
    expect(footprintColor()).toBe('cala');
    named<MenuOne>(inside(some, 'Color'), 'By cell').onSelect();
    expect([footprintColor(), cellVisibility()]).toEqual(['cell', 'hide-rejected']);
  });

  it('Arena: Time in bin and Excluded regions need the arena set up', () => {
    const off = arenaDisplay(false);
    expect(named<MenuOne>(inside(off, 'Trajectory'), 'Time in bin').disabled).toBe(
      'Needs the arena set up',
    );
    const on = arenaDisplay(true);
    named<MenuOne>(inside(on, 'Trajectory'), 'Time in bin').onSelect();
    named<MenuMany>(inside(on, 'Show'), 'Cursor').onToggle(false);
    expect([trajMode(), arenaShow.cursor]).toEqual(['time', false]);
  });

  it('the legend lists the same rows and follows the menu, and the menu follows the legend', () => {
    const rows = plotRows(prepared);
    const legend = () => legendItems(rows);
    expect(legend().map((i) => i.title)).toEqual([
      'x (cm)',
      'y (cm)',
      'speed (cm/s)',
      'bouts',
      'moving',
      'zone',
      'cues',
    ]);
    expect(legend().every((i) => i.checked)).toBe(true);
    // The menu hides a row: the legend checkbox clears.
    const traces = () => inside(behaviorDisplay(rows), 'Traces');
    named<MenuMany>(traces(), 'y (cm)').onToggle(false);
    expect(legend().find((i) => i.key === 'trace:y')?.checked).toBe(false);
    // The legend hides a row: the menu checkbox clears.
    setShown(['label:zone'], false);
    const lanes = inside(behaviorDisplay(rows), 'Shown rows');
    expect(named<MenuMany>(lanes, 'zone').checked).toBe(false);
  });
});
