// App.tsx - Import flow orchestration using data store signals
// Conditionally renders components based on importStep

import type { Component } from 'solid-js';
import { Show, createEffect, createSignal, on } from 'solid-js';

import {
  DashboardPanel,
  VizLayout,
  DashboardShell,
  createDashboardSidebar,
  useLeaveGuard,
  confirmLeave,
} from '@calab/ui';
import { paramsUnsaved } from './lib/save-state.ts';
import { isAuthCallback, TrackedTutorialPanel } from '@calab/community-ui';
import { AuthCallback } from './components/auth/AuthCallback.tsx';
import { ParameterPanel } from './components/controls/ParameterPanel.tsx';
import { CellSelector } from './components/controls/CellSelector.tsx';
import { SubmitPanel } from './components/community/SubmitPanel.tsx';
import { CommunityBrowser } from './components/community/CommunityBrowser.tsx';
import { CaTuneHeader } from './components/layout/CompactHeader.tsx';
import { ImportOverlay } from './components/layout/ImportOverlay.tsx';
import { KernelDisplay } from './components/traces/KernelDisplay.tsx';
import { CardGrid } from './components/cards/CardGrid.tsx';
import { SidebarTabs, type SidebarTab } from './components/layout/SidebarTabs.tsx';
import { DatasetPanel } from './components/metrics/DatasetPanel.tsx';
import { computeOverview, overview } from './lib/overview-store.ts';
import { SpectrumPanel } from './components/spectrum/SpectrumPanel.tsx';
import { initSpectrumStore } from './lib/spectrum/spectrum-store.ts';

import { getBridgeUrl, startBridgeHeartbeat } from '@calab/io';
import {
  importStep,
  rawFile,
  parsedData,
  effectiveShape,
  samplingRate,
  resetImport,
  loadDemoData,
  loadFromBridge,
  bridgeUrl,
  bridgeExportDone,
} from './lib/data-store.ts';
import {
  tPeak,
  fwhm,
  lambda,
  filterEnabled,
  setSelectedCell,
  pinnedParams,
  pinCurrentSnapshot,
  unpinSnapshot,
} from './lib/viz-store.ts';
import {
  computeAndCacheRanking,
  updateCellSelection,
  selectionMode,
} from './lib/multi-cell-store.ts';
import { initCellSolveManager, solverFatalError } from './lib/cell-solve-manager.ts';
import { supabaseEnabled } from './lib/community/index.ts';
import { backendStatus } from './lib/solver-backend.ts';
import { BackendDevReadout } from './components/dev/BackendDevReadout.tsx';
import { isTutorialActive, startTutorial } from '@calab/tutorials';
import { getTutorialById, tutorials } from './lib/tutorial/content/index.ts';

import './styles/multi-trace.css';
import './styles/cards.css';

const BANNER_DISMISSED_KEY = 'catune-tutorial-dismissed';

function loadBannerDismissedState(): boolean {
  try {
    return localStorage.getItem(BANNER_DISMISSED_KEY) === 'true';
  } catch {
    return false;
  }
}

const App: Component = () => {
  // Magic-link callback: show lightweight confirmation instead of full app.
  // `isAuthCallback()` inspects window.location at mount time; the URL
  // doesn't change within a single component lifetime, so the early
  // return is safe.
  // eslint-disable-next-line solid/components-return-once
  if (isAuthCallback()) return <AuthCallback />;

  // Auto-load from Python bridge if ?bridge= URL param is present
  const bridgeUrlParam = getBridgeUrl();
  if (bridgeUrlParam) {
    void loadFromBridge(bridgeUrlParam).then(() => {
      // Start heartbeat only after a successful bridge load
      if (bridgeUrl()) startBridgeHeartbeat(bridgeUrlParam);
    });
  }

  const hasFile = () => !!rawFile() || !!parsedData();

  // Sidebar state — owned by the app, passed to DashboardShell & CaTuneHeader.
  const sidebar = createDashboardSidebar('dataset');
  const sidebarOpen = sidebar.open;
  const toggleSidebar = sidebar.toggle;

  // Surface the dataset overview once per loaded dataset, unless the user has
  // closed the sidebar this session.
  let revealedFor: unknown = null;
  createEffect(() => {
    const data = parsedData();
    if (!overview() || !data || data === revealedFor) return;
    revealedFor = data;
    sidebar.reveal('dataset');
  });

  // Tuned parameters not yet exported, sent to the bridge or submitted: leaving asks first.
  useLeaveGuard({
    unsaved: paramsUnsaved,
    unsavedMessage: "Your tuned parameters haven't been exported. Leave and lose them?",
  });

  // Tutorial panel state
  const [tutorialOpen, setTutorialOpen] = createSignal(false);

  // Export modal visibility (separate from bridgeExportDone so button stays disabled)
  const [exportModalOpen, setExportModalOpen] = createSignal(false);
  const closeExportModal = () => setExportModalOpen(false);
  createEffect(
    on(bridgeExportDone, (done) => {
      if (done) setExportModalOpen(true);
    }),
  );

  // First-time banner: show if not dismissed and data is loaded
  const [bannerDismissed, setBannerDismissed] = createSignal(loadBannerDismissedState());
  const showBanner = () => importStep() === 'ready' && !bannerDismissed();

  const dismissBanner = () => {
    setBannerDismissed(true);
    try {
      localStorage.setItem(BANNER_DISMISSED_KEY, 'true');
    } catch {
      /* ignore */
    }
  };

  const launchBasicsTutorial = () => {
    const basics = getTutorialById('basics');
    if (basics) {
      startTutorial(basics);
      dismissBanner();
      setTutorialOpen(false);
    }
  };

  // Close tutorial panel when a tutorial becomes active
  createEffect(
    on(isTutorialActive, (active) => {
      if (active) setTutorialOpen(false);
    }),
  );

  // Initialize cell solve manager and cell selection when data is ready
  createEffect(
    on(importStep, (currentStep) => {
      if (currentStep === 'ready') {
        const data = parsedData();
        const shape = effectiveShape();
        if (data && shape) {
          computeAndCacheRanking();
          updateCellSelection();
          initCellSolveManager();
          initSpectrumStore();
          // Shared SNR + flags for every cell (off-thread, cached). "By SNR" selection waits for it.
          void computeOverview().then(() => {
            if (selectionMode() === 'by-snr') updateCellSelection();
          });
        }
      }
    }),
  );

  return (
    <>
      {/* Tutorial panel -- shown when toggled */}
      <Show when={tutorialOpen()}>
        <TrackedTutorialPanel
          tutorials={tutorials}
          isDataReady={() => importStep() === 'ready'}
          onClose={() => setTutorialOpen(false)}
        />
      </Show>

      {/* First-time banner */}
      <Show when={showBanner()}>
        <div class="tutorial-banner">
          <span class="tutorial-banner__text">
            New to CaTune? Start with the basics tutorial to learn the parameter tuning workflow.
          </span>
          <div class="tutorial-banner__actions">
            <button class="btn-secondary btn-small" onClick={launchBasicsTutorial}>
              Start Tutorial
            </button>
            <button class="tutorial-banner__dismiss" onClick={dismissBanner} aria-label="Dismiss">
              &times;
            </button>
          </div>
        </div>
      </Show>

      {/* Bridge export success — modal popup */}
      <Show when={exportModalOpen()}>
        <div class="export-modal-backdrop" onClick={closeExportModal}>
          <div class="export-modal" onClick={(e) => e.stopPropagation()}>
            <button class="export-modal__close" onClick={closeExportModal} aria-label="Close">
              &times;
            </button>
            <p class="export-modal__heading text-success">Parameters exported to Python</p>
            <div class="export-modal__params info-summary">
              <span>peak: {(tPeak() * 1000).toFixed(1)}ms</span>
              <span class="info-summary__sep">&middot;</span>
              <span>FWHM: {(fwhm() * 1000).toFixed(1)}ms</span>
              <span class="info-summary__sep">&middot;</span>
              <span>lambda: {lambda().toExponential(2)}</span>
              <span class="info-summary__sep">&middot;</span>
              <span>{samplingRate()} Hz</span>
              <span class="info-summary__sep">&middot;</span>
              <span>filter: {filterEnabled() ? 'on' : 'off'}</span>
            </div>
            <p class="export-modal__body">
              You can return to your Python session — <code>tune()</code> has received your
              parameters.
            </p>
            <p class="export-modal__hint">
              Close this popup to continue adjusting parameters, but further changes won't
              auto-export back to Python.
            </p>
          </div>
        </div>
      </Show>

      {/* Dev-only solver backend readout (?backend=gpu) */}
      <Show when={importStep() === 'ready' && backendStatus().requested === 'gpu'}>
        <BackendDevReadout />
      </Show>

      {/* Import flow (full-page) OR Dashboard */}
      <Show
        when={importStep() === 'ready'}
        fallback={
          <ImportOverlay
            hasFile={hasFile()}
            onReset={() => confirmLeave() && resetImport()}
            onLoadDemo={(opts) => loadDemoData(opts)}
          />
        }
      >
        <DashboardShell
          sidebarOpen={sidebarOpen()}
          onToggleSidebar={toggleSidebar}
          header={
            <CaTuneHeader
              tutorialOpen={tutorialOpen}
              onTutorialToggle={() => setTutorialOpen((prev) => !prev)}
              sidebarOpen={sidebarOpen()}
              onToggleSidebar={toggleSidebar}
            />
          }
          sidebarWidth="clamp(400px, 30vw, 560px)"
          sidebarResizable
          sidebar={
            <SidebarTabs
              communityContent={supabaseEnabled ? () => <CommunityBrowser /> : undefined}
              spectrumContent={<SpectrumPanel />}
              datasetContent={<DatasetPanel />}
              activeTab={sidebar.tab() as SidebarTab}
              onTabChange={sidebar.setTab}
            />
          }
        >
          <VizLayout
            mode="dashboard"
            sidebar={
              <>
                <DashboardPanel id="parameters" variant="controls">
                  <ParameterPanel />
                </DashboardPanel>

                <DashboardPanel id="kernel" variant="data">
                  <KernelDisplay />
                </DashboardPanel>

                <DashboardPanel id="toolbar" variant="controls">
                  <div class="param-strip__toolbar">
                    <button
                      class={`btn-secondary btn-small ${pinnedParams() ? 'btn-active' : ''}`}
                      onClick={() => (pinnedParams() ? unpinSnapshot() : pinCurrentSnapshot())}
                      data-tutorial="pin-snapshot"
                    >
                      {pinnedParams() ? 'Unpin' : 'Pin'}
                    </button>
                    <Show when={pinnedParams()}>
                      {(params) => (
                        <span class="param-strip__pin-info">
                          {(params().tPeak * 1000).toFixed(0)}ms /{' '}
                          {(params().fwhm * 1000).toFixed(0)}ms
                        </span>
                      )}
                    </Show>
                    <SubmitPanel />
                  </div>
                </DashboardPanel>
              </>
            }
          >
            <Show when={solverFatalError()}>
              {(message) => (
                <div class="error-card" role="alert">
                  <span class="error-card__icon">!</span>
                  <span>
                    The solver workers failed, so traces can't be deconvolved. Try reloading the
                    page. ({message()})
                  </span>
                </div>
              )}
            </Show>
            <CellSelector />
            <CardGrid onCellClick={(idx) => setSelectedCell(idx)} />
          </VizLayout>
        </DashboardShell>
      </Show>
    </>
  );
};

export default App;
