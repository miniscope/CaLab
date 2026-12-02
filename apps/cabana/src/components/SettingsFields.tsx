import type { Component } from 'solid-js';
import { getAt } from '@calab/core';
import { ParamForm, SettingsSection } from '@calab/ui';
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

/** True when `pointer` is one of `prefixes` or below one. */
export const under = (pointer: string, prefixes: readonly string[]): boolean =>
  prefixes.some((p) => pointer === p || pointer.startsWith(`${p}/`));

/**
 * The schema's fields below `prefixes` (JSON pointers), main level first, then Advanced. Values,
 * sources and edits come from the settings store unless the caller passes its own (a draft that
 * is applied later). Units and ranges come from the schema.
 */
export const SettingsFields: Component<{
  prefixes: readonly string[];
  value?: (pointer: string) => unknown;
  source?: (pointer: string) => string;
  onChange?: (pointer: string, value: unknown) => void;
  onReset?: (pointer: string) => void;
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
  };
  return (
    <div class="cabana-fields" data-testid={p.testid}>
      <ParamForm {...common} level="main" testid={`${p.testid}-main`} />
      <SettingsSection title="Advanced" collapsible wide>
        <ParamForm {...common} level="advanced" testid={`${p.testid}-advanced`} />
      </SettingsSection>
    </div>
  );
};
