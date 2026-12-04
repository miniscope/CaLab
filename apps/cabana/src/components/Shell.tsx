import type { Component } from 'solid-js';
import { Match, Show, Switch, createEffect, createMemo, createSignal, on } from 'solid-js';
import {
  ActionBar,
  CompactHeader,
  Dialog,
  Menu,
  StepNav,
  confirmLeave,
  useLeaveGuard,
  type StepNavItem,
} from '@calab/ui';
import { analysisRunning, resultsUnsaved } from '../lib/leave.ts';
import { isTutorialActive, startTutorial } from '@calab/tutorials';
import { trackEvent } from '@calab/community';
import { placeCellsTutorial } from '../tutorials/place-cells.ts';
import {
  closeProject,
  example,
  opened,
  prepared,
  selectSession,
  selected,
  session,
  sessions,
  sessionActivity,
} from '../lib/project-store.ts';
import {
  closeResultsWindow,
  goTo,
  resultsWindow,
  showAnalysisCards,
  step,
} from '../lib/nav-store.ts';
import { STEP_LABEL, nextStep, stepStatus, type Step } from '../lib/readiness.ts';
import { REVIEW_BOXES, reviewed } from '../lib/review-marks.ts';
import { folderWritable } from '../lib/project-write.ts';
import { clearPlaceRun, runBlock } from '../lib/place-store.ts';
import { aurocBlock, clearAurocRun } from '../lib/auroc-store.ts';
import { clearPethRun, pethBlock } from '../lib/peth-store.ts';
import { Welcome } from './Welcome.tsx';
import { ProjectPage } from './ProjectPage.tsx';
import { DataSetup } from './DataSetup.tsx';
import { DataViz } from './DataViz.tsx';
import { AnalysisPage } from './AnalysisPage.tsx';
import { ResultsPage } from './ResultsPage.tsx';
import { SettingsView } from './SettingsView.tsx';
import { ResultsWindow } from './ResultsWindow.tsx';
import { latestRuns } from '../lib/run-index.ts';

/** What the hint at the left of the bottom bar says on each step. */
const HINT: Record<Step, string> = {
  project: 'Open a session to work on it. The four steps act on the open session.',
  setup: 'Check that every input of the session is found.',
  viz: 'Move the mouse over a plot to read the time, position and behaviour at that moment.',
  analysis: 'Configure each analysis, check it with a Quick look, then run it.',
  results: 'The latest run of each analysis, and whether it still matches the settings.',
};

/** `1,234` for counts in the header. */
const count = (n: number) => n.toLocaleString('en-US');

/** The header's facts line: project · session · cells · frames · fps · length. */
const Facts: Component = () => {
  const activity = sessionActivity;
  const index = () => sessions().findIndex((s) => s.session === selected());
  const go = (d: number) => {
    const s = sessions()[index() + d];
    if (s) selectSession(s.session);
  };
  return (
    <span class="cabana-facts" data-testid="header-facts">
      <span data-testid="project-name">{opened()?.folder.rootName}</span>
      <Show when={session()}>
        {(s) => (
          <>
            <span class="cabana-facts__sep">·</span>
            <button
              type="button"
              class="cabana-facts__nav"
              aria-label="Previous session"
              disabled={index() <= 0}
              data-testid="session-prev"
              onClick={() => go(-1)}
            >
              ‹
            </button>
            <span data-testid="session-name">{s().label ?? s().session}</span>
            <button
              type="button"
              class="cabana-facts__nav"
              aria-label="Next session"
              disabled={index() >= sessions().length - 1}
              data-testid="session-next"
              onClick={() => go(1)}
            >
              ›
            </button>
          </>
        )}
      </Show>
      <Show when={activity()}>
        {(a) => (
          <>
            <span class="cabana-facts__sep">·</span>
            {count(a().cellIds.length)} cells · {count(a().frames)} fr · {a().fs.toFixed(0)} fps ·{' '}
            {((a().frameTimes[a().frames - 1] - a().frameTimes[0]) / 60).toFixed(1)} min
          </>
        )}
      </Show>
    </span>
  );
};

/**
 * The app's frame once a project is open: the header with the facts line and "Manage project",
 * the step sidebar (Project, then Data setup, Data visualization, Analysis and Results of the
 * selected session) and the bottom bar that names the next step. Without a project it shows
 * Getting started.
 */
export const Shell: Component = () => {
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  // A run belongs to its session: switching sessions drops the shown runs and their pages.
  createEffect(
    on(
      selected,
      () => {
        clearPlaceRun();
        clearAurocRun();
        clearPethRun();
        showAnalysisCards();
        closeResultsWindow();
      },
      { defer: true },
    ),
  );
  const analyses = () => [runBlock(), aurocBlock(), pethBlock()];
  const status = createMemo(() => {
    const p = opened();
    const s = session();
    return stepStatus({
      session: s,
      qc: prepared()?.qc?.report ?? null,
      reviewed: p && s ? reviewed(p.folder.rootName, s.session).length : 0,
      reviewTotal: REVIEW_BOXES.length,
      analysesReady: analyses().filter((b) => b === null).length,
      analysisTotal: analyses().length,
      latest: (() => {
        const l = Object.values(latestRuns()).filter((x) => x !== null);
        return {
          runs: l.length,
          needRerun: l.filter((x) => x.status.kind === 'needs-rerun').length,
        };
      })(),
    });
  });
  const items = (): StepNavItem[] => {
    const p = opened();
    const st = status();
    const closed = selected() === null ? 'Open a session first' : null;
    return [
      {
        id: 'project',
        label: 'Project',
        status: p ? `${p.folder.rootName} · ${sessions().length} sessions` : '',
        numbered: false,
        testid: 'step-project',
      },
      ...(['setup', 'viz', 'analysis', 'results'] as const).map((id) => ({
        id,
        label: STEP_LABEL[id],
        status: st[id],
        disabled: closed,
        testid: `step-${id}`,
      })),
    ];
  };
  const next = () => {
    const n = nextStep(step());
    return n && (n === 'project' || selected() !== null) ? n : null;
  };
  // Leaving the session (back to the project page, Close project) or the app drops its shown runs.
  useLeaveGuard({
    busy: analysisRunning,
    unsaved: resultsUnsaved,
    busyMessage: 'An analysis is running. Leave and lose it?',
  });
  const home = () => {
    if (selected() !== null && !confirmLeave()) return;
    selectSession(null);
    goTo('project');
  };
  const savedState = () =>
    example()
      ? 'Example project, not saved'
      : folderWritable()
        ? 'Settings save in the project'
        : 'Read-only: settings save as a config file';
  return (
    <div class="cabana-app">
      <CompactHeader
        title="CaBaNA"
        version={`CaLab ${import.meta.env.VITE_APP_VERSION || 'dev'}`}
        onBrandClick={opened() ? home : undefined}
        brandTitle="Back to the project page (the project stays open)"
        info={
          <Show when={opened()}>
            <Facts />
          </Show>
        }
        actions={
          <>
            <Show when={opened()}>
              <span class="cabana-saved" data-testid="saved-state">
                {savedState()}
              </span>
              <Menu
                label="Manage project"
                alignEnd
                testid="manage-project"
                items={[
                  {
                    label: 'Project settings and config files',
                    onSelect: () => setSettingsOpen(true),
                    testid: 'manage-settings',
                  },
                  {
                    label: 'Close project',
                    onSelect: () => confirmLeave() && closeProject(),
                    testid: 'manage-close',
                  },
                ]}
              />
            </Show>
            <button
              type="button"
              class="btn-secondary btn-small"
              data-tutorial="tutorial-launcher"
              data-testid="tutorial-start"
              disabled={isTutorialActive()}
              onClick={() => {
                void trackEvent('tutorial_started', { tutorial_id: placeCellsTutorial.id });
                startTutorial(placeCellsTutorial);
              }}
            >
              Tutorial
            </button>
          </>
        }
      />
      <Show when={opened()} fallback={<Welcome />}>
        <div class="cabana-shell">
          <aside class="cabana-shell__nav">
            <StepNav
              label="Steps"
              items={items()}
              active={step()}
              onSelect={(id) => {
                if (id === 'analysis') showAnalysisCards();
                goTo(id as Step);
              }}
            />
          </aside>
          <div class="cabana-shell__page">
            <main class="cabana-page" data-testid={`page-${step()}`}>
              <Switch>
                <Match when={step() === 'project' || selected() === null}>
                  <ProjectPage />
                </Match>
                <Match when={step() === 'setup'}>
                  <DataSetup />
                </Match>
                <Match when={step() === 'viz'}>
                  <DataViz />
                </Match>
                <Match when={step() === 'analysis'}>
                  <AnalysisPage />
                </Match>
                <Match when={step() === 'results'}>
                  <ResultsPage />
                </Match>
              </Switch>
            </main>
            <ActionBar
              label="Next step"
              summary={<span class="cabana-hint">{HINT[step()]}</span>}
              primary={
                <Show when={next()}>
                  {(n) => (
                    <button
                      type="button"
                      class="btn-primary"
                      data-testid="next-step"
                      onClick={() => goTo(n())}
                    >
                      Next: {STEP_LABEL[n()]}
                    </button>
                  )}
                </Show>
              }
            />
          </div>
        </div>
        <Show when={resultsWindow()} keyed>
          {(id) => <ResultsWindow id={id} />}
        </Show>
        <Show when={settingsOpen()}>
          <Dialog
            title="Project settings"
            size="wide"
            testid="project-settings"
            note="Every CaBaNA setting of the project, with where its value comes from. Analyses read them for every session."
            onClose={() => setSettingsOpen(false)}
          >
            <SettingsView
              scope={{
                blocks: ['preprocess', 'qc', 'null', 'inference', 'place', 'auroc', 'peth'],
                title: 'Settings',
              }}
            />
          </Dialog>
        </Show>
      </Show>
    </div>
  );
};
