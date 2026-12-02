import type { Component } from 'solid-js';
import { Show } from 'solid-js';
import { StatusNote } from '@calab/ui';
import { startTutorial } from '@calab/tutorials';
import { trackEvent } from '@calab/community';
import { Box } from './Box.tsx';
import { ExampleMenu } from './ExampleMenu.tsx';
import { placeCellsTutorial } from '../tutorials/place-cells.ts';
import {
  busy,
  openError,
  openProjectFiles,
  pickProjectFolder,
  supportsFolderHandle,
} from '../lib/project-store.ts';

/**
 * Getting started: open an animal folder (a CaLab project made by cala, or any folder of
 * sessions) or a built-in example, and three guides. CaBaNA makes no projects of its own: the
 * folder is the project.
 */
export const Welcome: Component = () => (
  <main class="cabana-welcome" data-testid="project-open">
    <h1>Getting started</h1>
    <p class="cabana-welcome__lead">
      Relate calcium activity to behaviour: place cells, responses to behavioural states and to
      events, with shuffle-based nulls.
    </p>
    <div class="cabana-welcome__open">
      <Box title="Open an animal folder" class="cabana-welcome__card">
        <p>
          The folder of one animal: its sessions, cala and CaDecon results and behaviour files. Its
          inputs are found for you, session by session.
        </p>
        <div class="cabana-welcome__actions">
          <Show when={supportsFolderHandle()}>
            <button
              type="button"
              class="btn-primary"
              data-testid="open-folder"
              onClick={() => void pickProjectFolder()}
            >
              Open animal folder
            </button>
          </Show>
          <label class="btn-secondary cabana-file">
            {supportsFolderHandle() ? 'Open read-only' : 'Open animal folder (read-only)'}
            <input
              type="file"
              data-testid="project-folder-input"
              // @ts-expect-error non-standard directory picker attribute
              webkitdirectory=""
              onChange={(e) => void openProjectFiles([...(e.currentTarget.files ?? [])])}
            />
          </label>
        </div>
      </Box>
      <Box title="Try the example project" class="cabana-welcome__card">
        <p>
          A simulated animal made in this page, nothing downloaded: two 10 min open-field sessions
          with place, tone and zone cells. Each example plants one problem for CaBaNA to find.
        </p>
        <div class="cabana-welcome__actions">
          <ExampleMenu />
        </div>
      </Box>
    </div>
    <Show when={busy()}>{(b) => <p data-testid="open-busy">{b()}</p>}</Show>
    <Show when={openError()}>{(m) => <StatusNote tone="critical">{m()}</StatusNote>}</Show>
    <div class="cabana-welcome__guides">
      <Box title="Data requirements">
        <p>
          Per session: neural activity (CaDecon activity or cala traces), cala footprints and frame
          times, and behaviour (position, behavioural states, events) on the session clock.
          Behaviour files that are not imported yet are imported in Data setup.
        </p>
      </Box>
      <Box title="Analysis overview">
        <p>
          Place cells (spatial information), auROC (activity in a behavioural state against the
          rest) and PETH (responses around events). Each is tested against shuffled data, with
          corrected p-values.
        </p>
      </Box>
      <Box title="Quick start guide">
        <p>
          Open a folder or the tuned example, then follow the guided tour from a session to a
          place-cell result.
        </p>
        <button
          type="button"
          class="btn-secondary btn-small"
          onClick={() => {
            void trackEvent('tutorial_started', { tutorial_id: placeCellsTutorial.id });
            startTutorial(placeCellsTutorial);
          }}
        >
          Start the tour
        </button>
      </Box>
    </div>
  </main>
);
