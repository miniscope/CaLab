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

/** Blocks the default settings scope shows: what the data views read. */
const DATA_BLOCKS = ['preprocess', 'qc'] as const;
/** Blocks of the place-cell run builder, and the one setting of `preprocess` its maps depend on. */
export const PLACE_BLOCKS = ['null', 'inference', 'place'] as const;
export const PLACE_EXTRA_POINTERS = ['/preprocess/grid/bin_cm'] as const;
/** Blocks of the auROC and PETH run builders. */
export const AUROC_BLOCKS = ['null', 'inference', 'auroc'] as const;
export const PETH_BLOCKS = ['null', 'inference', 'peth'] as const;

/** The value of `params` at a JSON pointer. */
const valueAt = (pointer: string): unknown =>
  pointer
    .split('/')
    .slice(1)
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], params());

/** Which settings a form shows: whole blocks, and single pointers outside them. */
export interface SettingsScope {
  blocks: readonly string[];
  pointers?: readonly string[];
  title: string;
}

/**
 * The settings of `scope` (default: what the data views use, `preprocess` and `qc`), rendered from
 * the params schema: each value shows its source and can be reset. The set is saved as a downloaded
 * config file or, when the project folder is writable, as the project's defaults. A config file
 * and the defaults always hold every block, whatever the scope shows.
 */
export const SettingsView: Component<{ scope?: SettingsScope }> = (props) => {
  const scope = (): SettingsScope => props.scope ?? { blocks: DATA_BLOCKS, title: 'Settings' };
  const inScope = (pointer: string) =>
    scope().blocks.includes(pointer.split('/')[1]) || (scope().pointers ?? []).includes(pointer);
  const [note, setNote] = createSignal<{ tone: 'ok' | 'critical'; text: string } | null>(null);
  const common = {
    schema: CABANA_PARAMS_SCHEMA,
    value: valueAt,
    source: sourceAt,
    onChange: setParam,
    onReset: resetParam,
    include: (f: { pointer: string; kind: string }) => inScope(f.pointer) && f.kind !== 'other',
    groupTitles: {
      preprocess: 'Behaviour on the neural frames',
      qc: 'Position checks',
      null: 'Shuffles',
      inference: 'Inference',
      place: 'Place cells',
      auroc: 'auROC',
      peth: 'Peri-event responses',
    },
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
      <SettingsSection title={scope().title} wide>
        <ParamForm {...common} level="main" testid="param-form-main" />
      </SettingsSection>
      <SettingsSection title="Advanced" collapsible wide>
        <ParamForm {...common} level="advanced" testid="param-form-advanced" />
      </SettingsSection>
    </div>
  );
};
