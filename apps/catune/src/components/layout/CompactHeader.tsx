import { Show, type Accessor, type JSX } from 'solid-js';
import { CompactHeader, WorkerIndicator, confirmLeave } from '@calab/ui';
import { resolveWorkerCount } from '@calab/compute';
import {
  rawFile,
  effectiveShape,
  samplingRate,
  durationSeconds,
  resetImport,
  backToStart,
} from '../../lib/data-store.ts';
import { clearMultiCellState } from '../../lib/multi-cell-store.ts';
import { resetSpectrumStore } from '../../lib/spectrum/spectrum-store.ts';
import { TutorialLauncher } from '../tutorial/TutorialLauncher.tsx';
import { FeedbackMenu, CommunityAuthMenu } from '@calab/community-ui';
import { formatDuration } from '@calab/core';

export interface CaTuneHeaderProps {
  tutorialOpen: Accessor<boolean>;
  onTutorialToggle: () => void;
  /** Whether the sidebar is currently open. */
  sidebarOpen?: boolean;
  /** Callback invoked when the user clicks the sidebar toggle. */
  onToggleSidebar?: () => void;
}

export function CaTuneHeader(props: CaTuneHeaderProps): JSX.Element {
  const handleChangeData = () => {
    if (!confirmLeave()) return;
    clearMultiCellState();
    resetSpectrumStore();
    resetImport();
  };

  const workerCount = resolveWorkerCount();

  const durationDisplay = () => formatDuration(durationSeconds());

  const version = () => `CaLab ${import.meta.env.VITE_APP_VERSION || 'dev'}`;

  return (
    <CompactHeader
      title="CaTune"
      version={version()}
      onBrandClick={backToStart}
      brandTitle="Back to CaTune start (the loaded data and parameters stay)"
      data-tutorial="header-bar"
      info={
        <>
          <Show when={rawFile()}>
            {(file) => <span class="compact-header__file">{file().name}</span>}
          </Show>
          <Show when={effectiveShape()}>
            {(shape) => (
              <>
                <span class="compact-header__sep">&middot;</span>
                <span>{shape()[0]} cells</span>
                <span class="compact-header__sep">&middot;</span>
                <span>{shape()[1].toLocaleString()} tp</span>
              </>
            )}
          </Show>
          <Show when={samplingRate()}>
            <span class="compact-header__sep">&middot;</span>
            <span>{samplingRate()} Hz</span>
          </Show>
          <Show when={durationDisplay()}>
            <span class="compact-header__sep">&middot;</span>
            <span>{durationDisplay()}</span>
          </Show>
          <span class="compact-header__sep">&middot;</span>
          <WorkerIndicator count={workerCount} />
        </>
      }
      actions={
        <>
          <FeedbackMenu appId={__APP_ID__} tutorialAnchor="feedback-menu" />
          <TutorialLauncher isOpen={props.tutorialOpen} onToggle={props.onTutorialToggle} />
          <button
            class={`btn-secondary btn-small${props.sidebarOpen ? ' btn-active' : ''}`}
            data-tutorial="sidebar-toggle"
            aria-pressed={props.sidebarOpen ?? false}
            onClick={() => props.onToggleSidebar?.()}
          >
            Sidebar
          </button>
          <button class="btn-secondary btn-small" onClick={handleChangeData}>
            Change Data
          </button>
          <CommunityAuthMenu />
        </>
      }
    />
  );
}
