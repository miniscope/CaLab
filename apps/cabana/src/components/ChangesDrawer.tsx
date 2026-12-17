import type { Component } from 'solid-js';
import { For, Show, createSignal } from 'solid-js';
import { schemaFields } from '@calab/core';
import { Badge, Dialog, Drawer, StatusNote, formatParam } from '@calab/ui';
import { CABANA_PARAMS_SCHEMA } from '../params/schema.ts';
import { changes, revertSetting } from '../lib/settings-store.ts';
import { SettingsFields } from './SettingsFields.tsx';

const FIELDS = new Map(schemaFields(CABANA_PARAMS_SCHEMA).map((f) => [f.pointer, f]));

const sourceText = (s: string) => (s === 'ui' ? 'set here' : s.replace(/^file:/, 'config '));

/** Every preprocessing and check setting of the project in one form (units from the schema). */
export const AllPreprocessing: Component<{ onClose: () => void }> = (p) => (
  <Dialog
    closeIcon
    title="All preprocessing"
    tone="prep"
    size="wide"
    testid="all-preprocessing"
    note="Settings for every analysis of every session of the project. Edits apply as you type."
    onClose={() => p.onClose()}
  >
    <SettingsFields prefixes={['/preprocess', '/qc']} testid="all-prep-fields" />
  </Dialog>
);

/**
 * The Changes drawer: every setting a loaded config file or this page sets over the project's
 * values, with the value it replaces and a revert. The project's files are never changed here.
 */
export const ChangesDrawer: Component<{ onClose: () => void }> = (p) => {
  const [all, setAll] = createSignal(false);
  return (
    <>
      <Drawer title={`Changes · ${changes().length}`} closeIcon onClose={() => p.onClose()}>
        <StatusNote tone="ok">Original files unchanged.</StatusNote>
        <p class="cabana-drawer-hint">
          Values set on this page or by a loaded config file, over the project's own settings.
        </p>
        <Show
          when={changes().length > 0}
          fallback={
            <p data-testid="changes-empty">No changes: the project's settings are in force.</p>
          }
        >
          <ul class="cabana-changes" data-testid="changes-list">
            <For each={changes()}>
              {(c) => {
                const f = FIELDS.get(c.pointer);
                const show = (v: unknown) => (f ? formatParam(f, v) : JSON.stringify(v));
                return (
                  <li class="cabana-changes__item" data-testid="change-item">
                    <div class="cabana-changes__head">
                      <strong>{f?.title ?? c.pointer}</strong>
                      <Badge tone={c.source === 'ui' ? 'accent' : 'neutral'}>
                        {sourceText(c.source)}
                      </Badge>
                    </div>
                    <div class="cabana-mono cabana-changes__values">
                      {show(c.base)} → {show(c.value)}
                    </div>
                    <button
                      type="button"
                      class="btn-secondary btn-small"
                      data-testid="change-revert"
                      onClick={() => revertSetting(c.pointer)}
                    >
                      Revert
                    </button>
                  </li>
                );
              }}
            </For>
          </ul>
        </Show>
        <button
          type="button"
          class="btn-secondary"
          data-testid="open-all-prep"
          onClick={() => setAll(true)}
        >
          All preprocessing settings
        </button>
      </Drawer>
      <Show when={all()}>
        <AllPreprocessing onClose={() => setAll(false)} />
      </Show>
    </>
  );
};
