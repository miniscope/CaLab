import { Show, type JSX } from 'solid-js';
import { CompactHeader, WorkerIndicator } from '@calab/ui';
import { backToStart, changeData } from '../../lib/leave.ts';
import { resolveWorkerCount } from '@calab/compute';
import { rawFile, effectiveShape, samplingRate, durationSeconds } from '../../lib/data-store.ts';
import { FeedbackMenu, CommunityAuthMenu } from '@calab/community-ui';
import { TutorialLauncher } from './TutorialLauncher.tsx';
import { formatDuration } from '@calab/core';
import { opened, projectSource } from '../../lib/project-store.ts';
import type { CellSelection } from '../../lib/project-source.ts';
import type { ProjectSource } from '../../lib/project-run.ts';

export interface CaDeconHeaderProps {
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  tutorialOpen?: boolean;
  onTutorialToggle?: () => void;
}

/** What a project load holds, in words: its stream, or "N sessions together (first to last)". */
function sourceLabel(s: ProjectSource): string {
  if (s.sessions.length === 1) return s.sessions[0].ref;
  const first = s.sessions[0].ref;
  const last = s.sessions[s.sessions.length - 1].ref;
  return `${s.sessions.length} sessions together (${first} to ${last})`;
}

/** The cells a project load took, in words: "QC-passing cells (2 of 4)", "all 4 cells". */
function cellsLoaded(s: CellSelection): string {
  if (s.pass_qc_only && s.qc_judged) return `QC-passing cells (${s.loaded} of ${s.in_export})`;
  return s.pass_qc_only
    ? `all ${s.loaded} cells (cala has no QC verdicts)`
    : `all ${s.loaded} cells (QC ignored)`;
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
        onBrandClick={backToStart}
        brandTitle="Back to CaDecon start (the loaded data stays; the run is cleared)"
        info={
          <>
            <Show when={rawFile()}>
              {(file) => <span class="compact-header__file">{file().name}</span>}
            </Show>
            <Show when={projectSource()}>
              {(src) => (
                <>
                  <span
                    class="compact-header__file"
                    data-testid="project-source"
                    title={`cala run ${src().source.calaRun}, ${src().source.array}; cell ids from ${src().source.idSpace}`}
                  >
                    {opened()?.project.project.name} &middot; {sourceLabel(src().source)}
                  </span>
                  <span class="compact-header__sep">&middot;</span>
                  <span
                    class="compact-header__file"
                    data-testid="project-loaded"
                    title="Which of cala's cells were loaded (the choice is in the run file)"
                  >
                    {cellsLoaded(src().source.selection)}
                  </span>
                </>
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
              <span>{Number(samplingRate()!.toFixed(2))} Hz</span>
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
            <button class="btn-secondary btn-small" onClick={changeData}>
              Change Data
            </button>
            <CommunityAuthMenu />
          </>
        }
      />
    </div>
  );
}
