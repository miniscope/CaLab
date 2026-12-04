/**
 * The main way into CaDecon: open an animal folder (the one holding `calab-project/`), see its
 * sessions and streams with their current cala and CaDecon results, and load a stream's cala
 * traces, or the sessions of a cala Joint run together (one card per Joint run, with a tick box
 * per session). A CaDecon result made from a cala result that is no longer cala's current one is
 * marked.
 */
import { For, Show, createSignal, type JSX } from 'solid-js';
import {
  busy,
  closeProject,
  joints,
  loadJoint,
  loadStream,
  openError,
  opened,
  openProjectFiles,
  passQcOnly,
  pickProjectFolder,
  rows,
  setPassQcOnly,
  supportsFolderHandle,
} from '../../lib/project-store.ts';
import type { JointGroup, StreamRow } from '../../lib/project-source.ts';
import '../../styles/project.css';

function StreamItem(props: { row: StreamRow }): JSX.Element {
  const r = () => props.row;
  const stream = () => r().ref.slice(r().session === '.' ? 0 : r().session.length + 1) || '.';
  return (
    <li class="project-stream" data-testid="project-stream" data-ref={r().ref}>
      <div class="project-stream__name">
        <span>{stream()}</span>
        <span class="project-stream__role">{r().role}</span>
      </div>
      <div class="project-stream__results">
        <Show when={r().cala} fallback={<span class="project-stream__none">No cala result</span>}>
          {(c) => (
            <span data-testid="stream-cala">
              cala {c().run}
              <Show when={c().cells !== null}> &middot; {c().cells} cells</Show>
            </span>
          )}
        </Show>
        <Show when={r().cadecon}>
          {(d) => (
            <span data-testid="stream-cadecon">
              CaDecon {d().run}
              <Show when={r().stale}>
                <span
                  class="project-stream__stale"
                  data-testid="stream-stale"
                  title="cala has a newer result for this stream (or another one was picked): run CaDecon again on it."
                >
                  made from an older cala result
                </span>
              </Show>
            </span>
          )}
        </Show>
      </div>
      <button
        class="btn-primary btn-small"
        data-testid="stream-load"
        disabled={!r().cala || busy() !== null}
        onClick={() => void loadStream(r().ref)}
      >
        Load traces
      </button>
    </li>
  );
}

/**
 * A cala Joint run: its sessions with tick boxes (all ticked at first) and one button that loads
 * the ticked ones together, in recording order.
 */
function JointCard(props: { group: JointGroup }): JSX.Element {
  const [off, setOff] = createSignal<ReadonlySet<string>>(new Set());
  const picked = () => props.group.rows.filter((r) => !off().has(r.ref)).map((r) => r.ref);
  const toggle = (ref: string, on: boolean) =>
    setOff((prev) => {
      const next = new Set(prev);
      if (on) next.delete(ref);
      else next.add(ref);
      return next;
    });
  const cells = () => props.group.rows[0]?.cala?.cells ?? null;
  return (
    <div class="project-joint" data-testid="project-joint" data-run={props.group.calaRun}>
      <div class="project-joint__head">
        Joint cala run {props.group.calaRun} &middot; {props.group.rows.length} sessions
        <Show when={cells() !== null}> &middot; {cells()} cells</Show>
      </div>
      <ul class="project-joint__sessions">
        <For each={props.group.rows}>
          {(r) => (
            <li>
              <label class="project-joint__session">
                <input
                  type="checkbox"
                  data-testid="joint-session"
                  data-ref={r.ref}
                  checked={!off().has(r.ref)}
                  onChange={(e) => toggle(r.ref, e.currentTarget.checked)}
                />
                <span>{r.ref}</span>
                <Show when={r.sessionLabel}>
                  <span class="project-stream__role">{r.sessionLabel}</span>
                </Show>
              </label>
            </li>
          )}
        </For>
      </ul>
      <button
        class="btn-primary btn-small"
        data-testid="joint-load"
        disabled={picked().length < 2 || busy() !== null}
        title="One run over every ticked session: one kernel, one spike size per cell, and the activity saved per session"
        onClick={() => void loadJoint(picked())}
      >
        Load {picked().length} sessions together
      </button>
    </div>
  );
}

export function ProjectPanel(): JSX.Element {
  let input!: HTMLInputElement;
  const open = () => {
    if (supportsFolderHandle()) void pickProjectFolder();
    else input.click();
  };
  const sessions = () => {
    const out = new Map<string, { label: string | null; rows: StreamRow[] }>();
    for (const r of rows()) {
      const s = out.get(r.session) ?? { label: r.sessionLabel, rows: [] };
      s.rows.push(r);
      out.set(r.session, s);
    }
    return [...out.entries()];
  };

  return (
    <section class="project-panel" data-testid="project-panel">
      <div class="import-split__heading">Animal project</div>
      <Show
        when={opened()}
        fallback={
          <>
            <p class="project-panel__text">
              Open an animal folder (the one holding <code>calab-project/</code>) to deconvolve the
              traces of its cala results. The result is saved into the project next to them.
            </p>
            <button class="btn-primary" data-testid="project-open" onClick={open}>
              Open animal folder
            </button>
          </>
        }
      >
        {(p) => (
          <>
            <div class="project-panel__head">
              <strong data-testid="project-name">{p().project.project.name}</strong>
              <span class="project-panel__folder">{p().folder.rootName}</span>
              <Show when={!p().folder.handle}>
                <span class="project-panel__folder">(read-only: results download as a zip)</span>
              </Show>
              <button class="btn-secondary btn-small" onClick={closeProject}>
                Close
              </button>
            </div>
            <label
              class="project-panel__toggle"
              title="cala's own CaDecon hand-off keeps the same cells"
            >
              <input
                type="checkbox"
                data-testid="qc-only-toggle"
                checked={passQcOnly()}
                onChange={(e) => setPassQcOnly(e.currentTarget.checked)}
              />
              Load only the cells that pass cala's QC (applies to the next load; untick to load all
              cells)
            </label>
            <For each={p().notes}>{(n) => <p class="text-warning project-panel__note">{n}</p>}</For>
            <For each={joints()}>{(g) => <JointCard group={g} />}</For>
            <For each={sessions()} fallback={<p class="project-panel__text">No sessions yet.</p>}>
              {([id, s]) => (
                <div class="project-session">
                  <div class="project-session__name">
                    {id}
                    <Show when={s.label}> &middot; {s.label}</Show>
                  </div>
                  <ul class="project-session__streams">
                    <For each={s.rows}>{(r) => <StreamItem row={r} />}</For>
                  </ul>
                </div>
              )}
            </For>
          </>
        )}
      </Show>
      <Show when={busy()}>
        <p class="project-panel__text">{busy()}</p>
      </Show>
      <Show when={openError()}>
        <p class="text-error" data-testid="project-error">
          {openError()}
        </p>
      </Show>
      <input
        ref={input}
        type="file"
        class="project-panel__input"
        data-testid="project-folder-input"
        // @ts-expect-error webkitdirectory is not in lib.dom's input attributes
        webkitdirectory=""
        multiple
        onChange={(e) => {
          void openProjectFiles(Array.from(e.currentTarget.files ?? []));
          e.currentTarget.value = '';
        }}
      />
    </section>
  );
}
