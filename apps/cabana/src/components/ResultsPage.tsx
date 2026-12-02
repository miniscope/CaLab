import type { Component } from 'solid-js';
import { For, Show } from 'solid-js';
import { FactTile, Menu, StatusNote } from '@calab/ui';
import { ANALYSES, ANALYSIS_IDS } from '../lib/analyses.ts';
import { latestRuns, savedIndex } from '../lib/run-index.ts';
import { headline, runTypeText } from '../lib/headline.ts';
import { statusText } from '../lib/run-status.ts';
import {
  goTo,
  openAnalysisResults,
  openResultsWindow,
  showAnalysisCards,
} from '../lib/nav-store.ts';
import { runTime } from './AnalysisCard.tsx';
import { Box } from './Box.tsx';

/**
 * The Results step: one row per analysis with its latest run (shown or saved), the run's type,
 * whether it still matches the settings in force ("Current" or "Needs rerun" with the reason),
 * its headline and the number of saved runs; counters above (saved runs, and the latest runs by
 * status).
 */
export const ResultsPage: Component = () => {
  const counts = () => {
    const saved = ANALYSIS_IDS.reduce((n, id) => n + savedIndex().runs[id].length, 0);
    const latest = ANALYSIS_IDS.map((id) => latestRuns()[id]).filter((l) => l !== null);
    const kind = (k: string) => latest.filter((l) => l.status.kind === k).length;
    return {
      saved,
      current: kind('current'),
      rerun: kind('needs-rerun'),
      quick: kind('quick-look'),
    };
  };
  return (
    <div class="cabana-results" data-testid="results-page">
      <h2 class="cabana-page__title">Results</h2>
      <div class="cabana-facts-grid" data-testid="results-counters">
        <FactTile label="Saved runs" value={String(counts().saved)} />
        <FactTile label="Current" value={String(counts().current)} note="latest runs" />
        <FactTile label="Need rerun" value={String(counts().rerun)} note="latest runs" />
        <FactTile
          label="Quick looks"
          value={String(counts().quick)}
          note="latest runs, never saved"
        />
      </div>
      <Box title="Latest run of each analysis" testid="results-table">
        <table class="cabana-table">
          <thead>
            <tr>
              <th>Analysis</th>
              <th>Latest run</th>
              <th>Type</th>
              <th>Settings</th>
              <th>Result</th>
              <th>Saved runs</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <For each={ANALYSIS_IDS}>
              {(id) => {
                const l = () => latestRuns()[id];
                return (
                  <tr data-testid={`results-row-${id}`}>
                    <td>{ANALYSES[id].title}</td>
                    <td class="cabana-mono">
                      {l() ? `${runTime(l()!.created)}${l()!.run ? '' : ' (not saved)'}` : '—'}
                    </td>
                    <td>
                      <Show when={l()}>
                        {(x) => (
                          <span class="cabana-dialog-chip">
                            {runTypeText(x().nShuffles, x().quickLook)}
                          </span>
                        )}
                      </Show>
                    </td>
                    <td data-testid={`results-status-${id}`}>
                      <Show when={l()} fallback="No runs yet">
                        {(x) => (
                          <span
                            class="run-status"
                            classList={{
                              'run-status--current': x().status.kind === 'current',
                              'run-status--rerun': x().status.kind === 'needs-rerun',
                            }}
                          >
                            {statusText(x().status)}
                          </span>
                        )}
                      </Show>
                    </td>
                    <td data-testid={`results-headline-${id}`}>
                      <Show
                        when={l()}
                        fallback={
                          <button
                            type="button"
                            class="link-button"
                            data-testid={`results-setup-${id}`}
                            onClick={() => {
                              showAnalysisCards();
                              goTo('analysis');
                            }}
                          >
                            Set up in Analysis
                          </button>
                        }
                      >
                        {(x) => headline(x().record)}
                      </Show>
                    </td>
                    <td>{savedIndex().runs[id].length}</td>
                    <td>
                      <Menu
                        label="View results"
                        alignEnd
                        testid={`results-open-${id}`}
                        items={[
                          {
                            label: 'Results window',
                            disabled: l() ? undefined : 'No runs yet',
                            onSelect: () => {
                              const x = l();
                              if (x?.run && ANALYSES[id].run()?.savedAs !== x.run)
                                void ANALYSES[id]
                                  .openSaved(x.run)
                                  .then(() => openResultsWindow(id));
                              else openResultsWindow(id);
                            },
                            testid: `results-window-${id}`,
                          },
                          {
                            label: 'Open in Analysis',
                            onSelect: () => openAnalysisResults(id),
                            testid: `results-page-${id}`,
                          },
                        ]}
                      />
                    </td>
                  </tr>
                );
              }}
            </For>
          </tbody>
        </table>
        <p class="cabana-hint">
          A rerun keeps the old run; both stay listed. The Results window shows one run: pick
          another saved run there.
        </p>
      </Box>
      <Show when={savedIndex().notes.length > 0}>
        <For each={savedIndex().notes}>{(n) => <StatusNote tone="warning">{n}</StatusNote>}</For>
      </Show>
    </div>
  );
};
