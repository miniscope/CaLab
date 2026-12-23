import type { Component } from 'solid-js';
import { Show } from 'solid-js';
import { downloadBlob, downloadText } from '@calab/io';
import { Help } from './Help.tsx';
import { savePlaceRun } from '../lib/project-write.ts';
import { fieldsCsv, resultsCsv, resultsNpz } from '../lib/place-results.ts';
import {
  markSaved,
  openSavedRun,
  placeRun,
  savedRuns,
  type PlaceRunView,
} from '../lib/place-store.ts';
import { ExportBar, NoRunShown, QuickLookNote, SavedRuns } from './RunWorkspace.tsx';
import { PlaceOverview } from './PlaceOverview.tsx';
import { PlaceGallery } from './PlaceGallery.tsx';
import { PlaceInspector } from './PlaceInspector.tsx';
import { PlaceDetails } from './PlaceDetails.tsx';

/** Export buttons of a finished run and the save into the project. */
export const PlaceExport: Component<{ run: PlaceRunView }> = (props) => {
  const name = () => `${props.run.session.replace(/[^\w.-]+/g, '_')}-place`;
  return (
    <ExportBar
      testid="place"
      savedAs={props.run.savedAs}
      quickLook={props.run.quickLook}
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

/**
 * The place-cell results page of the selected session: the shown run's export and save bar, the
 * population, the rate maps, one cell and the run details, and the session's saved runs. Its
 * settings are in the Configure pop-up and its run button on the card.
 */
export const PlaceView: Component = () => (
  <div class="place-view" data-testid="place-view">
    <SavedRuns testid="place" runs={savedRuns()} onOpen={(id) => void openSavedRun(id)} />
    <Show when={placeRun()} fallback={<NoRunShown />}>
      {(run) => (
        <div class="place-results" data-testid="place-results">
          <QuickLookNote run={run()} />
          <PlaceExport run={run()} />
          <h3>Population</h3>
          <PlaceOverview run={run()} />
          <h3>
            Rate maps
            <Help label="About the rate maps">
              One map per cell: the cell's neural signal per second in each arena bin, from the time
              the animal spent there. All maps share one color range, so a color means the same rate
              on every map; a map above the range saturates.
            </Help>
          </h3>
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
