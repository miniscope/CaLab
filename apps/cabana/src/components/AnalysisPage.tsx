import type { Component } from 'solid-js';
import { For, Match, Show, Switch, createSignal, onMount } from 'solid-js';
import { notifyIfWaiting } from '../lib/tutorial-actions.ts';
import { ACTION_OPEN_PLACE_TAB } from '../tutorials/place-cells.ts';
import {
  ANALYSES,
  ANALYSIS_IDS,
  anyRunning,
  startBlock,
  type AnalysisId,
} from '../lib/analyses.ts';
import { batchAt, cancelBatch, startBatch } from '../lib/batch-run.ts';
import { analysisView, openResultsWindow, showAnalysisCards } from '../lib/nav-store.ts';
import { AnalysisCard } from './AnalysisCard.tsx';
import { ConfigureDialog } from './ConfigureDialog.tsx';
import { PlaceView } from './PlaceView.tsx';
import { AurocView } from './AurocView.tsx';
import { PethView } from './PethView.tsx';

const [chosen, setChosen] = createSignal<ReadonlySet<AnalysisId>>(new Set());

/** Run the chosen analyses one after another, in card order. */
async function runSelected(): Promise<void> {
  const ids = ANALYSIS_IDS.filter((id) => chosen().has(id) && startBlock(id) === null);
  await startBatch(
    ids.map((id) => ({ id, start: () => ANALYSES[id].start(), state: ANALYSES[id].state })),
  );
}

/** Stop the batch: the running analysis and every one after it. */
function cancelSelected(): void {
  cancelBatch(() => {
    for (const id of ANALYSIS_IDS) ANALYSES[id].cancel();
  });
}

/** One analysis's results page: its population, cells and run details, and "← Analysis". */
const ResultsPageOf: Component<{ id: AnalysisId }> = (p) => (
  <div class="analysis-results" data-testid={`analysis-results-${p.id}`}>
    <div class="analysis-results__bar">
      <button
        type="button"
        class="link-button"
        data-testid="back-to-analyses"
        onClick={showAnalysisCards}
      >
        ← Analysis
      </button>
      <h2 class="cabana-page__title">{ANALYSES[p.id].title} · results</h2>
      <button
        type="button"
        class="btn-secondary btn-small"
        data-testid={`open-window-${p.id}`}
        disabled={ANALYSES[p.id].run() === null}
        onClick={() => openResultsWindow(p.id)}
      >
        Results window
      </button>
    </div>
    <Switch>
      <Match when={p.id === 'place'}>
        <PlaceView />
      </Match>
      <Match when={p.id === 'auroc'}>
        <AurocView />
      </Match>
      <Match when={p.id === 'peth'}>
        <PethView />
      </Match>
    </Switch>
  </div>
);

/**
 * The Analysis step: a card per analysis (inputs, readiness, last run, Configure, Quick look,
 * View results, Run) and "Run selected"; or, after View results, one analysis's results page.
 */
export const AnalysisPage: Component = () => {
  const [configure, setConfigure] = createSignal<AnalysisId | null>(null);
  onMount(() => notifyIfWaiting(ACTION_OPEN_PLACE_TAB));
  const n = () => chosen().size;
  return (
    <Show
      when={analysisView()}
      fallback={
        <div class="cabana-analysis" data-testid="analysis-page">
          <div class="cabana-analysis__head">
            <div>
              <h2 class="cabana-page__title">Analysis</h2>
              <p class="cabana-page__lead">
                Set each analysis up with Configure, check it with a Quick look, then run it.
                Settings are project-wide.
              </p>
            </div>
            <Show
              when={batchAt() === null}
              fallback={
                <button
                  type="button"
                  class="btn-secondary"
                  data-testid="run-selected-cancel"
                  onClick={cancelSelected}
                >
                  Cancel Run selected ({ANALYSES[batchAt() as AnalysisId].title})
                </button>
              }
            >
              <button
                type="button"
                class="btn-primary"
                data-testid="run-selected"
                disabled={n() === 0 || anyRunning()}
                title={n() === 0 ? 'Tick "Include in Run selected" on a card first.' : undefined}
                onClick={() => void runSelected()}
              >
                Run selected ({n()})
              </button>
            </Show>
          </div>
          <div class="analysis-cards">
            <For each={ANALYSIS_IDS}>
              {(id) => (
                <AnalysisCard
                  id={id}
                  selected={chosen().has(id)}
                  onSelect={(on) =>
                    setChosen((s) => {
                      const next = new Set(s);
                      if (on) next.add(id);
                      else next.delete(id);
                      return next;
                    })
                  }
                  onConfigure={() => setConfigure(id)}
                />
              )}
            </For>
          </div>
          <Show when={configure()} keyed>
            {(id) => <ConfigureDialog id={id} onClose={() => setConfigure(null)} />}
          </Show>
        </div>
      }
    >
      {(id) => <ResultsPageOf id={id()} />}
    </Show>
  );
};
