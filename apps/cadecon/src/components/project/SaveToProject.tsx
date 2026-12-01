/**
 * Save the finished run into the animal project its traces came from: shown only while a project
 * stream's traces are loaded. Writes need a click (folder permission, or the zip download).
 */
import { Show, createSignal, type JSX } from 'solid-js';
import { errMsg } from '@calab/core';
import {
  busy,
  lastSave,
  projectSource,
  runFileError,
  saveBlocker,
  saveToProject,
} from '../../lib/project-store.ts';

export function SaveToProject(): JSX.Element {
  const [error, setError] = createSignal<string | null>(null);
  const save = () => {
    setError(null);
    saveToProject().catch((e: unknown) => setError(errMsg(e)));
  };
  return (
    <Show when={projectSource()}>
      <button
        class="btn-primary btn-small"
        data-testid="save-to-project"
        disabled={saveBlocker() !== null || busy() !== null}
        title={saveBlocker() ?? 'Write the activity and the run file into the project'}
        onClick={save}
      >
        Save to project
      </button>
      <Show when={lastSave()}>
        {(s) => (
          <span class="submit-panel__saved" data-testid="project-saved">
            Saved run {s().run} to {s().where}
          </span>
        )}
      </Show>
      <Show when={runFileError()}>
        <span class="submit-panel__error" data-testid="run-file-error">
          The run file could not be written: {runFileError()}
        </span>
      </Show>
      <Show when={error()}>
        <span class="submit-panel__error">{error()}</span>
      </Show>
    </Show>
  );
}
