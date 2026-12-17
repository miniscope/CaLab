import type { Component, JSX } from 'solid-js';
import { Show } from 'solid-js';
import { Dialog, Menu, type MenuItem } from '@calab/ui';
import { setExpandedBox } from '../lib/viz-popups.ts';
import type { ReviewBox } from '../lib/review-marks.ts';
import { Box } from './Box.tsx';
import { Help } from './Help.tsx';
import { ReviewButton } from './ReviewButton.tsx';

/** The titles of the four boxes, as shown in the box header and the large view. */
export const BOX_TITLE: Record<ReviewBox, string> = {
  footprints: 'Footprints',
  neural: 'Neural data',
  arena: 'Arena',
  behavior: 'Behavior and position',
};

export const DISPLAY_SETTINGS_SOON = 'Coming with display settings';

/**
 * One box of Data visualization: the title, its "i" help and pills, then "Mark reviewed" and an
 * Actions menu (the box's own entries, then Expand view). `expanded` shows the same box in a
 * large window; closing it returns to the grid with the window, cursor and cell unchanged.
 */
export const VizBox: Component<{
  box: ReviewBox;
  help: string;
  pills?: JSX.Element;
  /** The box's Actions entries; Expand view is added after them. */
  items?: readonly MenuItem[];
  /** One line under the header. */
  summary?: JSX.Element;
  expanded?: boolean;
  children: JSX.Element;
}> = (p) => {
  const items = (): MenuItem[] => {
    const own = [...(p.items ?? [])];
    if (p.expanded) return own;
    return [
      ...own,
      {
        label: 'Expand view',
        onSelect: () => setExpandedBox(p.box),
        separatorBefore: own.length > 0,
        testid: `${p.box}-expand`,
      },
    ];
  };
  const actions = () => (
    <>
      <ReviewButton box={p.box} />
      <Show when={items().length > 0}>
        <Menu label="Actions" alignEnd items={items()} testid={`${p.box}-actions`} />
      </Show>
    </>
  );
  return (
    <Show
      when={p.expanded}
      fallback={
        <Box
          title={BOX_TITLE[p.box]}
          help={p.help}
          pills={p.pills}
          actions={actions()}
          summary={p.summary}
          class="cabana-viz__box"
          testid={`${p.box}-box`}
        >
          {p.children}
        </Box>
      }
    >
      <Dialog
        closeIcon
        size="wide"
        title={BOX_TITLE[p.box]}
        chips={
          <>
            <Help label={`About ${BOX_TITLE[p.box]}`}>{p.help}</Help>
            {p.pills}
          </>
        }
        actions={actions()}
        note={p.summary}
        testid={`${p.box}-expanded`}
        onClose={() => setExpandedBox(null)}
      >
        <div class="cabana-viz__expanded">{p.children}</div>
      </Dialog>
    </Show>
  );
};
