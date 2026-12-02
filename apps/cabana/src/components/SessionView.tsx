import type { Component } from 'solid-js';
import { Match, Show, Switch, createSignal } from 'solid-js';
import { Badge, TabStrip } from '@calab/ui';
import { load, prepared, preparing, selectSession, session } from '../lib/project-store.ts';
import { Timeline } from './Timeline.tsx';
import { PositionQcView } from './PositionQcView.tsx';
import { ArenaView } from './ArenaView.tsx';
import { BehaviorImportView } from './BehaviorImportView.tsx';
import { notifyIfWaiting } from '../lib/tutorial-actions.ts';
import { ACTION_OPEN_PLACE_TAB } from '../tutorials/place-cells.ts';
import { PlaceView } from './PlaceView.tsx';
import { AurocView } from './AurocView.tsx';
import { PethView } from './PethView.tsx';
import { SettingsView } from './SettingsView.tsx';

const TABS = [
  { id: 'timeline', label: 'Timeline', testid: 'tab-timeline' },
  { id: 'qc', label: 'Position QC', testid: 'tab-qc' },
  { id: 'arena', label: 'Arena', testid: 'tab-arena' },
  { id: 'behavior', label: 'Behaviour', testid: 'tab-behavior' },
  { id: 'place', label: 'Place cells', testid: 'tab-place' },
  { id: 'auroc', label: 'auROC', testid: 'tab-auroc' },
  { id: 'peth', label: 'PETH', testid: 'tab-peth' },
  { id: 'settings', label: 'Settings', testid: 'tab-settings' },
] as const;

type TabId = (typeof TABS)[number]['id'];

/** One session: its timeline, position checks, arena, behaviour import, the analyses and the settings. */
export const SessionView: Component = () => {
  const [tab, setTab] = createSignal<TabId>('timeline');
  const flagged = () => {
    const r = prepared()?.qc?.report;
    return r
      ? [r.lost_status, r.gap_status, r.dropped_status, r.jump_status, r.fast_status].filter(
          (s) => s === 'flagged',
        ).length
      : 0;
  };
  return (
    <section class="session-view" data-testid="session-view">
      <div class="session-view__head">
        <button
          type="button"
          class="btn-secondary"
          data-testid="back"
          onClick={() => selectSession(null)}
        >
          All sessions
        </button>
        <h2>{session()?.label ?? session()?.session}</h2>
        <Show when={load().state === 'loading' || preparing()}>
          <Badge tone="neutral">reading</Badge>
        </Show>
        <Show when={flagged() > 0}>
          <Badge tone="warning">{flagged()} position checks flagged</Badge>
        </Show>
      </div>
      <TabStrip
        tabs={TABS.map((t) => ({ ...t }))}
        active={tab()}
        onSelect={(id) => {
          setTab(id as TabId);
          if (id === 'place') notifyIfWaiting(ACTION_OPEN_PLACE_TAB);
        }}
        aria-label="Session views"
      />
      <div class="session-view__body">
        <Switch>
          <Match when={tab() === 'timeline'}>
            <Timeline />
          </Match>
          <Match when={tab() === 'qc'}>
            <PositionQcView />
          </Match>
          <Match when={tab() === 'arena'}>
            <ArenaView />
          </Match>
          <Match when={tab() === 'behavior'}>
            <BehaviorImportView />
          </Match>
          <Match when={tab() === 'place'}>
            <PlaceView />
          </Match>
          <Match when={tab() === 'auroc'}>
            <AurocView />
          </Match>
          <Match when={tab() === 'peth'}>
            <PethView />
          </Match>
          <Match when={tab() === 'settings'}>
            <SettingsView />
          </Match>
        </Switch>
      </div>
    </section>
  );
};
