import type { Component } from 'solid-js';
import { For, Match, Show, Switch, createSignal } from 'solid-js';
import { Dialog, FactTile, formatParam } from '@calab/ui';
import { getAt, schemaFields } from '@calab/core';
import { CABANA_PARAMS_SCHEMA } from '../params/schema.ts';
import { load, opened, prepared } from '../lib/project-store.ts';
import { params } from '../lib/settings-store.ts';
import { SettingsFields, under } from './SettingsFields.tsx';
import { ArenaView } from './ArenaView.tsx';

const ARENA = '/preprocess/arena';

/** The sections of the pop-up and the settings (JSON pointers) each one holds. */
export const SETUP_SECTIONS = [
  { id: 'session', title: 'Session', prefixes: ['/preprocess/clock'] },
  {
    id: 'tracking',
    title: 'Tracking and coordinates',
    prefixes: [
      `${ARENA}/cm_per_px`,
      `${ARENA}/origin_x_px`,
      `${ARENA}/origin_y_px`,
      `${ARENA}/flip_y`,
      `${ARENA}/rotation_deg`,
      `${ARENA}/offset_x_cm`,
      `${ARENA}/offset_y_cm`,
    ],
  },
  {
    id: 'spatial',
    title: 'Spatial setup',
    prefixes: [`${ARENA}/width_cm`, `${ARENA}/height_cm`, '/preprocess/grid'],
  },
  { id: 'subject', title: 'Subject', prefixes: [] },
] as const;

type SectionId = (typeof SETUP_SECTIONS)[number]['id'];

const FIELDS = schemaFields(CABANA_PARAMS_SCHEMA);

/** A section's settings as a one-line summary (`3 cm · on`). */
function summary(prefixes: readonly string[]): string {
  return FIELDS.filter((f) => f.kind !== 'other' && under(f.pointer, prefixes))
    .slice(0, 3)
    .map((f) => formatParam(f, getAt(params(), f.pointer)))
    .join(' · ');
}

/**
 * Experimental setup: the project's settings that describe the experiment, by section, each
 * with a summary under its title. Values apply as typed and hold for every session of the
 * project. Subject comes from the project file and is read only here.
 */
export const ExperimentSetup: Component<{ onClose: () => void }> = (p) => {
  const [section, setSection] = createSignal<SectionId>('session');
  const [arena, setArena] = createSignal(false);
  const subject = () => opened()?.project.project;
  const activity = () => {
    const l = load();
    return l.state === 'ready' ? l.activity : null;
  };
  const rate = () => (activity() ? `${activity()!.fs.toFixed(2)} Hz` : null);
  const camera = () => {
    const r = prepared()?.qc?.report;
    return r ? `${r.fps_hz.toFixed(2)} Hz` : null;
  };
  const length = () => {
    const a = activity();
    return a ? `${((a.frameTimes[a.frames - 1] - a.frameTimes[0]) / 60).toFixed(1)} min` : null;
  };
  const current = () => SETUP_SECTIONS.find((s) => s.id === section())!;
  return (
    <Dialog
      title="Experimental setup"
      size="wide"
      testid="experiment-setup"
      note="Settings of the whole project: they apply to every session and every analysis."
      onClose={() => p.onClose()}
      nav={
        <ul class="cabana-sections">
          <For each={SETUP_SECTIONS}>
            {(s) => (
              <li>
                <button
                  type="button"
                  class="cabana-sections__item"
                  classList={{ 'cabana-sections__item--active': section() === s.id }}
                  data-testid={`setup-section-${s.id}`}
                  onClick={() => setSection(s.id)}
                >
                  <span>{s.title}</span>
                  <span class="cabana-sections__summary">
                    {s.id === 'subject' ? (subject()?.name ?? '') : summary(s.prefixes)}
                  </span>
                </button>
              </li>
            )}
          </For>
        </ul>
      }
    >
      <h3 class="cabana-dialog-heading">{current().title}</h3>
      <Switch>
        <Match when={section() === 'subject'}>
          <p class="cabana-hint">From the project file; read only here.</p>
          <div class="cabana-facts-grid">
            <FactTile label="Project" value={subject()?.name} />
            <FactTile label="Subject id" value={subject()?.subject.id} />
            <FactTile label="Species" value={subject()?.subject.species} />
            <FactTile label="Notes" value={subject()?.subject.notes || null} />
          </div>
        </Match>
        <Match when={true}>
          <Show when={section() === 'session'}>
            <div class="cabana-facts-grid cabana-setup__facts">
              <FactTile label="Miniscope" value={rate()} note="from the frame times" />
              <FactTile label="Camera" value={camera()} note="from the position time stamps" />
              <FactTile label="Length" value={length()} />
            </div>
          </Show>
          <SettingsFields prefixes={current().prefixes} testid={`setup-fields-${section()}`} />
          <Show when={section() !== 'session'}>
            <button
              type="button"
              class="btn-secondary"
              data-testid="setup-open-arena"
              onClick={() => setArena(true)}
            >
              Set scale and origin on the arena image
            </button>
          </Show>
        </Match>
      </Switch>
      <Show when={arena()}>
        <Dialog
          title="Arena editor"
          size="wide"
          testid="arena-dialog"
          onClose={() => setArena(false)}
        >
          <ArenaView />
        </Dialog>
      </Show>
    </Dialog>
  );
};
