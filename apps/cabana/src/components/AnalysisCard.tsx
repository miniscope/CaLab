import type { Component } from 'solid-js';
import { For, Show } from 'solid-js';
import { Menu, StatusNote } from '@calab/ui';
import { ANALYSES, chipFacts, inputChips, startBlock, type AnalysisId } from '../lib/analyses.ts';
import { batchAt } from '../lib/batch-run.ts';
import { latestRuns } from '../lib/run-index.ts';
import { runTypeText } from '../lib/headline.ts';
import { statusText } from '../lib/run-status.ts';
import { openAnalysisResults, openResultsWindow } from '../lib/nav-store.ts';
import { RunPanel } from './RunWorkspace.tsx';
import { Help } from './Help.tsx';

const HELP: Record<AnalysisId, string> = {
  place:
    "Finds cells whose neural signal depends on the animal's position. Spatial information and map stability are each tested against shifted copies of the cell's own neural signal, with correction across cells.",
  auroc:
    "Measures how well a cell's neural signal separates frames of one behavior from the rest or from another behavior (auROC, 0.5 is no separation), tested against shifted copies of the cell's signal.",
  peth: "Aligns every cell's neural signal to time markers and tests the response after each marker against the baseline before it, compared with shifted copies of the cell's signal.",
};

/** `Dec 1, 6:06 PM` for a run's time. */
export const runTime = (iso: string): string =>
  new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

/**
 * One analysis on the Analysis page: what it finds, the inputs it reads (found or not), whether
 * it can run now and why not, its latest run and that run's status, and its actions: Configure,
 * Quick look, View results, and Run (with progress and Cancel). The checkbox puts it in "Run
 * selected".
 */
export const AnalysisCard: Component<{
  id: AnalysisId;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onConfigure: () => void;
}> = (p) => {
  // The analysis is fixed for the component's life: its parent mounts one per id (keyed).
  // eslint-disable-next-line solid/reactivity
  const def = ANALYSES[p.id];
  const block = () => (batchAt() !== null ? 'Run selected is going.' : startBlock(p.id));
  const latest = () => latestRuns()[p.id];
  const hasRuns = () => latest() !== null;
  return (
    <section class="analysis-card" data-testid={`analysis-card-${p.id}`}>
      <header class="analysis-card__head">
        <div class="analysis-card__titlebar">
          <h3 class="analysis-card__title">{def.title}</h3>
          <Help label={`About ${def.title}`}>{HELP[p.id]}</Help>
        </div>
        <label class="analysis-card__select">
          <input
            type="checkbox"
            checked={p.selected}
            data-testid={`select-${p.id}`}
            onChange={(e) => p.onSelect(e.currentTarget.checked)}
          />{' '}
          Include in Run selected
        </label>
      </header>
      <p class="analysis-card__purpose">{def.purpose}</p>
      <ul class="analysis-card__chips" data-testid={`chips-${p.id}`}>
        <For each={inputChips(p.id, chipFacts())}>
          {(c) => (
            <li class="analysis-chip" classList={{ 'analysis-chip--missing': !c.ok }}>
              {c.ok ? '✓' : '✗'} {c.label}
            </li>
          )}
        </For>
      </ul>
      <p
        class="analysis-card__ready"
        classList={{ 'analysis-card__ready--blocked': startBlock(p.id) !== null }}
        data-testid={`ready-${p.id}`}
      >
        {def.block() ?? 'Ready to run'}
      </p>
      <p class="analysis-card__last" data-testid={`last-run-${p.id}`}>
        <Show when={latest()} fallback="No runs yet">
          {(l) => (
            <>
              Last run {runTime(l().created)} · {runTypeText(l().nShuffles, l().quickLook)} ·{' '}
              <Show when={l().status.kind !== 'quick-look'}>
                <span
                  class="run-status"
                  classList={{
                    'run-status--current': l().status.kind === 'current',
                    'run-status--rerun': l().status.kind === 'needs-rerun',
                  }}
                >
                  {statusText(l().status)}
                </span>
              </Show>{' '}
              <button
                type="button"
                class="link-button"
                data-testid={`open-results-${p.id}`}
                onClick={() => openAnalysisResults(p.id)}
              >
                Open results
              </button>
            </>
          )}
        </Show>
      </p>
      <Show when={def.liveWarnings().length > 0}>
        <div class="run-warnings" data-testid={`${p.id}-live-warnings`}>
          <For each={def.liveWarnings()}>{(w) => <StatusNote tone="warning">{w}</StatusNote>}</For>
        </div>
      </Show>
      <footer class="analysis-card__actions">
        <Menu
          label="Actions"
          testid={`actions-${p.id}`}
          items={[
            {
              label: 'Configure settings',
              testid: `configure-open-${p.id}`,
              onSelect: () => p.onConfigure(),
            },
            {
              label: 'Quick look',
              testid: `quick-look-${p.id}`,
              description:
                'Runs with the quick-look shuffle count to check the inputs and settings; never saved.',
              disabled: block(),
              onSelect: () => void def.start({ quickLook: true }),
            },
          ]}
        />
        <Menu
          label="View results"
          testid={`view-results-${p.id}`}
          items={[
            {
              label: 'Results window',
              disabled: hasRuns() ? undefined : 'No runs yet',
              onSelect: () => openResultsWindow(p.id),
              testid: `view-window-${p.id}`,
            },
            {
              label: 'Results page',
              onSelect: () => openAnalysisResults(p.id),
              testid: `view-page-${p.id}`,
            },
          ]}
        />
        <span class="analysis-card__run">
          <RunPanel
            testid={p.id}
            label="Run"
            state={def.state()}
            block={block()}
            onStart={() => void def.start()}
            onCancel={def.cancel}
          />
        </span>
      </footer>
    </section>
  );
};
