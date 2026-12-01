import type { Component } from 'solid-js';
import { Show, createEffect, on } from 'solid-js';
import { downloadBlob, downloadText } from '@calab/io';
import { savePlaceRun } from '../lib/project-write.ts';
import { selected } from '../lib/project-store.ts';
import { params } from '../lib/settings-store.ts';
import { fieldsCsv, resultsCsv, resultsNpz } from '../lib/place-results.ts';
import {
  cancelPlaceRun,
  clearPlaceRun,
  markSaved,
  openSavedRun,
  placeRun,
  placeState,
  INFORMATION_ONLY_WARNING,
  runBlock,
  savedRuns,
  startPlaceRun,
  type PlaceRunView,
} from '../lib/place-store.ts';
import { PLACE_BLOCKS, PLACE_EXTRA_POINTERS, SettingsView } from './SettingsView.tsx';
import { ExportBar, RunPanel, SavedRuns, WarningList } from './RunWorkspace.tsx';
import { PlaceOverview } from './PlaceOverview.tsx';
import { PlaceGallery } from './PlaceGallery.tsx';
import { PlaceInspector } from './PlaceInspector.tsx';
import { PlaceDetails } from './PlaceDetails.tsx';

const SCOPE = {
  blocks: PLACE_BLOCKS,
  pointers: PLACE_EXTRA_POINTERS,
  title: 'Place-cell settings',
} as const;

/** Export buttons of a finished run and the save into the project. */
const PlaceExport: Component<{ run: PlaceRunView }> = (props) => {
  const name = () => `${props.run.session.replace(/[^\w.-]+/g, '_')}-place`;
  return (
    <ExportBar
      testid="place"
      savedAs={props.run.savedAs}
      save={() => savePlaceRun(props.run)}
      onSaved={markSaved}
    >
      <button
        type="button"
        class="btn-secondary"
        data-testid="export-csv"
        onClick={() =>
          downloadText(`${name()}-cells.csv`, resultsCsv(props.run.results, props.run.cellIds))
        }
      >
        Cells (CSV)
      </button>
      <button
        type="button"
        class="btn-secondary"
        data-testid="export-fields-csv"
        onClick={() =>
          downloadText(`${name()}-fields.csv`, fieldsCsv(props.run.results, props.run.cellIds))
        }
      >
        Place fields (CSV)
      </button>
      <button
        type="button"
        class="btn-secondary"
        data-testid="export-npz"
        onClick={() =>
          downloadBlob(
            `${name()}-cabana-results.npz`,
            new Blob([resultsNpz(props.run.results, props.run.cellIds) as BlobPart]),
          )
        }
      >
        Results (.npz)
      </button>
    </ExportBar>
  );
};

/** The place-cell workspace of the selected session: settings, run, and the results. */
export const PlaceView: Component = () => {
  // A run belongs to its session: switching sessions drops it.
  createEffect(on(selected, () => clearPlaceRun(), { defer: true }));
  const state = () => placeState();
  return (
    <div class="place-view" data-testid="place-view">
      <SettingsView scope={SCOPE} />
      <WarningList
        testid="place-live-warnings"
        items={params().place.rule === 'information' ? [INFORMATION_ONLY_WARNING] : []}
      />
      <RunPanel
        testid="place"
        label="Run place-cell analysis"
        state={state()}
        block={runBlock()}
        onStart={() => void startPlaceRun()}
        onCancel={cancelPlaceRun}
      />
      <SavedRuns testid="place" runs={savedRuns()} onOpen={(id) => void openSavedRun(id)} />
      <Show when={placeRun()}>
        {(run) => (
          <div class="place-results" data-testid="place-results">
            <PlaceExport run={run()} />
            <h3>Population</h3>
            <PlaceOverview run={run()} />
            <h3>Rate maps</h3>
            <PlaceGallery run={run()} />
            <h3>Cell</h3>
            <PlaceInspector run={run()} />
            <h3>Run details</h3>
            <PlaceDetails run={run()} />
          </div>
        )}
      </Show>
    </div>
  );
};
