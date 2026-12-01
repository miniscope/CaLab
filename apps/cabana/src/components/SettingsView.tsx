import type { Component } from 'solid-js';
import { Show, createSignal } from 'solid-js';
import { downloadText } from '@calab/io';
import { ParamForm, SettingsSection, StatusNote } from '@calab/ui';
import { CABANA_PARAMS_SCHEMA } from '../params/schema.ts';
import {
  currentConfigText,
  defaultsNote,
  loadConfigText,
  loadedConfigName,
  params,
  resetParam,
  setParam,
  sourceAt,
} from '../lib/settings-store.ts';
import { folderWritable, saveProjectDefaults } from '../lib/project-write.ts';
import { opened } from '../lib/project-store.ts';

/** Blocks the data views read; the analyses' own settings come with their workspaces. */
const BLOCKS = new Set(['preprocess', 'qc']);
const inBlocks = (pointer: string) => BLOCKS.has(pointer.split('/')[1]);

/** The value of `params` at a JSON pointer. */
const valueAt = (pointer: string): unknown =>
  pointer
    .split('/')
    .slice(1)
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], params());

/**
 * The settings the data views use (`preprocess`, `qc`), rendered from the params schema: each value
 * shows its source and can be reset. The set is saved as a downloaded config file or, when the
 * project folder is writable, as the project's defaults.
 */
export const SettingsView: Component = () => {
  const [note, setNote] = createSignal<{ tone: 'ok' | 'critical'; text: string } | null>(null);
  const common = {
    schema: CABANA_PARAMS_SCHEMA,
    value: valueAt,
    source: sourceAt,
    onChange: setParam,
    onReset: resetParam,
    include: (f: { pointer: string; kind: string }) => inBlocks(f.pointer) && f.kind !== 'other',
    groupTitles: { preprocess: 'Behaviour on the neural frames', qc: 'Position checks' },
  };
  const download = () => {
    downloadText('cabana-config.json', currentConfigText());
    setNote({ tone: 'ok', text: 'Config file downloaded.' });
  };
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const r = loadConfigText(await file.text(), file.name);
    setNote(
      'message' in r
        ? { tone: 'critical', text: r.message }
        : { tone: 'ok', text: `Loaded ${file.name}.` },
    );
  };
  const saveDefaults = async () => {
    try {
      const ok = await saveProjectDefaults();
      setNote(
        ok
          ? { tone: 'ok', text: 'Saved as the project’s defaults.' }
          : { tone: 'critical', text: 'The browser did not allow writing to the project folder.' },
      );
    } catch (e) {
      setNote({ tone: 'critical', text: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <div class="settings" data-testid="settings-view">
      <div class="settings__actions">
        <button
          type="button"
          class="btn-secondary"
          data-testid="config-download"
          onClick={download}
        >
          Download config
        </button>
        <label class="btn-secondary settings__file">
          Load config
          <input
            type="file"
            accept=".json,application/json"
            data-testid="config-load"
            onChange={(e) => void onFile(e.currentTarget.files?.[0])}
          />
        </label>
        <Show
          when={opened() && folderWritable()}
          fallback={
            <span class="settings__hint">
              Project-level settings save as a downloaded config file: this folder is read-only
              here.
            </span>
          }
        >
          <button
            type="button"
            class="btn-secondary"
            data-testid="save-defaults"
            onClick={() => void saveDefaults()}
          >
            Save as project defaults
          </button>
        </Show>
        <Show when={loadedConfigName()}>
          {(n) => <span class="settings__hint">Config: {n()}</span>}
        </Show>
      </div>
      <Show when={defaultsNote()}>{(m) => <StatusNote tone="warning">{m()}</StatusNote>}</Show>
      <Show when={note()}>{(n) => <StatusNote tone={n().tone}>{n().text}</StatusNote>}</Show>
      <SettingsSection title="Settings" wide>
        <ParamForm {...common} level="main" testid="param-form-main" />
      </SettingsSection>
      <SettingsSection title="Advanced" collapsible wide>
        <ParamForm {...common} level="advanced" testid="param-form-advanced" />
      </SettingsSection>
    </div>
  );
};
