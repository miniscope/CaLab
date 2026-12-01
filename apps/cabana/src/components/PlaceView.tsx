import type { Component } from 'solid-js';
import { For, Show, createEffect, createSignal, on } from 'solid-js';
import { downloadBlob, downloadText } from '@calab/io';
import { ProgressBar, StatusNote } from '@calab/ui';
import { savePlaceRun } from '../lib/project-write.ts';
import { selected } from '../lib/project-store.ts';
import { fieldsCsv, resultsCsv, resultsNpz } from '../lib/place-results.ts';
import {
  cancelPlaceRun,
  clearPlaceRun,
  markSaved,
  openSavedRun,
  placeRun,
  placeState,
  runBlock,
  savedRuns,
  startPlaceRun,
  type PlaceRunView,
} from '../lib/place-store.ts';
import { PLACE_BLOCKS, PLACE_EXTRA_POINTERS, SettingsView } from './SettingsView.tsx';
import { PlaceOverview } from './PlaceOverview.tsx';
import { PlaceGallery } from './PlaceGallery.tsx';
import { PlaceInspector } from './PlaceInspector.tsx';
import { PlaceDetails } from './PlaceDetails.tsx';

const SCOPE = {
  blocks: PLACE_BLOCKS,
  pointers: PLACE_EXTRA_POINTERS,
  title: 'Place-cell settings',
} as const;

/** Export and save buttons of a finished run. */
const ExportBar: Component<{ run: PlaceRunView }> = (props) => {
  const [note, setNote] = createSignal<{ tone: 'ok' | 'critical'; text: string } | null>(null);
  const name = () => `${props.run.session.replace(/[^\w.-]+/g, '_')}-place`;
  const save = async () => {
    try {
      const { run, inFolder } = await savePlaceRun(props.run);
      markSaved(run.run.id);
      setNote({
        tone: 'ok',
        text: inFolder
          ? `Saved as run ${run.run.id} in the project.`
          : `Run ${run.run.id} downloaded as a zip: unpack it into the animal folder.`,
      });
    } catch (e) {
      setNote({ tone: 'critical', text: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <div class="place-export" data-testid="place-export">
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
      <button
        type="button"
        class="btn-secondary"
        data-testid="save-run"
        disabled={props.run.savedAs !== null}
        onClick={() => void save()}
      >
        Save run into the project
      </button>
      <Show when={note()}>{(n) => <StatusNote tone={n().tone}>{n().text}</StatusNote>}</Show>
    </div>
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
      <div class="place-run" data-testid="place-run">
        <button
          type="button"
          class="btn-primary"
          data-testid="place-run-start"
          disabled={runBlock() !== null}
          title={runBlock() ?? undefined}
          onClick={() => void startPlaceRun()}
        >
          Run place-cell analysis
        </button>
        <Show when={state().state === 'running'}>
          {(() => {
            const s = () => state() as { done: number; total: number };
            return (
              <>
                <ProgressBar
                  fraction={s().total > 0 ? s().done / s().total : 0}
                  state="running"
                  label={`Shuffle ${s().done} of ${s().total}`}
                  testid="place-progress"
                />
                <button
                  type="button"
                  class="btn-secondary"
                  data-testid="place-run-cancel"
                  onClick={cancelPlaceRun}
                >
                  Cancel
                </button>
              </>
            );
          })()}
        </Show>
        <Show when={runBlock() !== null && state().state !== 'running'}>
          <span class="place-run__hint" data-testid="place-run-block">
            {runBlock()}
          </span>
        </Show>
        <Show when={state().state === 'cancelled'}>
          <StatusNote tone="warning">The run was cancelled.</StatusNote>
        </Show>
        <Show when={state().state === 'failed'}>
          <StatusNote tone="critical">{(state() as { error: string }).error}</StatusNote>
        </Show>
      </div>
      <Show when={savedRuns().length > 0}>
        <div class="place-saved" data-testid="place-saved">
          Saved runs:{' '}
          <For each={savedRuns()}>
            {(r) => (
              <button
                type="button"
                class="link-button"
                data-testid="open-saved-run"
                onClick={() => void openSavedRun(r.run)}
              >
                {r.run}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={placeRun()}>
        {(run) => (
          <div class="place-results" data-testid="place-results">
            <ExportBar run={run()} />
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
