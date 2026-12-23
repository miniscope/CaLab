import type { Component, JSX } from 'solid-js';
import { Show, createSignal } from 'solid-js';
import { Badge, Dialog, FactTile, StatusNote } from '@calab/ui';
import { load, prepared, session, sessionActivity } from '../lib/project-store.ts';
import { describeSettings } from '../lib/cabana-folder.ts';
import { loadConfigText, loadedConfigName, params } from '../lib/settings-store.ts';
import type { InputStatus } from '../lib/resolve-inputs.ts';
import { Box } from './Box.tsx';
import { BehaviorImportView } from './BehaviorImportView.tsx';
import { ExperimentSetup } from './ExperimentSetup.tsx';
import { TimingChecks } from './qc/TimingChecks.tsx';

type RowStatus = InputStatus | 'importable';

/** One resolved input: status glyph, name, where it came from, its shape. */
const InputRow: Component<{
  name: string;
  status: RowStatus;
  from?: string | null;
  shape?: string | null;
  notes?: readonly string[];
  testid: string;
}> = (p) => (
  <li class="cabana-input" data-testid={p.testid} data-status={p.status}>
    <span class={`cabana-input__glyph cabana-input__glyph--${p.status}`} aria-hidden="true">
      {p.status === 'ok' ? '✓' : p.status === 'missing' || p.status === 'blocked' ? '✕' : '⚠'}
    </span>
    <span class="cabana-input__name">{p.name}</span>
    <span class="cabana-mono cabana-input__from" title={p.from ?? undefined}>
      {p.from ?? p.status}
    </span>
    <Show when={p.shape}>{(s) => <span class="cabana-mono cabana-chip">{s()}</span>}</Show>
    <Show when={p.notes && p.notes.length > 0}>
      <span class="cabana-input__notes">{p.notes!.join(' ')}</span>
    </Show>
  </li>
);

const count = (n: number) => n.toLocaleString('en-US');

/**
 * Data setup: the session's inputs as the project resolves them (neural: activity, footprints,
 * frame times; behavior: position, states, events, labels), the experiment's facts with the
 * Experimental setup pop-up, and reuse of settings from a config file. Behavior that is not in
 * the project yet is imported from "+" on the Behavior data card.
 */
export const DataSetup: Component = () => {
  const [popup, setPopup] = createSignal<'import' | 'setup' | 'timing' | null>(null);
  const [note, setNote] = createSignal<{ tone: 'ok' | 'critical'; text: string } | null>(null);
  const a = sessionActivity;
  const loadError = (): string | null => {
    const l = load();
    return l.state === 'ready' ? (l.activityError ?? l.behaviorError) : null;
  };
  const s = () => session()!;
  const pre = () => prepared();
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const r = loadConfigText(await file.text(), file.name);
    setNote(
      'message' in r
        ? { tone: 'critical', text: r.message }
        : { tone: 'ok', text: `Settings of ${file.name} in force (see Changes).` },
    );
  };
  const arena = () => params().preprocess.arena;
  const duration = () => {
    const x = a();
    return x ? `${((x.frameTimes[x.frames - 1] - x.frameTimes[0]) / 60).toFixed(1)} min` : null;
  };
  const sourceName = (src: string | null): string | null =>
    src === 'cadecon'
      ? 'CaDecon'
      : src === 'cala'
        ? 'cala'
        : src === 'loose'
          ? 'attached file'
          : src === 'cabana'
            ? `CaBaNA: ${kindText(s().folder?.neural?.kind ?? 'deconvolved')}`
            : null;
  const kindText = (kind: string) => (kind === 'deconvolved' ? 'deconvolved events' : kind);
  /** What the behavior of a CaBaNA session was read from, in a few words. */
  const folderBehavior = (): string | null => {
    const f = s().folder;
    if (!f) return null;
    const parts = [
      f.behavior.position ? `position (${f.behavior.position.units})` : null,
      ...f.behavior.epochs.map((e) => `epochs "${e.name}"`),
      ...f.behavior.markers.map((m) => `markers "${m.name}"`),
      f.behavior.frameLabels ? 'frame labels' : null,
    ].filter(Boolean);
    return `read from the CaBaNA files${parts.length ? `: ${parts.join(', ')}` : ''}`;
  };
  const bouts = () => pre()?.epochs.reduce((n, e) => n + e.bouts.length, 0) ?? 0;
  const events = () => pre()?.markers.reduce((n, m) => n + m.events.length, 0) ?? 0;
  const tile = (label: string, value: JSX.Element | null, noteText?: string) => (
    <FactTile label={label} value={value} note={noteText} />
  );
  return (
    <div class="cabana-setup" data-testid="data-setup">
      <h2 class="cabana-page__title">Data setup</h2>
      <Show when={loadError()}>{(m) => <StatusNote tone="critical">{m()}</StatusNote>}</Show>
      <Show when={(s().folder?.notes.length ?? 0) > 0}>
        <StatusNote tone="warning" testid="folder-notes">
          {s().folder!.notes.join(' ')}
        </StatusNote>
      </Show>
      <div class="cabana-setup__grid">
        <Box
          title="Neural data"
          help={
            s().folder
              ? 'Read from the CaBaNA folder: the neural file its config names (cells × frames), with frame times from the neural time stamps and footprints from footprints.npy when there is one. Cell ids are row numbers.'
              : "Found in the project: CaDecon deconvolved events when there are any for the session, else cala's traces; footprints and frame times from the cala result."
          }
          testid="neural-card"
        >
          <ul class="cabana-inputs">
            <InputRow
              name={`Activity (${sourceName(s().activity.source) ?? 'none'})`}
              status={s().activity.status}
              from={
                s().activity.result?.path ??
                s().activity.loose?.name ??
                s().folder?.neural?.path ??
                null
              }
              shape={a() ? `(${count(a()!.cellIds.length)}, ${count(a()!.frames)})` : null}
              notes={s().activity.notes}
              testid="input-activity"
            />
            <InputRow
              name="Footprints"
              status={s().footprints.status}
              from={s().footprints.result?.path ?? s().footprints.file ?? null}
              notes={s().footprints.notes}
              testid="input-footprints"
            />
            <InputRow
              name="Neural frame times"
              status={a() ? 'ok' : s().activity.status}
              from={a() ? `${a()!.fs.toFixed(2)} Hz` : null}
              shape={a() ? `(${count(a()!.frames)})` : null}
              notes={a()?.notes}
              testid="input-frame-times"
            />
          </ul>
        </Box>
        <Box
          title="Behavior data"
          help="The session's imported behavior artifact: position, behaviors as epochs, time markers and per-frame labels, on the neural frames."
          testid="behavior-card"
          actions={
            <Show when={!s().folder}>
              <button
                type="button"
                class="btn-secondary btn-small"
                data-testid="behavior-import-open"
                aria-label="Import behavior"
                onClick={() => setPopup('import')}
              >
                + Import
              </button>
            </Show>
          }
        >
          <ul class="cabana-inputs">
            <InputRow
              name="Behavior"
              status={s().behavior.status}
              from={s().behavior.result?.path ?? folderBehavior()}
              notes={s().behavior.notes}
              testid="input-behavior"
            />
            <Show when={s().folder}>
              {(f) => (
                <li class="cabana-hint" data-testid="folder-config">
                  {f().config
                    ? `Experiment details from ${f().config}: ${describeSettings(f().settings)} (see Changes).`
                    : 'No session config: experiment details are the defaults.'}
                </li>
              )}
            </Show>
            <InputRow
              name="Position"
              status={pre()?.series ? 'ok' : 'missing'}
              from={pre()?.series ? pre()!.series!.units : null}
              shape={pre()?.series ? `(${count(pre()!.series!.x.length)}, 2)` : null}
              testid="input-position"
            />
            <InputRow
              name="Epochs"
              status={(pre()?.epochs.length ?? 0) > 0 ? 'ok' : 'missing'}
              from={
                pre()
                  ?.epochs.map((e) => e.name)
                  .join(', ') || null
              }
              shape={bouts() > 0 ? `${bouts()} bouts` : null}
              testid="input-epochs"
            />
            <InputRow
              name="Time markers"
              status={(pre()?.markers.length ?? 0) > 0 ? 'ok' : 'missing'}
              from={
                pre()
                  ?.markers.map((m) => m.name)
                  .join(', ') || null
              }
              shape={events() > 0 ? `${events()} time markers` : null}
              testid="input-markers"
            />
          </ul>
        </Box>
        <Box
          title="Experiment details"
          help="Session settings that apply to every analysis: frame rate and clock, arena size, position units and smoothing. Values come from the config file or the defaults; Edit opens them."
          testid="experiment-card"
          actions={
            <button
              type="button"
              class="btn-secondary btn-small"
              data-testid="experiment-edit"
              onClick={() => setPopup('setup')}
            >
              Edit
            </button>
          }
        >
          <div class="cabana-facts-grid">
            {tile('Cells', a() ? count(a()!.cellIds.length) : null)}
            {tile('Miniscope', a() ? `${a()!.fs.toFixed(1)} Hz` : null)}
            {tile('Camera', pre()?.qc ? `${pre()!.qc!.report.fps_hz.toFixed(1)} Hz` : null)}
            {tile('Duration', duration())}
            {tile(
              'Arena',
              arena().width_cm && arena().height_cm
                ? `${arena().width_cm} × ${arena().height_cm} cm`
                : null,
              arena().width_cm ? undefined : 'not set',
            )}
          </div>
          <p class="cabana-setup__timing">
            Timestamp alignment{' '}
            <Badge
              tone={pre()?.positionClock ? 'ok' : 'warning'}
              onClick={() => setPopup('timing')}
              testid="timing-chip"
            >
              {pre()?.positionClock
                ? pre()!.positionClock === 'neural'
                  ? 'on the neural frames'
                  : 'camera clock mapped'
                : 'no position clock'}
            </Badge>
          </p>
        </Box>
        <Box
          title="Reuse settings from a config file"
          help="Load the settings of an earlier project from its config file. Its values replace the project's settings where they differ; the changes are listed under Changes and can be reverted one by one. The data files are not touched."
          testid="reuse-card"
          summary="Optional. Your data is not replaced: the file's settings go over the project's, and show in Changes."
        >
          <label class="btn-secondary cabana-file">
            Load config file
            <input
              type="file"
              accept=".json,application/json"
              data-testid="reuse-config-load"
              onChange={(e) => void onFile(e.currentTarget.files?.[0])}
            />
          </label>
          <Show when={loadedConfigName()}>
            {(n) => <p class="cabana-hint">Config in force: {n()}</p>}
          </Show>
          <Show when={note()}>{(n) => <StatusNote tone={n().tone}>{n().text}</StatusNote>}</Show>
        </Box>
      </div>
      <Show when={popup() === 'import'}>
        <Dialog
          closeIcon
          title="Import behavior"
          size="wide"
          testid="import-dialog"
          onClose={() => setPopup(null)}
        >
          <BehaviorImportView />
        </Dialog>
      </Show>
      <Show when={popup() === 'setup'}>
        <ExperimentSetup onClose={() => setPopup(null)} />
      </Show>
      <Show when={popup() === 'timing'}>
        <TimingChecks onClose={() => setPopup(null)} onOpenSetup={() => setPopup('setup')} />
      </Show>
    </div>
  );
};
