import type { Component } from 'solid-js';
import { For, Match, Show, Switch, createMemo, createSignal, onCleanup } from 'solid-js';
import { getAt, schemaFields, setAt } from '@calab/core';
import { Dialog, StatusNote, formatParam } from '@calab/ui';
import { CABANA_PARAMS_SCHEMA, schemaDefaults } from '../params/schema.ts';
import {
  params,
  restoreSettings,
  setParams,
  snapshotSettings,
  sourceAt,
} from '../lib/settings-store.ts';
import { chosenValues, restoreStateChoice, snapshotStateChoice } from '../lib/auroc-store.ts';
import { eventSpec, restoreEventChoice, snapshotEventChoice } from '../lib/peth-store.ts';
import { ANALYSES, type AnalysisId, type ConfigSection } from '../lib/analyses.ts';
import { sessionActivity } from '../lib/project-store.ts';
import { SettingsFields, under } from './SettingsFields.tsx';
import { StatesChooser } from './AurocView.tsx';
import { EventChooser } from './PethView.tsx';
import { PethEvents } from './PethEvents.tsx';
import type { CabanaParams } from '../params/cabana-params.d.ts';

const FIELDS = schemaFields(CABANA_PARAMS_SCHEMA).filter((f) => f.kind !== 'other');

/** The "changes the test" mark on a setting that changes what the test computes. */
const ChangesTest: Component = () => (
  <span
    class="cabana-changes-test"
    title="This setting changes what the test computes, not only its precision or display."
  >
    changes the test
  </span>
);

/**
 * The Configure pop-up of one analysis: a section list (the analysis's choice of states or
 * events, then its schema blocks) with a summary of each section's main values, and the section's
 * settings. Setting edits are a draft until Save, which sets them for the project as any edit on
 * the page does; Discard, Close, Escape and the scrim change nothing (the choice of states or
 * events is put back too).
 */
export const ConfigureDialog: Component<{ id: AnalysisId; onClose: () => void }> = (p) => {
  // The analysis is fixed for the component's life: its parent mounts one per id (keyed).
  // eslint-disable-next-line solid/reactivity
  const def = ANALYSES[p.id];
  const [draft, setDraft] = createSignal<ReadonlyMap<string, unknown>>(new Map());
  const [section, setSection] = createSignal<string>(def.sections[0].id);
  const kept = {
    settings: snapshotSettings(),
    states: snapshotStateChoice(),
    events: snapshotEventChoice(),
  };
  let saved = false;
  onCleanup(() => {
    if (saved) return;
    restoreSettings(kept.settings);
    restoreStateChoice(kept.states);
    restoreEventChoice(kept.events);
  });

  const value = (ptr: string) => (draft().has(ptr) ? draft().get(ptr) : getAt(params(), ptr));
  const put = (ptr: string, v: unknown) => setDraft((d) => new Map(d).set(ptr, v));
  /** The params in force with the draft over them: what a run would read after Save. */
  const drafted = createMemo(() => {
    let out = params() as unknown as Record<string, unknown>;
    for (const [ptr, v] of draft()) out = setAt(out, ptr, v);
    return out as unknown as CabanaParams;
  });
  const reset = (ptr: string) => put(ptr, getAt(schemaDefaults(), ptr));
  const edited = createMemo(() =>
    [...draft()].filter(([ptr, v]) => JSON.stringify(v) !== JSON.stringify(getAt(params(), ptr))),
  );
  const testChanged = createMemo(() =>
    FIELDS.filter((f) => f.changesTest && edited().some(([ptr]) => ptr === f.pointer)).map(
      (f) => f.title,
    ),
  );

  const summary = (s: ConfigSection): string => {
    if (s.id === 'states') return chosenValues().join(', ') || 'none chosen';
    if (s.id === 'events') {
      const e = eventSpec();
      return e ? `${e.value ?? e.set} · ${e.source.replace('_', ' ')}` : 'none found';
    }
    return FIELDS.filter((f) => f.level === 'main' && under(f.pointer, s.prefixes))
      .slice(0, 4)
      .map((f) => formatParam(f, value(f.pointer)))
      .join(' · ');
  };
  const sectionResets = () => {
    const s = def.sections.find((x) => x.id === section());
    if (!s) return;
    for (const f of FIELDS) if (under(f.pointer, s.prefixes)) reset(f.pointer);
  };
  const current = () => def.sections.find((x) => x.id === section()) ?? def.sections[0];
  const a = sessionActivity;

  return (
    <Dialog
      closeIcon
      title={`Configure settings · ${def.title}`}
      size="wide"
      testid={`configure-${p.id}`}
      onClose={p.onClose}
      chips={
        <Show when={a()}>
          {(x) => (
            <span class="cabana-dialog-chip">
              {x().cellIds.length} cells · {x().kind}
            </span>
          )}
        </Show>
      }
      note="Settings are project-wide: every session's analyses read them. Edits take effect on Save."
      nav={
        <ul class="configure-nav">
          <For each={def.sections}>
            {(s) => (
              <li>
                <button
                  type="button"
                  class="configure-nav__item"
                  classList={{ 'configure-nav__item--active': section() === s.id }}
                  aria-current={section() === s.id ? 'true' : undefined}
                  data-testid={`configure-section-${s.id}`}
                  onClick={() => setSection(s.id)}
                >
                  <span class="configure-nav__title">{s.title}</span>
                  <span class="configure-nav__summary">{summary(s)}</span>
                </button>
              </li>
            )}
          </For>
        </ul>
      }
      footer={
        <>
          <span class="configure-footer__state" data-testid="configure-state">
            {edited().length === 0
              ? 'No unsaved changes'
              : `${edited().length} unsaved ${edited().length === 1 ? 'change' : 'changes'}` +
                (testChanged().length > 0
                  ? ` · changes the test: ${testChanged().join(', ')}`
                  : '')}
          </span>
          <Show when={current().prefixes.length > 0}>
            <button
              type="button"
              class="btn-secondary"
              data-testid="configure-reset"
              onClick={sectionResets}
            >
              Reset section to defaults
            </button>
          </Show>
          <button
            type="button"
            class="btn-secondary"
            data-testid="configure-discard"
            onClick={p.onClose}
          >
            Discard
          </button>
          <button
            type="button"
            class="btn-primary"
            data-testid="configure-save"
            onClick={() => {
              setParams(Object.fromEntries(edited()));
              saved = true;
              p.onClose();
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div class="configure-body" data-testid="configure-body">
        <h3 class="configure-body__title">{current().title}</h3>
        <Switch
          fallback={
            <SettingsFields
              prefixes={current().prefixes}
              value={value}
              source={(ptr) => (draft().has(ptr) ? 'ui' : sourceAt(ptr))}
              onChange={put}
              onReset={reset}
              extras={(f) => (f.changesTest ? { note: <ChangesTest /> } : undefined)}
              testid={`configure-fields-${current().id}`}
            />
          }
        >
          <Match when={current().id === 'states'}>
            <StatesChooser />
          </Match>
          <Match when={current().id === 'events'}>
            <EventChooser />
            <PethEvents params={drafted} />
          </Match>
        </Switch>
        <Show when={def.liveWarnings().length > 0}>
          <div class="run-warnings">
            <For each={def.liveWarnings()}>
              {(w) => <StatusNote tone="warning">{w}</StatusNote>}
            </For>
          </div>
        </Show>
      </div>
    </Dialog>
  );
};
