import type { Component } from 'solid-js';
import { For } from 'solid-js';
import { FactTile } from '@calab/ui';
import { savedRuns } from '../lib/place-store.ts';
import { aurocSavedRuns } from '../lib/auroc-store.ts';
import { pethSavedRuns } from '../lib/peth-store.ts';
import { session } from '../lib/project-store.ts';
import { goTo } from '../lib/nav-store.ts';
import { Box } from './Box.tsx';
import { openAnalysis } from './AnalysisPage.tsx';

const ROWS = [
  { id: 'place', title: 'Place cells', runs: savedRuns },
  { id: 'auroc', title: 'auROC', runs: aurocSavedRuns },
  { id: 'peth', title: 'PETH', runs: pethSavedRuns },
] as const;

/**
 * The Results step: the session's saved runs per analysis, newest first. Each row opens the
 * analysis's page, where its saved runs reopen with their record.
 */
export const ResultsPage: Component = () => (
  <div class="cabana-results" data-testid="results-page">
    <h2 class="cabana-page__title">Results</h2>
    <div class="cabana-facts-grid">
      <FactTile label="Saved runs" value={String(ROWS.reduce((n, r) => n + r.runs().length, 0))} />
      <FactTile
        label="State"
        value={
          session()?.cabana.runs
            ? session()!.cabana.state === 'stale'
              ? 'inputs changed since'
              : 'current'
            : null
        }
        note="against the session's inputs"
      />
    </div>
    <Box title="Saved runs of this session" testid="results-table">
      <table class="cabana-table">
        <thead>
          <tr>
            <th>Analysis</th>
            <th>Latest run</th>
            <th>Runs</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <For each={ROWS}>
            {(r) => (
              <tr data-testid={`results-row-${r.id}`}>
                <td>{r.title}</td>
                <td class="cabana-mono">{r.runs()[0]?.run ?? 'none yet'}</td>
                <td>{r.runs().length}</td>
                <td>
                  <button
                    type="button"
                    class="btn-secondary btn-small"
                    data-testid={`results-open-${r.id}`}
                    onClick={() => {
                      openAnalysis(r.id);
                      goTo('analysis');
                    }}
                  >
                    {r.runs().length > 0 ? 'View results' : 'Set up'}
                  </button>
                </td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </Box>
  </div>
);
