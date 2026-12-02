/**
 * The parts every analysis shares: the run button with progress and Cancel (on the card), the
 * export and save bar, the list of saved runs, the run-details table, the warning list and the
 * quick-look label.
 */
import type { Component, JSX } from 'solid-js';
import { For, Show, createSignal } from 'solid-js';
import { ProgressBar, StatusNote, showToast } from '@calab/ui';
import type { RunFile } from '@calab/project';
import { errMsg } from '@calab/core';
import type { RunState } from '../lib/run-slot.ts';
import { example } from '../lib/project-store.ts';

/** Run button, progress with Cancel while running, why a run cannot start, and how the last one ended. */
export const RunPanel: Component<{
  testid: string;
  label: string;
  state: RunState;
  block: string | null;
  progressLabel?: (done: number, total: number) => string;
  onStart: () => void;
  onCancel: () => void;
}> = (props) => (
  <div class="place-run" data-testid={`${props.testid}-run`}>
    <button
      type="button"
      class="btn-primary"
      data-testid={`${props.testid}-run-start`}
      disabled={props.block !== null}
      title={props.block ?? undefined}
      onClick={() => props.onStart()}
    >
      {props.label}
    </button>
    <Show when={props.state.state === 'running'}>
      {(() => {
        const s = () => props.state as { done: number; total: number };
        return (
          <>
            <ProgressBar
              fraction={s().total > 0 ? s().done / s().total : 0}
              state="running"
              label={
                props.progressLabel?.(s().done, s().total) ?? `Shuffle ${s().done} of ${s().total}`
              }
              testid={`${props.testid}-progress`}
            />
            <button
              type="button"
              class="btn-secondary"
              data-testid={`${props.testid}-run-cancel`}
              onClick={props.onCancel}
            >
              Cancel
            </button>
          </>
        );
      })()}
    </Show>
    <Show when={props.block !== null && props.state.state !== 'running'}>
      <span class="place-run__hint" data-testid={`${props.testid}-run-block`}>
        {props.block}
      </span>
    </Show>
    <Show when={props.state.state === 'cancelled'}>
      <StatusNote tone="warning">The run was cancelled.</StatusNote>
    </Show>
    <Show when={props.state.state === 'failed'}>
      <StatusNote tone="critical">{(props.state as { error: string }).error}</StatusNote>
    </Show>
  </div>
);

/** Warnings that apply now, each always visible; nothing is drawn when there are none. */
export const WarningList: Component<{ items: readonly string[]; testid: string }> = (props) => (
  <Show when={props.items.length > 0}>
    <div class="run-warnings" data-testid={props.testid}>
      <For each={props.items}>{(w) => <StatusNote tone="warning">{w}</StatusNote>}</For>
    </div>
  </Show>
);

/** Export buttons (children) and the save-into-the-project button; success is a toast, a failure an inline note. */
export const ExportBar: Component<{
  testid: string;
  savedAs: string | null;
  /** A quick look: never saved, so the save button is off and says why. */
  quickLook?: boolean;
  save: () => Promise<{ run: RunFile; inFolder: boolean }>;
  onSaved: (runId: string) => void;
  children: JSX.Element;
}> = (props) => {
  const [error, setError] = createSignal<string | null>(null);
  const save = async () => {
    try {
      const { run, inFolder } = await props.save();
      props.onSaved(run.run.id);
      setError(null);
      showToast(
        !inFolder
          ? `Run ${run.run.id} downloaded as a zip: unpack it into the animal folder.`
          : example()
            ? `Kept as run ${run.run.id} in the example, in memory: save a copy to keep it.`
            : `Saved as run ${run.run.id} in the project.`,
      );
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <div class="place-export" data-testid={`${props.testid}-export`}>
      {props.children}
      <button
        type="button"
        class="btn-secondary"
        data-testid={`${props.testid}-save-run`}
        disabled={props.savedAs !== null || props.quickLook === true}
        title={props.quickLook ? 'A quick look is never saved: run the full analysis.' : undefined}
        onClick={() => void save()}
      >
        Save run into the project
      </button>
      <Show when={error()}>{(m) => <StatusNote tone="critical">{m()}</StatusNote>}</Show>
    </div>
  );
};

/** What an analysis results page shows before any run is shown. */
export const NoRunShown: Component = () => (
  <p class="cabana-empty" data-testid="no-run-shown">
    No run is shown. Run the analysis from its card on the Analysis page, or open a saved run.
  </p>
);

/** The label every quick look carries: its p-values are coarse and it is never saved. */
export const QuickLookNote: Component<{
  run: { quickLook?: boolean; params: Record<string, unknown> };
}> = (props) => (
  <Show when={props.run.quickLook}>
    <StatusNote tone="warning">
      <span data-testid="quick-look-label">
        Quick look ({(props.run.params.null as { n_shuffles: number }).n_shuffles} shuffles): a
        check of the inputs and settings, not a result. It is never saved; run the full analysis for
        results.
      </span>
    </StatusNote>
  </Show>
);

/** The runs the project holds for the session; a click reads one back. */
export const SavedRuns: Component<{
  testid: string;
  runs: { run: string }[];
  onOpen: (runId: string) => void;
}> = (props) => (
  <Show when={props.runs.length > 0}>
    <div class="place-saved" data-testid={`${props.testid}-saved`}>
      Saved runs:{' '}
      <For each={props.runs}>
        {(r) => (
          <button
            type="button"
            class="link-button"
            data-testid={`${props.testid}-open-saved-run`}
            onClick={() => props.onOpen(r.run)}
          >
            {r.run}
          </button>
        )}
      </For>
    </div>
  </Show>
);

/** A run's record as a table of label and value rows, then its warnings. */
export const RunDetails: Component<{
  testid: string;
  rows: [string, string][];
  warnings: readonly string[];
}> = (props) => (
  <div class="place-details" data-testid={`${props.testid}-details`}>
    <table>
      <tbody>
        <For each={props.rows}>
          {([k, v]) => (
            <tr>
              <th>{k}</th>
              <td>{v}</td>
            </tr>
          )}
        </For>
      </tbody>
    </table>
    <WarningList items={props.warnings} testid={`${props.testid}-warnings`} />
  </div>
);
