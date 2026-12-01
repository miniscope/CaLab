import type { Component } from 'solid-js';
import { For, Show } from 'solid-js';
import { Badge, CompactHeader, StatusNote } from '@calab/ui';
import { isTutorialActive, startTutorial } from '@calab/tutorials';
import { trackEvent } from '@calab/community';
import { placeCellsTutorial } from './tutorials/place-cells.ts';
import {
  busy,
  closeProject,
  opened,
  openError,
  openProjectFiles,
  pickProjectFolder,
  selectSession,
  selected,
  sessions,
  supportsFolderHandle,
} from './lib/project-store.ts';
import './lib/cabana-app.ts';
import { SessionView } from './components/SessionView.tsx';
import { SettingsView } from './components/SettingsView.tsx';

/** The session table: one row per session with the status of each input. */
const App: Component = () => (
  <div class="cabana-app">
    <CompactHeader
      title="CaBaNA"
      actions={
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
      }
    />
    <main class="cabana-main">
      <Show
        when={opened()}
        fallback={
          <section data-testid="project-open">
            <h1>CaBaNA</h1>
            <Show when={supportsFolderHandle()}>
              <button type="button" onClick={() => void pickProjectFolder()}>
                Open animal folder
              </button>
            </Show>
            <input
              type="file"
              data-testid="project-folder-input"
              // @ts-expect-error non-standard directory picker attribute
              webkitdirectory=""
              onChange={(e) => void openProjectFiles([...(e.currentTarget.files ?? [])])}
            />
            <Show when={busy()}>{(b) => <p>{b()}</p>}</Show>
            <Show when={openError()}>{(m) => <StatusNote tone="critical">{m()}</StatusNote>}</Show>
          </section>
        }
      >
        {(p) => (
          <Show
            when={selected()}
            fallback={
              <section>
                <h1 data-testid="project-name">{p().folder.rootName}</h1>
                <button type="button" onClick={closeProject}>
                  Close
                </button>
                <table data-testid="session-table">
                  <thead>
                    <tr>
                      <th>Session</th>
                      <th>Activity</th>
                      <th>Footprints</th>
                      <th>Behaviour</th>
                      <th>CaBaNA</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={sessions()}>
                      {(s) => (
                        <tr data-testid="session-row">
                          <td>
                            <button
                              type="button"
                              class="link-button"
                              data-testid="open-session"
                              onClick={() => selectSession(s.session)}
                            >
                              {s.label ?? s.session}
                            </button>
                          </td>
                          <td>
                            <Badge tone={s.activity.status === 'ok' ? 'ok' : 'warning'}>
                              {s.activity.source ?? 'missing'} {s.activity.status}
                            </Badge>
                          </td>
                          <td>
                            <Badge tone={s.footprints.status === 'ok' ? 'ok' : 'warning'}>
                              {s.footprints.status}
                            </Badge>
                          </td>
                          <td>
                            <Badge tone={s.behavior.status === 'ok' ? 'ok' : 'warning'}>
                              {s.behavior.status}
                            </Badge>
                          </td>
                          <td>{s.cabana.state}</td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
                <h2>Settings</h2>
                <SettingsView />
              </section>
            }
          >
            <SessionView />
          </Show>
        )}
      </Show>
    </main>
  </div>
);

export default App;
