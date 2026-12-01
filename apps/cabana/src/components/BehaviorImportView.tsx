import type { Component, JSX } from 'solid-js';
import { For, Show, createMemo, createResource, createSignal } from 'solid-js';
import { Badge, SegmentedControl, StatusNote } from '@calab/ui';
import { errMsg } from '@calab/core';
import { streamRef, type BehaviorImport } from '@calab/project';
import { opened, keepImported, session } from '../lib/project-store.ts';
import {
  findCandidates,
  openQuestions,
  runImport,
  unanswered,
  type Answers,
  type Candidate,
} from '../lib/behavior-import.ts';
import {
  buildNumpyBehavior,
  emptyMapping,
  findNumpyFiles,
  mappingProblems,
  readNumpyArrays,
  type NumpyArray,
  type NumpyMapping,
  type TimeSource,
} from '../lib/numpy-import.ts';
import { saveBehaviorImport } from '../lib/project-write.ts';
import { Note } from './Note.tsx';

type Mode = 'csv' | 'numpy';

const FORMAT_LABEL: Record<string, string> = {
  'miniscope-timestamps': 'Miniscope time stamps',
  'miniscope-head-orientation': 'head orientation',
  'position-csv': 'position',
  'epochs-csv': 'epochs',
  'markers-csv': 'markers',
  'frame-labels-csv': 'frame labels',
};

const arrayLabel = (a: NumpyArray) =>
  `${a.path.split('/').pop()}${a.path === a.name ? '' : ` · ${a.name}`} (${a.shape.join('×')}, ${a.dtype})`;

/** A choice among `options` with nothing preselected. */
function Ask<T extends string>(p: {
  label: string;
  testid: string;
  value: T | null;
  options: { value: T; label: string; title?: string }[];
  onChange: (v: T) => void;
}): JSX.Element {
  return (
    <fieldset class="import__ask" data-testid={p.testid} data-answered={p.value ? '' : undefined}>
      <legend>{p.label}</legend>
      <For each={p.options}>
        {(o) => (
          <label title={o.title}>
            <input
              type="radio"
              name={p.testid}
              value={o.value}
              checked={p.value === o.value}
              onChange={() => p.onChange(o.value)}
            />{' '}
            {o.label}
          </label>
        )}
      </For>
    </fieldset>
  );
}

/**
 * Importing a session's behaviour: from CSV files recognised by their headers, or from NumPy
 * arrays the user maps to roles. The position units and the clock are asked every time and never
 * defaulted. The result is one `calab-behavior` artifact, used in the page at once and written
 * into the project (or delivered as a zip when the folder is read-only).
 */
export const BehaviorImportView: Component = () => {
  const [mode, setMode] = createSignal<Mode>('csv');
  const key = () => {
    const p = opened();
    const s = session();
    return p && s ? { p, s: s.session } : null;
  };
  const [csv] = createResource(key, (k) => findCandidates(k.p.folder, k.s));
  const [npy] = createResource(key, async (k) => {
    const out: NumpyArray[] = [];
    const errors: string[] = [];
    for (const f of await findNumpyFiles(k.p.folder, k.s)) {
      try {
        out.push(...(await readNumpyArrays(f.path, f.file)));
      } catch (e) {
        errors.push(errMsg(e));
      }
    }
    return { arrays: out, errors };
  });
  const [chosen, setChosen] = createSignal<ReadonlySet<string> | null>(null);
  const picked = createMemo<Candidate[]>(() => {
    const all = csv() ?? [];
    const c = chosen();
    return all.filter((x) => x.format && (c ? c.has(x.path) : true));
  });
  const [answers, setAnswers] = createSignal<Answers>({
    position_units: null,
    event_clock: null,
    camera_timestamps: null,
  });
  const [mapping, setMapping] = createSignal<NumpyMapping>(emptyMapping());
  const arrays = createMemo(() => new Map((npy()?.arrays ?? []).map((a) => [a.ref, a])));
  const [result, setResult] = createSignal<BehaviorImport | null>(null);
  const [message, setMessage] = createSignal<{ tone: 'ok' | 'critical'; text: string } | null>(
    null,
  );
  const [started, setStarted] = createSignal(new Date().toISOString());

  const questions = createMemo(() => {
    if (mode() === 'csv') return openQuestions(picked());
    const m = mapping();
    return {
      positionUnits: !!m.position,
      eventClock: !!m.position || m.epochs.length > 0 || m.markers.length > 0,
      cameraTimestamps: null,
    };
  });
  const open = () => unanswered(questions(), answers());
  const numpyProblems = createMemo(() => mappingProblems(arrays(), mapping()));
  const blockers = () => [...open(), ...(mode() === 'numpy' ? numpyProblems() : [])];

  const cameraRef = () => {
    const s = session();
    const p = opened();
    const sess = p?.project.sessions.find((x) => x.id === s?.session);
    const cam = sess?.streams.find((x) => x.role === 'behavior-camera');
    return sess && cam ? streamRef(sess.id, cam.id) : null;
  };

  const doImport = () => {
    const s = session();
    if (!s) return;
    setMessage(null);
    setStarted(new Date().toISOString());
    const now = new Date();
    try {
      if (mode() === 'csv') {
        const r = runImport(picked(), answers(), s.session, cameraRef(), now);
        if (r.ok) setResult(r.value);
        else {
          setResult(null);
          setMessage({ tone: 'critical', text: r.error });
        }
      } else {
        setResult(
          buildNumpyBehavior(arrays(), mapping(), {
            session: s.session,
            stream: cameraRef(),
            created: now,
            units: answers().position_units ?? undefined,
            clock: answers().event_clock ?? 'camera',
          }),
        );
      }
    } catch (e) {
      setResult(null);
      setMessage({ tone: 'critical', text: errMsg(e) });
    }
  };
  const useHere = () => {
    const r = result();
    const s = session();
    if (r && s) keepImported(s.session, r.doc);
  };
  const save = async () => {
    const r = result();
    if (!r) return;
    try {
      const { written, inFolder } = await saveBehaviorImport(r, answers(), started());
      useHere();
      setMessage({
        tone: 'ok',
        text: inFolder
          ? `Saved as run ${written.run.run.id} in the project.`
          : 'This folder is read-only here: the run was downloaded as a zip. Unpack it into the animal folder.',
      });
    } catch (e) {
      setMessage({ tone: 'critical', text: errMsg(e) });
    }
  };

  const toggle = (path: string, on: boolean) => {
    const all = new Set((csv() ?? []).filter((c) => c.format).map((c) => c.path));
    const cur = new Set(chosen() ?? all);
    if (on) cur.add(path);
    else cur.delete(path);
    setChosen(cur);
  };

  return (
    <div class="import" data-testid="behavior-import">
      <SegmentedControl
        size="sm"
        aria-label="Import from"
        value={mode()}
        options={[
          { value: 'csv', label: 'CSV files' },
          { value: 'numpy', label: 'NumPy arrays' },
        ]}
        onChange={(m) => {
          setMode(m);
          setResult(null);
        }}
        testid="import-mode"
      />
      <Show when={mode() === 'csv'}>
        <h3 class="import__h">Files in the session's folder</h3>
        <Show when={(csv() ?? []).length === 0}>
          <Note>No CSV files found below this session's folder.</Note>
        </Show>
        <ul class="import__files" data-testid="import-files">
          <For each={csv() ?? []}>
            {(c) => (
              <li>
                <label>
                  <input
                    type="checkbox"
                    disabled={!c.format}
                    checked={!!c.format && (chosen() ? chosen()!.has(c.path) : true)}
                    onChange={(e) => toggle(c.path, e.currentTarget.checked)}
                  />{' '}
                  {c.path}
                </label>{' '}
                <Show when={c.format} fallback={<Badge tone="neutral">not a behaviour file</Badge>}>
                  <Badge tone="accent">{FORMAT_LABEL[c.format as string]}</Badge>
                </Show>
              </li>
            )}
          </For>
        </ul>
        <Show when={questions().cameraTimestamps}>
          {(paths) => (
            <Ask
              label="Which time-stamp file is the behaviour camera's?"
              testid="ask-camera"
              value={answers().camera_timestamps}
              options={paths().map((p) => ({ value: p, label: p }))}
              onChange={(v) => setAnswers((a) => ({ ...a, camera_timestamps: v }))}
            />
          )}
        </Show>
      </Show>
      <Show when={mode() === 'numpy'}>
        <NumpyMap
          arrays={npy()?.arrays ?? []}
          errors={npy()?.errors ?? []}
          mapping={mapping()}
          onChange={setMapping}
        />
      </Show>
      <Show when={questions().positionUnits}>
        <Ask
          label="Position units"
          testid="ask-units"
          value={answers().position_units}
          options={[
            { value: 'px', label: 'pixels (px)' },
            { value: 'cm', label: 'centimetres (cm)' },
          ]}
          onChange={(v) => setAnswers((a) => ({ ...a, position_units: v }))}
        />
      </Show>
      <Show when={questions().eventClock}>
        <Ask
          label={
            mode() === 'numpy'
              ? 'The clock of every time array (position, epochs, markers)'
              : 'The clock the epochs and markers were scored on'
          }
          testid="ask-clock"
          value={answers().event_clock}
          options={[
            {
              value: 'camera',
              label: 'behaviour camera',
              title: 'Times on the behaviour camera’s own clock',
            },
            {
              value: 'neural',
              label: 'miniscope (neural)',
              title: 'Times already on the neural clock',
            },
          ]}
          onChange={(v) => setAnswers((a) => ({ ...a, event_clock: v }))}
        />
      </Show>
      <Show when={blockers().length > 0}>
        <ul class="import__blockers" data-testid="import-blockers">
          <For each={blockers()}>{(b) => <li>{b}</li>}</For>
        </ul>
      </Show>
      <div class="import__actions">
        <button
          type="button"
          class="btn-primary"
          data-testid="import-run"
          disabled={blockers().length > 0 || (mode() === 'csv' && picked().length === 0)}
          onClick={doImport}
        >
          Import
        </button>
      </div>
      <Show when={message()}>{(m) => <StatusNote tone={m().tone}>{m().text}</StatusNote>}</Show>
      <Show when={result()}>
        {(r) => (
          <div class="import__result" data-testid="import-result">
            <h3 class="import__h">Result</h3>
            <p>
              {r().doc.position
                ? `${r().doc.position!.t_s.length} position samples (${r().doc.position!.units}), `
                : ''}
              {r().doc.epochs.length} epoch sets, {r().doc.markers.length} marker sets
              {r().doc.frame_labels
                ? `, ${r().doc.frame_labels!.columns.length} label columns`
                : ''}
              .
            </p>
            <For each={r().warnings}>{(w) => <StatusNote tone="warning">{w}</StatusNote>}</For>
            <div class="import__actions">
              <button
                type="button"
                class="btn-secondary"
                data-testid="import-use"
                onClick={useHere}
              >
                Use in this page
              </button>
              <button
                type="button"
                class="btn-primary"
                data-testid="import-save"
                onClick={() => void save()}
              >
                {opened()?.folder.handle ? 'Save to project' : 'Download as zip'}
              </button>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
};

const Select: Component<{
  label: string;
  arrays: NumpyArray[];
  value: string | null;
  testid?: string;
  onChange: (ref: string) => void;
}> = (p) => (
  <label class="import__field">
    {p.label}
    <select
      data-testid={p.testid}
      value={p.value ?? ''}
      onChange={(e) => p.onChange(e.currentTarget.value)}
    >
      <option value="" disabled>
        choose an array
      </option>
      <For each={p.arrays}>{(a) => <option value={a.ref}>{arrayLabel(a)}</option>}</For>
    </select>
  </label>
);

/** The array table and the role mapping of the NumPy import. */
const NumpyMap: Component<{
  arrays: NumpyArray[];
  errors: string[];
  mapping: NumpyMapping;
  onChange: (m: NumpyMapping) => void;
}> = (p) => {
  const m = () => p.mapping;
  const set = (patch: Partial<NumpyMapping>) => p.onChange({ ...m(), ...patch });
  const posKind = () => m().position?.kind ?? 'none';
  const timeKind = () => m().time?.kind ?? 'times';
  const updateRow = <K extends 'labels' | 'epochs' | 'markers'>(
    k: K,
    i: number,
    patch: Partial<NumpyMapping[K][number]>,
  ) =>
    set({ [k]: m()[k].map((r, j) => (j === i ? { ...r, ...patch } : r)) } as Partial<NumpyMapping>);
  const removeRow = (k: 'labels' | 'epochs' | 'markers', i: number) =>
    set({ [k]: m()[k].filter((_, j) => j !== i) } as Partial<NumpyMapping>);
  const time = (): TimeSource | null => m().time;
  return (
    <div class="import__map" data-testid="numpy-map">
      <h3 class="import__h">Arrays</h3>
      <For each={p.errors}>{(e) => <StatusNote tone="critical">{e}</StatusNote>}</For>
      <Show
        when={p.arrays.length > 0}
        fallback={<Note>No .npy or .npz files found below this session's folder.</Note>}
      >
        <table class="import__arrays" data-testid="numpy-arrays">
          <thead>
            <tr>
              <th>Array</th>
              <th>Shape</th>
              <th>dtype</th>
            </tr>
          </thead>
          <tbody>
            <For each={p.arrays}>
              {(a) => (
                <tr data-testid="numpy-array">
                  <td>{a.ref}</td>
                  <td>{a.shape.join(' × ')}</td>
                  <td>{a.dtype}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </Show>

      <h3 class="import__h">Position</h3>
      <SegmentedControl
        size="sm"
        aria-label="Position arrays"
        testid="map-position-kind"
        value={posKind()}
        options={[
          { value: 'none', label: 'none' },
          { value: 'xy', label: 'x and y arrays' },
          { value: 'xy2', label: 'one N × 2 array' },
        ]}
        onChange={(v) =>
          set({
            position:
              v === 'xy'
                ? { kind: 'xy', x: '', y: '' }
                : v === 'xy2'
                  ? { kind: 'xy2', xy: '' }
                  : null,
          })
        }
      />
      <Show when={m().position?.kind === 'xy'}>
        <Select
          label="x"
          arrays={p.arrays}
          testid="map-x"
          value={(m().position as { x: string }).x || null}
          onChange={(x) =>
            set({ position: { kind: 'xy', x, y: (m().position as { y: string }).y } })
          }
        />
        <Select
          label="y"
          arrays={p.arrays}
          testid="map-y"
          value={(m().position as { y: string }).y || null}
          onChange={(y) =>
            set({ position: { kind: 'xy', x: (m().position as { x: string }).x, y } })
          }
        />
      </Show>
      <Show when={m().position?.kind === 'xy2'}>
        <Select
          label="x, y"
          arrays={p.arrays}
          testid="map-xy"
          value={(m().position as { xy: string }).xy || null}
          onChange={(xy) => set({ position: { kind: 'xy2', xy } })}
        />
      </Show>
      <Show when={m().position}>
        <SegmentedControl
          size="sm"
          aria-label="Times of the position samples"
          testid="map-time-kind"
          value={timeKind()}
          options={[
            { value: 'times', label: 'times array (s)' },
            { value: 'rate', label: 'sample rate' },
          ]}
          onChange={(v) =>
            set({
              time:
                v === 'times'
                  ? { kind: 'times', ref: '' }
                  : { kind: 'rate', hz: Number.NaN, t0_s: 0 },
            })
          }
        />
        <Show when={time()?.kind === 'rate'}>
          <label class="import__field">
            Sample rate (Hz)
            <input
              type="number"
              min="0"
              step="any"
              data-testid="map-rate"
              onInput={(e) =>
                set({
                  time: {
                    kind: 'rate',
                    hz: Number(e.currentTarget.value),
                    t0_s: (time() as { t0_s: number }).t0_s,
                  },
                })
              }
            />
          </label>
          <label class="import__field">
            First sample at (s)
            <input
              type="number"
              step="any"
              value="0"
              data-testid="map-t0"
              onInput={(e) =>
                set({
                  time: {
                    kind: 'rate',
                    hz: (time() as { hz: number }).hz,
                    t0_s: Number(e.currentTarget.value),
                  },
                })
              }
            />
          </label>
        </Show>
        <Show when={time()?.kind !== 'rate'}>
          <Select
            label="Times (s)"
            arrays={p.arrays}
            testid="map-times"
            value={(time() as { ref?: string } | null)?.ref || null}
            onChange={(ref) => set({ time: { kind: 'times', ref } })}
          />
        </Show>
      </Show>

      <h3 class="import__h">Per-frame labels</h3>
      <For each={m().labels}>
        {(l, i) => (
          <div class="import__row">
            <input
              placeholder="name"
              value={l.name}
              onInput={(e) => updateRow('labels', i(), { name: e.currentTarget.value })}
            />
            <Select
              label="array"
              arrays={p.arrays}
              testid="map-label"
              value={l.ref || null}
              onChange={(ref) => updateRow('labels', i(), { ref })}
            />
            <select
              value={l.kind}
              onChange={(e) =>
                updateRow('labels', i(), {
                  kind: e.currentTarget.value as 'binary' | 'categorical',
                })
              }
            >
              <option value="binary">binary (0 or 1)</option>
              <option value="categorical">categorical</option>
            </select>
            <button type="button" class="btn-secondary" onClick={() => removeRow('labels', i())}>
              Remove
            </button>
          </div>
        )}
      </For>
      <button
        type="button"
        class="btn-secondary"
        data-testid="add-label"
        onClick={() => set({ labels: [...m().labels, { name: '', ref: '', kind: 'binary' }] })}
      >
        Add label column
      </button>

      <h3 class="import__h">Epochs (start and stop arrays, seconds)</h3>
      <For each={m().epochs}>
        {(e, i) => (
          <div class="import__row">
            <input
              placeholder="set name"
              value={e.name}
              onInput={(ev) => updateRow('epochs', i(), { name: ev.currentTarget.value })}
            />
            <input
              placeholder="label"
              value={e.label}
              onInput={(ev) => updateRow('epochs', i(), { label: ev.currentTarget.value })}
            />
            <Select
              label="starts"
              arrays={p.arrays}
              testid="map-starts"
              value={e.starts || null}
              onChange={(starts) => updateRow('epochs', i(), { starts })}
            />
            <Select
              label="stops"
              arrays={p.arrays}
              testid="map-stops"
              value={e.stops || null}
              onChange={(stops) => updateRow('epochs', i(), { stops })}
            />
            <button type="button" class="btn-secondary" onClick={() => removeRow('epochs', i())}>
              Remove
            </button>
          </div>
        )}
      </For>
      <button
        type="button"
        class="btn-secondary"
        data-testid="add-epochs"
        onClick={() =>
          set({ epochs: [...m().epochs, { name: '', label: '', starts: '', stops: '' }] })
        }
      >
        Add epoch set
      </button>

      <h3 class="import__h">Markers (times, seconds)</h3>
      <For each={m().markers}>
        {(k, i) => (
          <div class="import__row">
            <input
              placeholder="set name"
              value={k.name}
              onInput={(ev) => updateRow('markers', i(), { name: ev.currentTarget.value })}
            />
            <input
              placeholder="label"
              value={k.label}
              onInput={(ev) => updateRow('markers', i(), { label: ev.currentTarget.value })}
            />
            <Select
              label="times"
              arrays={p.arrays}
              testid="map-markers"
              value={k.times || null}
              onChange={(times) => updateRow('markers', i(), { times })}
            />
            <button type="button" class="btn-secondary" onClick={() => removeRow('markers', i())}>
              Remove
            </button>
          </div>
        )}
      </For>
      <button
        type="button"
        class="btn-secondary"
        data-testid="add-markers"
        onClick={() => set({ markers: [...m().markers, { name: '', label: '', times: '' }] })}
      >
        Add marker set
      </button>
    </div>
  );
};
