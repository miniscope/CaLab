import type { Component } from 'solid-js';
import { Show, createSignal } from 'solid-js';
import { StatusNote, showToast } from '@calab/ui';
import { errMsg } from '@calab/core';
import { example } from '../lib/project-store.ts';
import { saveExampleCopy } from '../lib/project-write.ts';

/**
 * The note on an open example: it lives in this page only, and "Save a copy to a folder" writes it
 * (with every run and setting written since) to disk.
 */
export const ExampleNote: Component = () => {
  const [error, setError] = createSignal<string | null>(null);
  const save = async () => {
    try {
      const copy = await saveExampleCopy();
      setError(null);
      if (!copy) return;
      showToast(
        copy.inFolder
          ? `Saved as the animal folder ${copy.name}: runs and settings now save there.`
          : `Downloaded ${copy.name}.zip: unpack it and open the folder to keep working on it.`,
      );
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Show when={example()}>
      {(s) => (
        <>
          <StatusNote tone="warning">
            <span data-testid="example-note">
              Example project, not saved: “{s().title}” was generated in this page. Runs and
              settings stay in memory until you save a copy.
            </span>{' '}
            <button
              type="button"
              class="btn-secondary btn-small"
              data-testid="example-save-copy"
              onClick={() => void save()}
            >
              Save a copy to a folder
            </button>
          </StatusNote>
          <Show when={error()}>{(m) => <StatusNote tone="critical">{m()}</StatusNote>}</Show>
        </>
      )}
    </Show>
  );
};
