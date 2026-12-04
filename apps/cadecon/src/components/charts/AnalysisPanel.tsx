/**
 * Tabbed analysis panel (top right of the dashboard):
 *  - Asymptote: small-multiples of the four signals that should stabilize.
 *  - Kernel: detailed kernel convergence (raw taus, per-subset scatter, GT overlay).
 *  - Sessions (a load of several sessions only): each session's activity, kernel
 *    reading, alpha ratio and QC count, and tau decay by session start.
 *  - Results: PVE vs SNR with the dataset-level ceiling, alpha and event rate.
 * Every tab stays mounted (display toggled) to preserve chart state across switches.
 * Asymptote is the default (it is what a fresh run shows); a run that finishes
 * moves the panel to Results. The model-free dataset overview lives in the
 * right sidebar's Dataset tab (components/overview/DatasetPanel.tsx).
 */

import { createEffect, createMemo, createSignal, For, on, Show, type JSX } from 'solid-js';
import { TabStrip } from '@calab/ui';
import { AsymptoteTrends } from './AsymptoteTrends.tsx';
import { KernelConvergence } from './KernelConvergence.tsx';
import { ResultsPanel } from '../distributions/ResultsPanel.tsx';
import { runState } from '../../lib/iteration-store.ts';
import { SessionsPanel } from '../sessions/SessionsPanel.tsx';
import { isJoint } from '../../lib/session-store.ts';
import { sessionsSummary } from '../../lib/session-display.ts';
import {
  analysisTabs,
  nextTabForRunState,
  shownTab,
  type AnalysisTab,
} from '../../lib/analysis-tab.ts';

interface TabEntry {
  id: AnalysisTab;
  label: string;
  content: () => JSX.Element;
}

const TABS: TabEntry[] = [
  { id: 'asymptote', label: 'Asymptote', content: () => <AsymptoteTrends /> },
  { id: 'kernel', label: 'Kernel', content: () => <KernelConvergence /> },
  {
    id: 'sessions',
    label: 'Sessions',
    content: () => <SessionsPanel summary={sessionsSummary()} />,
  },
  { id: 'results', label: 'Results', content: () => <ResultsPanel /> },
];

// Module-level so the selected tab survives the panel remounting.
const [activeTab, setActiveTab] = createSignal<AnalysisTab>('asymptote');

export function AnalysisPanel(): JSX.Element {
  const shown = createMemo(() => {
    const ids = analysisTabs(isJoint());
    return TABS.filter((t) => ids.includes(t.id));
  });
  const active = () => shownTab(activeTab(), isJoint());

  // A fresh run shows its convergence; a finished run shows its results.
  createEffect(
    on(runState, (state, prev) => {
      const next = nextTabForRunState(state, prev, active());
      if (next !== active()) setActiveTab(next);
    }),
  );

  return (
    <div class="analysis-panel" data-tutorial="kernel-convergence">
      <TabStrip
        class="analysis-panel__tabs"
        variant="caps"
        tabs={shown()}
        active={active()}
        onSelect={(id) => setActiveTab(id as AnalysisTab)}
      />
      <For each={TABS}>
        {(tab) => (
          <Show when={tab.id !== 'sessions' || isJoint()}>
            <div
              class="analysis-panel__content"
              role="tabpanel"
              aria-label={tab.label}
              style={{ display: active() === tab.id ? 'contents' : 'none' }}
            >
              {tab.content()}
            </div>
          </Show>
        )}
      </For>
    </div>
  );
}
