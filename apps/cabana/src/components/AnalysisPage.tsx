import type { Component } from 'solid-js';
import { Match, Switch, createSignal, onMount } from 'solid-js';
import { TabStrip } from '@calab/ui';
import { notifyIfWaiting } from '../lib/tutorial-actions.ts';
import { ACTION_OPEN_PLACE_TAB } from '../tutorials/place-cells.ts';
import { PlaceView } from './PlaceView.tsx';
import { AurocView } from './AurocView.tsx';
import { PethView } from './PethView.tsx';

const TABS = [
  { id: 'place', label: 'Place cells', testid: 'tab-place' },
  { id: 'auroc', label: 'auROC', testid: 'tab-auroc' },
  { id: 'peth', label: 'PETH', testid: 'tab-peth' },
] as const;

type TabId = (typeof TABS)[number]['id'];

const [tab, setTab] = createSignal<TabId>('place');

/** Show one analysis of the Analysis step (the Results step links here). */
export function openAnalysis(id: TabId): void {
  setTab(id);
  if (id === 'place') notifyIfWaiting(ACTION_OPEN_PLACE_TAB);
}

/** The Analysis step: one page per analysis (setup, run, results), chosen by tab. */
export const AnalysisPage: Component = () => {
  onMount(() => {
    if (tab() === 'place') notifyIfWaiting(ACTION_OPEN_PLACE_TAB);
  });
  return (
    <div class="cabana-analysis" data-testid="analysis-page">
      <h2 class="cabana-page__title">Analysis</h2>
      <TabStrip
        tabs={TABS.map((t) => ({ ...t }))}
        active={tab()}
        onSelect={(id) => openAnalysis(id as TabId)}
        aria-label="Analyses"
      />
      <div class="cabana-analysis__body">
        <Switch>
          <Match when={tab() === 'place'}>
            <PlaceView />
          </Match>
          <Match when={tab() === 'auroc'}>
            <AurocView />
          </Match>
          <Match when={tab() === 'peth'}>
            <PethView />
          </Match>
        </Switch>
      </div>
    </div>
  );
};
