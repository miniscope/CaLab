import type { Component } from 'solid-js';
import { For, Show } from 'solid-js';
import { Badge, StatusNote, type StatusTone } from '@calab/ui';
import { isCabanaFolder, opened, selectSession, selected, sessions } from '../lib/project-store.ts';
import { goTo } from '../lib/nav-store.ts';
import { defaultsNote } from '../lib/settings-store.ts';
import type { InputStatus } from '../lib/resolve-inputs.ts';
import { Box } from './Box.tsx';
import { ExampleMenu } from './ExampleMenu.tsx';
import { ExampleNote } from './ExampleNote.tsx';

const tone = (s: InputStatus | 'importable'): StatusTone =>
  s === 'ok' ? 'ok' : s === 'missing' || s === 'blocked' ? 'critical' : 'warning';

/**
 * The Project page: one row per session of the animal folder, with the state of each resolved
 * input and of the session's CaBaNA runs. "Open" selects the session the four steps act on. An
 * open example says that it is not saved and offers to save a copy.
 */
export const ProjectPage: Component = () => (
  <div class="cabana-project" data-testid="project-page">
    <div class="cabana-project__head">
      <h2 class="cabana-page__title">Project</h2>
      <ExampleMenu alignEnd />
    </div>
    <ExampleNote />
    <Show when={defaultsNote()}>{(m) => <StatusNote tone="warning">{m()}</StatusNote>}</Show>
    <Box
      title={opened()?.folder.rootName ?? ''}
      summary={
        isCabanaFolder()
          ? `${sessions().length} sessions · CaBaNA session folders; runs are saved in calab-project/ inside this folder`
          : `${sessions().length} sessions · inputs are found in the project; settings are the project's, for every session`
      }
    >
      <table class="cabana-table" data-testid="session-table">
        <thead>
          <tr>
            <th>Session</th>
            <th>Neural data</th>
            <th>Footprints</th>
            <th>Behavior</th>
            <th>CaBaNA runs</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <For each={sessions()}>
            {(s) => (
              <tr
                data-testid="session-row"
                classList={{ 'cabana-table__row--selected': selected() === s.session }}
              >
                <td class="cabana-mono">{s.label ?? s.session}</td>
                <td>
                  <Badge tone={tone(s.activity.status)}>
                    {s.activity.source ?? 'missing'} {s.activity.status}
                  </Badge>
                </td>
                <td>
                  <Show
                    when={!(s.folder && s.footprints.status === 'missing')}
                    fallback={<Badge tone="ok">none</Badge>}
                  >
                    <Badge tone={tone(s.footprints.status)}>{s.footprints.status}</Badge>
                  </Show>
                </td>
                <td>
                  <Badge tone={tone(s.behavior.status)}>{s.behavior.status}</Badge>
                </td>
                <td>
                  {s.cabana.runs === 0
                    ? 'none'
                    : `${s.cabana.runs} · ${s.cabana.state === 'stale' ? 'need a rerun' : 'current'}`}
                </td>
                <td>
                  <button
                    type="button"
                    class="btn-secondary btn-small"
                    data-testid="open-session"
                    onClick={() => {
                      selectSession(s.session);
                      goTo('setup');
                    }}
                  >
                    Open
                  </button>
                </td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </Box>
  </div>
);
