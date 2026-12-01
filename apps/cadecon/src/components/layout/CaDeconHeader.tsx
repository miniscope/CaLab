import { Show, type JSX } from 'solid-js';
import { CompactHeader, WorkerIndicator } from '@calab/ui';
import { resolveWorkerCount } from '@calab/compute';
import {
  rawFile,
  effectiveShape,
  samplingRate,
  durationSeconds,
  resetImport,
} from '../../lib/data-store.ts';
import { FeedbackMenu, CommunityAuthMenu } from '@calab/community-ui';
import { TutorialLauncher } from './TutorialLauncher.tsx';
import { formatDuration } from '@calab/core';
import { opened, projectSource } from '../../lib/project-store.ts';

export interface CaDeconHeaderProps {
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  tutorialOpen?: boolean;
  onTutorialToggle?: () => void;
}

export function CaDeconHeader(props: CaDeconHeaderProps): JSX.Element {
  const workerCount = resolveWorkerCount();
  const durationDisplay = () => formatDuration(durationSeconds());
  const version = () => `CaLab ${import.meta.env.VITE_APP_VERSION || 'dev'}`;

  return (
    <div data-tutorial="header-bar" class="cadecon-header-wrap">
      <CompactHeader
        title="CaDecon"
        version={version()}
        info={
          <>
            <Show when={rawFile()}>
              {(file) => <span class="compact-header__file">{file().name}</span>}
            </Show>
            <Show when={projectSource()}>
              {(src) => (
                <span
                  class="compact-header__file"
                  data-testid="project-source"
                  title={`cala run ${src().source.calaRun}, ${src().source.array}; cell ids from ${src().source.idSpace}`}
                >
                  {opened()?.project.project.name} &middot; {src().source.ref}
                </span>
              )}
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
            {/* Trigger for the tutorial selection panel (state owned by App). */}
            <TutorialLauncher
              isOpen={() => !!props.tutorialOpen}
              onToggle={() => props.onTutorialToggle?.()}
            />
            <span data-tutorial="feedback-menu">
              <FeedbackMenu appId={__APP_ID__} />
            </span>
            <button
              class={`btn-secondary btn-small${props.sidebarOpen ? ' btn-active' : ''}`}
              data-tutorial="sidebar-toggle"
              aria-pressed={props.sidebarOpen ?? false}
              onClick={() => props.onToggleSidebar?.()}
            >
              Sidebar
            </button>
            <button class="btn-secondary btn-small" onClick={resetImport}>
              Change Data
            </button>
            <CommunityAuthMenu />
          </>
        }
      />
    </div>
  );
}
