import type { Component } from 'solid-js';
import { Show } from 'solid-js';
import { getAt, schemaFields, type ParamField } from '@calab/core';
import { ParamForm, SettingsSection, type ParamFieldExtras } from '@calab/ui';
import { CABANA_PARAMS_SCHEMA } from '../params/schema.ts';
import { params, resetParam, setParam, sourceAt } from '../lib/settings-store.ts';

/** Block titles in the app's words, shared by every settings form. */
export const GROUP_TITLES: Record<string, string> = {
  preprocess: 'Behaviour on the neural frames',
  qc: 'Position checks',
  null: 'Shuffles',
  inference: 'Inference',
  place: 'Place cells',
  auroc: 'auROC',
  peth: 'Peri-event responses',
};

const FIELDS = schemaFields(CABANA_PARAMS_SCHEMA).filter((f) => f.kind !== 'other');

/** True when `pointer` is one of `prefixes` or below one. */
export const under = (pointer: string, prefixes: readonly string[]): boolean =>
  prefixes.some((p) => pointer === p || pointer.startsWith(`${p}/`));

/**
 * The schema's fields below `prefixes` (JSON pointers), main level first, then Advanced. Values,
 * sources and edits come from the settings store unless the caller passes its own (a draft that
 * is applied later). Units and ranges come from the schema. Advanced opens by itself when the
 * scope has no main-level field.
 */
export const SettingsFields: Component<{
  prefixes: readonly string[];
  value?: (pointer: string) => unknown;
  source?: (pointer: string) => string;
  onChange?: (pointer: string, value: unknown) => void;
  onReset?: (pointer: string) => void;
  /** What the app adds to a field (a "changes the test" mark). */
  extras?: (field: ParamField) => ParamFieldExtras | undefined;
  testid: string;
}> = (p) => {
  const common = {
    schema: CABANA_PARAMS_SCHEMA,
    value: (ptr: string) => (p.value ? p.value(ptr) : getAt(params(), ptr)),
    source: (ptr: string) => (p.source ? p.source(ptr) : sourceAt(ptr)),
    onChange: (ptr: string, v: unknown) => (p.onChange ?? setParam)(ptr, v),
    onReset: (ptr: string) => (p.onReset ?? resetParam)(ptr),
    include: (f: { pointer: string; kind: string }) =>
      under(f.pointer, p.prefixes) && f.kind !== 'other',
    groupTitles: GROUP_TITLES,
    extras: (f: ParamField) => p.extras?.(f),
  };
  const has = (level: string) =>
    FIELDS.some((f) => f.level === level && under(f.pointer, p.prefixes));
  return (
    <div class="cabana-fields" data-testid={p.testid}>
      <Show when={has('main')}>
        <ParamForm {...common} level="main" testid={`${p.testid}-main`} />
      </Show>
      <Show when={has('advanced')}>
        <SettingsSection title="Advanced" collapsible open={!has('main')} wide>
          <ParamForm {...common} level="advanced" testid={`${p.testid}-advanced`} />
        </SettingsSection>
      </Show>
    </div>
  );
};
