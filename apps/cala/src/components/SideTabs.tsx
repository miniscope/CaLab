import { Show, type JSX } from 'solid-js';
import { DashboardPanel, Tabs, type TabItem } from '@calab/ui';
import type { CellStore } from '../lib/cell-store.ts';
import type { FrameSourceInfo } from '../lib/frame-source.ts';
import type { PipelineStore } from '../lib/pipeline-store.ts';
import type { ViewerStore } from '../lib/viewer-store.ts';
import { CorrDistancePanel } from './CorrDistancePanel.tsx';
import { FlatFieldPanel } from './FlatFieldPanel.tsx';
import { FrameViewer } from './FrameViewer.tsx';
import { HistoryTab, type HistoryUi } from './HistoryPanel.tsx';
import { QcTable, type QcTableState } from './QcTable.tsx';

/**
 * The right-hand column under the run rail: one row of tabs (Run, Cell, QC,
 * History, Compute, Settings, then "More ▾" holding the diagnostics), one panel
 * at a time with the column's whole height. Arrow keys move between the tabs.
 *
 * Panels mount only while shown, except those whose state would be lost or
 * that act on the run (`keepMounted` on the tab): Run (Extract), Cell (the
 * trace window, the footprint version), Compute (the Speed control holds the
 * target at Max while look-back is blocked), Settings (Find new cells) and Raw
 * file (its held display range).
 */
export function SideColumn(props: {
  tabs: TabItem[];
  active: string;
  onActive: (id: string) => void;
}): JSX.Element {
  return (
    <>
      <DashboardPanel id="side-tabs" variant="data" class="cala-side-tabs">
        <Tabs
          tabs={props.tabs}
          active={props.active}
          onChange={props.onActive}
          keepMounted={false}
          barClass="cala-side-tabs__bar"
          panelClass="cala-side-tabs__panel scroll-region"
          panelDisplay="flex"
          aria-label="Panels"
          idBase="cala-side"
          moreTestid="tab-more"
        />
      </DashboardPanel>
    </>
  );
}

/**
 * The pipeline-detail tabs after Run and Cell: QC, History, Compute and Settings
 * in the row (the last two only when given), then the diagnostics under More:
 * Correlation, Flat field, Raw file, and Recording for a saved result (which has
 * no Compute, Settings or Raw file). While History is expanded into the large
 * area, its tab holds the field of view instead.
 */
export function detailTabs(props: {
  /** The live pipeline (absent: a saved result; give `flatField` and `recording`). */
  store?: PipelineStore;
  cells: CellStore;
  /** The QC table's sort and filter (kept while its tab is hidden). */
  qc: QcTableState;
  /** The open recording, for the Raw file tab (absent: no such tab). */
  viewer?: ViewerStore;
  /** The open recording's facts (absent: give `recording`). */
  info?: FrameSourceInfo;
  /** Contents of the Flat field tab instead of the live one, and the Recording tab (a saved result). */
  flatField?: () => JSX.Element;
  recording?: () => JSX.Element;
  /** The Compute tab's content (the live run; absent: no such tab). */
  compute?: () => JSX.Element;
  /** The Settings tab's content (the live run; absent: no such tab). */
  settings?: () => JSX.Element;
  ui: HistoryUi;
  /** The field of view, shown in the History tab while History is expanded. */
  fov: () => JSX.Element;
}): TabItem[] {
  const attention = () => props.ui.run.attention().size > 0;
  // The tabs are built once per mount: the live pipeline or one saved result.
  /* eslint-disable solid/reactivity */
  const store = props.store;
  return [
    {
      id: 'qc',
      label: 'QC',
      title: 'Every cell with its QC metrics',
      testid: 'tab-qc',
      content: () => <QcTable cells={props.cells} state={props.qc} />,
    },
    {
      id: 'history',
      label: (
        <>
          History
          <Show when={attention()}>
            <span class="cala-history__dot" aria-hidden="true" />
          </Show>
        </>
      ),
      testid: 'tab-history',
      content: () => (
        <Show
          when={!props.ui.expanded()}
          fallback={<div class="cala-details__fov">{props.fov()}</div>}
        >
          <HistoryTab ui={props.ui} />
        </Show>
      ),
    },
    ...(props.compute
      ? [
          {
            id: 'compute',
            label: 'Compute',
            title: 'Speed, the workers and the time per frame',
            testid: 'tab-compute',
            keepMounted: true,
            content: props.compute,
          },
        ]
      : []),
    ...(props.settings
      ? [
          {
            id: 'settings',
            label: 'Settings',
            title: 'The settings the run used, and the recording',
            testid: 'tab-settings',
            keepMounted: true,
            content: props.settings,
          },
        ]
      : []),
    {
      id: 'corr',
      label: 'Correlation',
      title: 'Pairwise trace correlation against distance: a check for incomplete demixing',
      testid: 'tab-corr',
      more: true,
      content: () => <CorrDistancePanel cells={props.cells} />,
    },
    {
      id: 'flatfield',
      label: 'Flat field',
      testid: 'tab-flatfield',
      more: true,
      content: () =>
        store ? (
          <FlatFieldPanel
            store={store}
            width={props.info?.width ?? 0}
            height={props.info?.height ?? 0}
          />
        ) : (
          props.flatField?.()
        ),
    },
    // A live stream has no file to scrub through (the recording is opened once
    // per mount, so this is read once on purpose). Kept mounted: its held
    // display range would be lost.
    ...(props.info?.live || !props.viewer
      ? []
      : [
          {
            id: 'raw',
            label: 'Raw file',
            testid: 'tab-raw',
            more: true,
            keepMounted: true,
            content: () => <FrameViewer store={props.viewer!} />,
          },
        ]),
    ...(props.recording
      ? [
          {
            id: 'recording',
            label: 'Recording',
            testid: 'tab-recording',
            more: true,
            content: props.recording,
          },
        ]
      : []),
  ];
  /* eslint-enable solid/reactivity */
}
